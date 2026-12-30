import type { ProgressQuery } from '@spark/analytics';
import {
  addDays,
  AthleteProfileSchema,
  daysBetween,
  deriveSessionExceptions,
  flattenWorkout,
  hasErrors,
  isPerformed,
  localDateInZone,
  phaseWeekNumber,
  resolveSchedule,
  SCHEMA_VERSION,
  SENSITIVE_PROFILE_FIELDS,
  setRole,
} from '@spark/domain';
import type {
  AthleteProfile,
  BodyMetric,
  CalendarEntry,
  Effort,
  Equipment,
  ExerciseId,
  Id,
  Instant,
  LocalDate,
  Phase,
  PhaseEvaluation,
  PhaseSummary,
  ResultFlag,
  ResultStatus,
  Session,
  SessionRecap,
  SessionView,
  SetDifference,
  UpdateWorkouts,
  ValidationIssue,
} from '@spark/domain';
import { ValidationFailedError } from '../errors';
import { ranges } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';
import { getCalendar } from './calendar';
import { requireProfile, type ServiceContext } from './operations';
import { getLatestBodyWeight } from './metrics';
import { getPhase, listPhases, updateWorkouts } from './plan';
import { PhaseHeaderSchema } from './planState';
import { getProfile } from './profile';
import { getSession, listSessions, type ReadOptions } from './sessionReads';

/** How far a brief looks back and ahead. */
export const BRIEF_DAYS = 14;
const BRIEF_SESSIONS = 10;
const BRIEF_PHASES = 20;
/** After this long, equipment, schedule and goals are worth confirming. */
const PROFILE_STALE_DAYS = 90;
/** Equipment that comes in weights, so a target must match one that exists. */
const LOADED_EQUIPMENT: ReadonlySet<Equipment> = new Set<Equipment>([
  'barbell',
  'dumbbells',
  'kettlebell',
  'medicine-ball',
  'cable-machine',
  'sled',
]);

// --- Athlete context --------------------------------------------------------------------------

export interface AthleteContext {
  asOf: Instant;
  /** The athlete's local date. Null without a profile. */
  today: LocalDate | null;
  /** Null until someone creates it with `expectedRevision` 0. */
  profile: AthleteProfile | null;
  /** Optional profile fields nobody has filled in. Ask; never guess. */
  missing: string[];
  /** Fields this caller may not see, whether or not they are filled in. */
  withheld: string[];
  /** The latest measurement, with the date it was taken. Present only for callers with `sensitive`. */
  bodyWeight?: BodyMetric | null;
}

const OPTIONAL_FIELDS = Object.entries(AthleteProfileSchema.shape).flatMap(([field, schema]) =>
  field !== 'updatedAt' && schema.safeParse(undefined).success ? [field] : [],
);

export async function getAthleteContext(store: TenantStore, now: Date, options: ReadOptions = {}): Promise<AthleteContext> {
  const profile = (await getProfile(store, options)) ?? null;
  const withheld: string[] = options.sensitive ? [] : [...SENSITIVE_PROFILE_FIELDS];
  const today = profile ? localDateInZone(now, profile.timeZone) : null;
  return {
    asOf: now.toISOString(),
    today,
    profile,
    missing: OPTIONAL_FIELDS.filter((field) => !withheld.includes(field) && !(profile && field in profile)),
    withheld,
    ...(options.sensitive && { bodyWeight: today === null ? null : await getLatestBodyWeight(store, { on: today }) }),
  };
}

// --- Brief ------------------------------------------------------------------------------------

export type BriefFlagCode =
  | 'no_profile'
  | 'profile_incomplete'
  | 'increments_unknown'
  | 'profile_stale'
  | 'sensitive_withheld'
  | 'no_active_phase'
  | 'phase_ending'
  | 'overlapping_phases'
  | 'athlete_changes'
  | 'missed_workouts'
  | 'no_recent_session'
  | 'unfinished_session'
  | 'unlogged_sets'
  | 'effort_unrated'
  | 'discomfort_reported';

/** Something missing, stale or worth asking about. */
export interface BriefFlag {
  code: BriefFlagCode;
  severity: 'warning' | 'info';
  message: string;
  action: string;
}

export interface BriefSet {
  targetId: Id;
  /** As prescribed. */
  exercise: ExerciseId;
  status: ResultStatus;
  /** Null is unknown, never maximal. */
  effort: Effort | null;
  flags: ResultFlag[];
  /** Empty when the set matched its target. */
  differences: SetDifference[];
  feedback?: string;
}

export interface BriefSession extends Omit<SessionRecap, 'exceptions'>, Pick<Session, 'readiness' | 'mood' | 'notes'> {
  /** Working sets performed without an effort rating. */
  unratedSets: number;
  /** Sets that differed from the prescription. */
  exceptions: BriefSet[];
  /** Sets the athlete flagged, whether or not they matched the prescription. */
  flagged: BriefSet[];
}

export type BriefPhase = PhaseSummary & Pick<Phase, 'weeks' | 'recoveryDays' | 'benchmarks' | 'exceptions'> & { week: number | null };

export interface CoachingBrief extends AthleteContext {
  schemaVersion: typeof SCHEMA_VERSION;
  /** Send its `revision` as `expectedRevision` when changing it. */
  activePhase: BriefPhase | null;
  /** Newest first. */
  phases: (PhaseSummary & { state: 'past' | 'active' | 'upcoming' })[];
  /** Planned days from two weeks back to two weeks ahead, on their current dates. */
  schedule: CalendarEntry[];
  /** Newest first. */
  recentSessions: BriefSession[];
  flags: BriefFlag[];
}

async function allPhases(store: TenantStore): Promise<PhaseSummary[]> {
  const phases: PhaseSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await listPhases(store, { limit: 100, ...(cursor && { cursor }) });
    phases.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return phases.sort((a, b) => (a.startDate === b.startDate ? (a.id < b.id ? -1 : 1) : a.startDate < b.startDate ? 1 : -1));
}

/** Everything a coach reads first: context, active phase, recent training, and what is missing or stale. */
export async function getCoachingBrief(store: TenantStore, now: Date, options: ReadOptions = {}): Promise<CoachingBrief> {
  const context = await getAthleteContext(store, now, options);
  const { profile, today } = context;
  const empty = { schemaVersion: SCHEMA_VERSION, ...context, activePhase: null, phases: [], schedule: [], recentSessions: [] } as const;
  if (!profile || !today) {
    const message = 'The athlete has no profile, so the time zone and units are unknown';
    return { ...empty, phases: [], schedule: [], recentSessions: [], flags: [warn('no_profile', message, 'Ask for both, then create the profile')] };
  }

  const [summaries, calendar, sessions] = await Promise.all([
    allPhases(store),
    getCalendar(store, { from: addDays(today, -BRIEF_DAYS), to: addDays(today, BRIEF_DAYS) }, now),
    listSessions(store, { limit: BRIEF_SESSIONS, descending: true }),
  ]);
  const phases = summaries.map((phase) => ({
    ...phase,
    state: today < phase.startDate ? ('upcoming' as const) : today > phase.endDate ? ('past' as const) : ('active' as const),
  }));
  const current = phases.find(({ state }) => state === 'active');
  const [activePhase, recentSessions] = await Promise.all([
    current ? describePhase(store, current, today) : null,
    Promise.all(sessions.items.map(async ({ id }) => describeSession(await getSession(store, id, options)))),
  ]);
  const brief = {
    ...empty,
    activePhase,
    phases: phases.slice(0, BRIEF_PHASES),
    schedule: calendar.days.flatMap(({ entries }) => entries.filter(({ status }) => status !== 'moved')),
    recentSessions,
  };
  return { ...brief, flags: flagsOf({ ...brief, phases }, profile, today) };
}

async function describePhase(store: TenantStore, { id }: PhaseSummary, today: LocalDate): Promise<BriefPhase> {
  // One read, so that the revision belongs to everything beside it.
  const { workouts: _, schedule, schemaVersion: __, ...phase } = await getPhase(store, id);
  return {
    ...phase,
    endDate: addDays(phase.startDate, phase.durationWeeks * 7 - 1),
    workoutCount: schedule.length,
    week: phaseWeekNumber(phase, today) ?? null,
  };
}

function describeSession({ session, results }: SessionView): BriefSession {
  const { exceptions, unloggedTargetIds } = deriveSessionExceptions(session, results);
  const byTarget = new Map(results.map((result) => [result.targetId, result]));
  const differences = new Map(exceptions.map((exception) => [exception.targetId, exception.differences]));
  const steps = flattenWorkout(session.prescription);
  const sets = steps.flatMap(({ target }): BriefSet[] => {
    const result = byTarget.get(target.id);
    if (!result) return [];
    return [
      {
        targetId: target.id,
        exercise: target.exercise,
        status: result.status,
        effort: result.effort ?? null,
        flags: result.flags ?? [],
        differences: differences.get(target.id) ?? [],
        ...(result.feedback !== undefined && { feedback: result.feedback }),
      },
    ];
  });
  const { id, revision, status, localDate, startedAt, readiness, mood, notes } = session;
  return {
    session: {
      id,
      revision,
      status,
      localDate,
      startedAt,
      endedAt: session.endedAt ?? null,
      workoutName: session.prescription.name,
      source: session.source ?? null,
    },
    performedSets: results.filter(isPerformed).length,
    skippedSets: results.filter((result) => result.status === 'skipped').length,
    unloggedSets: unloggedTargetIds.length,
    unratedSets: steps.filter(({ target }) => {
      const result = byTarget.get(target.id);
      return result && isPerformed(result) && !result.effort && setRole(target) === 'work';
    }).length,
    exceptions: sets.filter((set) => set.differences.length > 0),
    flagged: sets.filter(({ flags }) => flags.length > 0),
    ...(readiness && { readiness }),
    ...(mood && { mood }),
    ...(notes !== undefined && { notes }),
  };
}

const warn = (code: BriefFlagCode, message: string, action: string): BriefFlag => ({ code, severity: 'warning', message, action });
const note = (code: BriefFlagCode, message: string, action: string): BriefFlag => ({ code, severity: 'info', message, action });

function flagsOf(brief: Omit<CoachingBrief, 'flags'>, profile: AthleteProfile, today: LocalDate): BriefFlag[] {
  const { activePhase, phases, schedule, recentSessions, missing, withheld } = brief;
  const flags: BriefFlag[] = [];
  if (missing.length > 0) {
    flags.push(warn('profile_incomplete', `Not in the profile: ${missing.join(', ')}`, 'Ask before relying on any of these'));
  }
  const unknown = (profile.equipment ?? []).filter(({ equipment, loading }) => !loading && LOADED_EQUIPMENT.has(equipment));
  if (unknown.length > 0) {
    const message = `No available loads recorded for: ${unknown.map(({ equipment }) => equipment).join(', ')}`;
    flags.push(warn('increments_unknown', message, 'Ask which weights exist before prescribing loads for them'));
  }
  if (withheld.length > 0) {
    const message = `Not shared with you: ${withheld.join(', ')}, session notes, mood, readiness, set feedback and body measurements`;
    flags.push(note('sensitive_withheld', message, 'Ask the athlete about limits and discomfort. Do not take silence as clearance'));
  }
  const { updatedAt, timeZone } = profile;
  const profileAge = updatedAt === undefined ? undefined : daysBetween(localDateInZone(updatedAt, timeZone), today);
  if (profileAge === undefined || profileAge > PROFILE_STALE_DAYS) {
    const age = profileAge === undefined ? 'has no update date' : `was last updated ${profileAge} days ago`;
    flags.push(note('profile_stale', `The profile ${age}`, 'Confirm that equipment and schedule still hold'));
  }

  if (!activePhase) {
    flags.push(warn('no_active_phase', 'No phase covers today', 'Agree the next phase, or check whether one is about to start'));
  } else {
    const active = phases.filter(({ state }) => state === 'active');
    if (active.length > 1) {
      const message = `${active.length} phases cover today: ${active.map(({ id }) => id).join(', ')}`;
      flags.push(warn('overlapping_phases', message, 'Confirm that the athlete follows all of them'));
    }
    const left = daysBetween(today, activePhase.endDate);
    if (left < 7 && !phases.some(({ state }) => state === 'upcoming')) {
      flags.push(note('phase_ending', `The phase ends on ${activePhase.endDate} and nothing follows it`, 'Review it and propose the next one'));
    }
    const changed = activePhase.exceptions.filter(({ by }) => by === 'athlete').length;
    if (changed > 0) {
      const message = `The athlete made ${changed} change${changed === 1 ? '' : 's'} to this phase`;
      flags.push(note('athlete_changes', message, 'Plan around them. Publishing keeps them'));
    }
  }

  const missed = schedule.filter(({ status }) => status === 'missed').map(({ date }) => date);
  if (missed.length > 0) {
    flags.push(warn('missed_workouts', `No log and no skip on ${missed.join(', ')}`, 'Ask what happened. A missing log is unknown'));
  }
  const [latest] = recentSessions;
  if (!latest || daysBetween(latest.session.localDate, today) > BRIEF_DAYS) {
    const message = latest ? `The last session was on ${latest.session.localDate}` : 'No session is logged';
    flags.push(warn('no_recent_session', message, 'Ask about recent training before setting loads'));
  }
  const listed = (matches: (session: BriefSession) => boolean) =>
    recentSessions.filter(matches).map(({ session }) => session.id);
  const unfinished = listed(({ session }) => session.status === 'active');
  if (unfinished.length > 0) {
    flags.push(note('unfinished_session', `Still open: ${unfinished.join(', ')}`, 'Treat its results as incomplete'));
  }
  const unlogged = listed(({ session, unloggedSets }) => session.status !== 'active' && unloggedSets > 0);
  if (unlogged.length > 0) {
    flags.push(warn('unlogged_sets', `Ended with sets not logged: ${unlogged.join(', ')}`, 'Ask whether they were done. They are unknown, not missed'));
  }
  const unrated = listed(({ unratedSets }) => unratedSets > 0);
  if (unrated.length > 0) {
    flags.push(note('effort_unrated', `Working sets without an effort rating: ${unrated.join(', ')}`, 'Ask how hard they were. Never assume maximal'));
  }
  const discomfort = listed(({ flagged }) => flagged.some((set) => set.flags.includes('discomfort')));
  if (discomfort.length > 0) {
    flags.push(warn('discomfort_reported', `Discomfort was reported in: ${discomfort.join(', ')}`, 'Ask about it before increasing a target. Do not diagnose'));
  }
  return flags;
}

// --- Analytics scope --------------------------------------------------------------------------

/** The second argument of `progressSummary` from `@spark/analytics`. */
export async function loadProgressQuery(store: TenantStore): Promise<ProgressQuery> {
  const [{ timeZone }, phases] = await Promise.all([requireProfile(store), store.readAll(ranges.phases(), PhaseHeaderSchema)]);
  return { timeZone, phases: phases.map(({ data }) => data) };
}

// --- Dry run ----------------------------------------------------------------------------------

/** Reads as usual and drops every write, so a service runs all its rules without effect. */
function dryRun(store: TenantStore): TenantStore {
  const discard = () => {};
  return {
    ...store,
    putItem: () => Promise.reject(new Error('A dry run writes nothing')),
    withIdempotency: async (_operationId, _payload, run) => run({ put: discard, append: discard, delete: discard }),
  };
}

/** What `updateWorkouts` would answer, in the shape of `evaluatePhase`. Writes nothing. */
export async function evaluateWorkoutChanges(
  store: TenantStore,
  phaseId: string,
  input: { expectedRevision?: number | undefined; payload: UpdateWorkouts['payload'] },
  ctx: ServiceContext,
): Promise<PhaseEvaluation> {
  const phase = await getPhase(store, phaseId);
  const currentRevision = phase.revision;
  const issues: ValidationIssue[] = [];
  let changed: readonly Id[] | undefined;
  try {
    const mutation = { operationId: 'dry-run', expectedRevision: currentRevision, payload: input.payload };
    const result = await updateWorkouts(dryRun(store), phaseId, mutation, ctx);
    issues.push(...result.issues);
    changed = result.occurrenceIds;
  } catch (error) {
    if (!(error instanceof ValidationFailedError)) throw error;
    issues.push(...error.issues);
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
    issues.push({
      path: 'expectedRevision',
      severity: 'error',
      code: 'stale_revision',
      message: `The phase is at revision ${currentRevision}`,
      remediation: 'Reread the phase and reconcile before publishing',
    });
  }
  const summary = changed && {
    added: [],
    updated: resolveSchedule(phase).flatMap(({ occurrenceId, date }) =>
      changed.includes(occurrenceId) ? [{ id: occurrenceId, date, changed: ['workout' as const] }] : [],
    ),
    removed: [],
    preserved: [],
    unchanged: phase.schedule.length - changed.length,
  };
  return { valid: !hasErrors(issues), currentRevision, issues, summary: summary ?? null };
}
