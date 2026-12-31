import { exerciseAnalytics, exerciseHistory, listRecords, progressSummary, type AnalyticsInput, type DateWindow } from '@spark/analytics';
import {
  evaluatePhase,
  evaluateWorkoutChanges,
  explainPrivateTotals,
  getAthleteContext,
  getCoachingBrief,
  getPhase,
  getSession,
  getTargetCandidates,
  getWorkout,
  getWorkoutComparables,
  getWorkoutExceptions,
  getWorkoutsOn,
  invalid,
  listBodyMetrics,
  listSessions,
  loadAnalyticsInput,
  loadProgressQuery,
  PERMISSIONS,
} from '@spark/api';
import {
  EXERCISE_CATALOG,
  ExerciseIdSchema,
  formatBoxHeight,
  formatLoad,
  IdSchema,
  LoadSchema,
  LocalDateSchema,
  MetricKindSchema,
  PhaseDraftSchema,
  TargetCandidatesRequestSchema,
  UpdateWorkoutsSchema,
} from '@spark/domain';
import type { AthleteProfile, BodyMetric, PlanDiagnostic, PlannedWorkout, SetTarget, WorkoutExceptions } from '@spark/domain';
import { z } from 'zod';
import { openPage } from '../cursor';
import { boundExclusions } from './metrics';
import { argumentPaths, defineTool, issueLines, lines, plural, READ, type Tool, type ToolContext } from './tool';

const permission = PERMISSIONS.read;
const exercise = ExerciseIdSchema.describe('Exact variant ID, such as bench.flat.barbell. get_athlete_context lists them');
const window = {
  from: LocalDateSchema.optional().describe('First local date to include. Omit for all history'),
  to: LocalDateSchema.optional().describe('Last local date to include'),
};
const cursor = z.string().max(2000).optional().describe('nextCursor from the previous page, with every other argument unchanged');
const limit = (preset: number, max: number) => z.int().min(1).max(max).optional().describe(`Page size. Defaults to ${preset}`);

/** The input every analytics tool shares with the app. */
async function analyticsInput({ store, sensitive }: ToolContext, asOf: string, { from, to }: DateWindow = {}): Promise<AnalyticsInput> {
  const input = await loadAnalyticsInput(store, new Date(asOf), { sensitive });
  return { ...input, ...((from || to) && { window: { from, to } }) };
}

/** What every analytics tool returns. Says which totals are private to the caller, and bounds the size. */
const present = <T>(result: T, { sensitive }: ToolContext): T => boundExclusions(explainPrivateTotals(result, { sensitive }));

function checkWindow({ from, to }: DateWindow): void {
  if (from && to && to < from) throw invalid('to', 'date_range', 'The range ends before it starts', 'Use a date on or after `from`');
}

const now = ({ service }: ToolContext) => service.now;
const pageScope = ({ principal }: ToolContext, tool: string, query: object) => ({ subject: principal.subject, tool, query });

const describeTarget = ({ load, reps, durationSeconds, distance, boxHeight }: SetTarget) =>
  [
    load && formatLoad(load),
    reps !== undefined && plural(reps, 'rep'),
    durationSeconds !== undefined && `${durationSeconds} s`,
    distance && `${distance.value} ${distance.unit}`,
    boxHeight && formatBoxHeight(boxHeight),
  ]
    .filter(Boolean)
    .join(' × ');

export const describeWorkout = ({ workout, date, status, phaseId, occurrenceId, phaseRevision, moved, originalDate }: PlannedWorkout) =>
  lines(
    `${workout.name} on ${date}${moved ? ` (moved from ${originalDate})` : ''}: ${status}. Phase ${phaseId}, day ${occurrenceId}, phase revision ${phaseRevision}.`,
    ...workout.blocks.flatMap(({ movements }) =>
      movements.map(({ exercise, sets }) => `- ${exercise}: ${sets.map(describeTarget).join('; ')}`),
    ),
  );

/** What limits a plan. `missing` and the flags name the absent parts. */
const describeProfile = ({ timeZone, preferredUnit, equipment, availability, birthYear, height }: AthleteProfile) =>
  lines(
    `Time zone ${timeZone}, loads in ${preferredUnit}.`,
    equipment && `Equipment: ${equipment.map((item) => item.equipment + describeLoading(item.loading)).join('; ') || 'none'}.`,
    availability &&
      `Available: ${availability.days.map(({ day, from, to }) => (from ? `${day} ${from}-${to}` : day)).join(', ') || 'no days given'}${availability.sessionMinutes ? `, about ${availability.sessionMinutes} minutes` : ''}.`,
    birthYear !== undefined && `Born in ${birthYear}.`,
    height && `Height ${height.value} ${height.unit}.`,
  );

function describeLoading(loading: NonNullable<AthleteProfile['equipment']>[number]['loading']): string {
  if (!loading) return '';
  const { unit } = loading;
  if (loading.type === 'steps') return ` ${loading.min}-${loading.max} ${unit} in steps of ${loading.step}`;
  if (loading.type === 'fixed') return ` ${loading.loads.join(', ')} ${unit}`;
  return ` ${loading.bar} ${unit} with pairs of ${loading.plates.map(({ weight, pairs }) => `${weight} (${pairs})`).join(', ') || 'no plates'}`;
}

const describeMetric = ({ kind, value, unit, observedOn }: BodyMetric) => `${kind} ${value} ${unit} on ${observedOn}`;

const describeExceptions = ({ session, exceptions, unloggedTargetIds }: WorkoutExceptions) =>
  lines(
    `${session.workoutName} on ${session.localDate} (${session.id}, ${session.status}): ${plural(exceptions.length, 'exception')}, ${unloggedTargetIds.length} not logged.`,
    ...exceptions.map(({ targetId, target, differences }) => {
      const parts = differences.map((difference) => {
        if (difference.kind === 'skipped') return 'skipped';
        if (difference.kind === 'reps') return `target ${difference.planned} reps, actual ${difference.actual ?? 'unknown'}`;
        if (difference.kind === 'substitution') return `did ${difference.actual} instead`;
        if (difference.kind === 'load') {
          const [planned, actual] = [difference.planned, difference.actual].map((load) => (load ? formatLoad(load) : 'none'));
          return `target load ${planned}, actual ${actual}`;
        }
        if (difference.kind === 'box-height') return `target ${formatBoxHeight(difference.planned)}, actual ${difference.actual ? formatBoxHeight(difference.actual) : 'unknown'}`;
        return `${difference.kind} differed`;
      });
      return `- ${targetId} ${target.exercise}: ${parts.join('; ')}`;
    }),
  );

function describeDiagnostics(diagnostics: readonly PlanDiagnostic[] | null) {
  if (diagnostics === null) return 'Loads, effort, rest and time were not checked. Fix the errors first.';
  if (diagnostics.length === 0) return 'Loads, effort, rest and time raise no questions.';
  const errors = diagnostics.filter(({ severity }) => severity === 'error').length;
  return lines(
    `${plural(diagnostics.length, 'diagnostic')} on loads, effort, rest and time${errors > 0 ? `, ${plural(errors, 'error')} to address before publishing` : ''}:`,
    issueLines(diagnostics),
  );
}

export const readTools: readonly Tool[] = [
  defineTool({
    name: 'get_coaching_brief',
    title: 'Coaching brief',
    description:
      'Start here, before proposing anything. Returns the athlete’s context, the active phase with the `revision` to send when changing it, all phases, planned days from two weeks back to two weeks ahead, recent sessions with what differed from plan, equipment with the loads it can make, availability, units and time zone, and `flags` that name missing, stale or ambiguous information. Resolve the warnings with the athlete instead of guessing. A null effort is unknown, never maximal.',
    permission,
    annotations: READ,
    schema: z.object({}),
    async run(_, context) {
      const brief = await getCoachingBrief(context.store, now(context), { sensitive: context.sensitive });
      const { profile, activePhase, recentSessions, schedule, flags, today } = brief;
      const upcoming = schedule.filter(({ date, status }) => status === 'planned' && today && date >= today);
      return {
        data: brief,
        text: lines(
          activePhase
            ? `Active phase "${activePhase.name}" (${activePhase.id}), week ${activePhase.week} of ${activePhase.durationWeeks}, revision ${activePhase.revision}.`
            : 'No active phase.',
          today && `Today is ${today}. ${plural(upcoming.length, 'workout')} planned in the next two weeks, ${plural(recentSessions.length, 'recent session')}.`,
          profile && describeProfile(profile),
          ...flags.map(({ severity, message, action }) => `- ${severity}: ${message}. ${action}.`),
        ),
      };
    },
  }),

  defineTool({
    name: 'get_athlete_context',
    title: 'Athlete context',
    description:
      'The athlete’s profile: time zone, units, equipment with its load increments, availability, and with the sensitive permission goals, restrictions, preferences, birth year, height, the sex used for the strength score (not gender) and latest body weight. Those three facts are optional: do not press for them, and `undisclosed` means do not ask. `missing` names fields nobody filled in and `withheld` those you may not see. Also lists every exercise ID a plan may use. Read this before update_profile, which replaces the whole profile.',
    permission,
    annotations: READ,
    schema: z.object({}),
    async run(_, context) {
      const athlete = await getAthleteContext(context.store, now(context), { sensitive: context.sensitive });
      const { profile, missing, withheld } = athlete;
      return {
        data: { ...athlete, exercises: EXERCISE_CATALOG },
        text: lines(
          profile
            ? lines(`Profile revision ${profile.revision}. Today is ${athlete.today}.`, describeProfile(profile))
            : 'No profile yet. Create one with update_profile and expectedRevision 0.',
          missing.length > 0 && `Not filled in: ${missing.join(', ')}.`,
          withheld.length > 0 && `Not shared with you: ${withheld.join(', ')}.`,
        ),
      };
    },
  }),

  defineTool({
    name: 'get_phase',
    title: 'Phase',
    description:
      'One whole phase as a coach edits it: weeks, workouts, schedule, exceptions, recovery days and benchmarks. To revise it, remove `revision` and `updatedAt` from `phase`, change the rest, preview with evaluate_workout, then send it to publish_phase with that revision as expectedRevision. Phase IDs come from get_coaching_brief.',
    permission,
    annotations: READ,
    schema: z.object({ phaseId: IdSchema }),
    async run({ phaseId }, context) {
      const phase = await getPhase(context.store, phaseId);
      return {
        data: { asOf: now(context).toISOString(), phase },
        text: `"${phase.name}" (${phase.id}) at revision ${phase.revision}: ${plural(phase.durationWeeks, 'week')} from ${phase.startDate}, ${plural(phase.schedule.length, 'day')}, ${plural(phase.workouts.length, 'workout')}, ${plural(phase.exceptions.length, 'schedule exception')}.`,
      };
    },
  }),

  defineTool({
    name: 'get_workout',
    title: 'Workout',
    description:
      'Planned workouts in full, as the athlete will perform them, with any logged session. Name one day by `phaseId` and `occurrenceId`, or a local `date` for everything on it. Set `comparables` to add the last comparable performance of every set, which is the evidence for choosing the next target.',
    permission,
    annotations: READ,
    schema: z.object({
      phaseId: IdSchema.optional(),
      occurrenceId: IdSchema.optional().describe('A day ID from the phase schedule'),
      date: LocalDateSchema.optional().describe('Use instead of phaseId and occurrenceId'),
      comparables: z.boolean().optional().describe('Defaults to false'),
    }),
    async run({ phaseId, occurrenceId, date, comparables }, context) {
      const { store, sensitive } = context;
      const time = now(context);
      let planned: PlannedWorkout[];
      if (date && !phaseId && !occurrenceId) planned = await getWorkoutsOn(store, date, time);
      else if (!date && phaseId && occurrenceId) planned = [await getWorkout(store, { phaseId, occurrenceId }, time)];
      else throw invalid('date', 'which_workout', 'Name one day or one date', 'Send phaseId with occurrenceId, or date alone');
      const workouts = await Promise.all(
        planned.map(async (day) => ({
          ...day,
          sessionView: day.session && (await getSession(store, day.session.id, { sensitive })),
          ...(comparables && { comparables: boundExclusions((await getWorkoutComparables(store, day, time, { sensitive })).sets) }),
        })),
      );
      return {
        data: { asOf: time.toISOString(), workouts },
        text: workouts.length === 0 ? `Nothing is scheduled on ${date}.` : workouts.map(describeWorkout).join('\n\n'),
      };
    },
  }),

  defineTool({
    name: 'get_exercise_history',
    title: 'Exercise history',
    description:
      'Every session that planned or included one exact exercise, newest first: the original targets beside what was performed, after corrections. Unlogged sets are unknown, not missed. Pages stay consistent because they share the first page’s `asOf`.',
    permission,
    annotations: READ,
    schema: z.object({
      exercise,
      ...window,
      order: z.enum(['desc', 'asc']).optional().describe('Defaults to desc, newest first'),
      limit: limit(10, 50).describe('Sessions per page. Defaults to 10'),
      cursor,
    }),
    async run({ limit = 10, cursor, ...query }, context) {
      checkWindow(query);
      const page = openPage(pageScope(context, 'get_exercise_history', query), cursor, now(context));
      const result = exerciseHistory(await analyticsInput(context, page.asOf, query), {
        exercise: query.exercise,
        order: query.order ?? 'desc',
        limit,
        cursor: page.after,
      });
      const { history } = result;
      return {
        data: { asOf: page.asOf, ...present(result, context), nextCursor: page.next(result.nextCursor) },
        text: lines(
          history.status === 'available' ? `${query.exercise}: ${history.display.text}.` : history.missing.message,
          ...(history.value ?? []).map(({ localDate, sets, unloggedTargetIds }) => {
            const done = sets.map(({ performance }) => performance.display).join('; ') || 'nothing logged';
            return `- ${localDate}: ${done}${unloggedTargetIds.length > 0 ? ` (${unloggedTargetIds.length} not logged)` : ''}`;
          }),
          result.nextCursor && 'More sessions follow. Pass nextCursor.',
        ),
      };
    },
  }),

  defineTool({
    name: 'get_workout_exceptions',
    title: 'Planned versus actual',
    description:
      'Where sessions differed from their prescription, with the original target and the current result of each set. Corrections replace earlier results, so a set counts once. Name a `sessionId`, or omit it to page through sessions, newest first. Ask about ambiguous misses before increasing a target.',
    permission,
    annotations: READ,
    schema: z.object({
      sessionId: IdSchema.optional(),
      limit: limit(10, 25).describe('Sessions per page. Defaults to 10'),
      cursor,
    }),
    async run({ sessionId, limit = 10, cursor }, context) {
      const { store, sensitive } = context;
      if (sessionId && cursor) throw invalid('cursor', 'cursor', 'One session has no pages', 'Omit sessionId or cursor');
      const page = openPage(pageScope(context, 'get_workout_exceptions', {}), cursor, now(context));
      const list = sessionId
        ? { items: [{ id: sessionId }] }
        : await listSessions(store, { limit, descending: true, to: page.asOf, ...(page.after && { cursor: page.after }) });
      const sessions = await Promise.all(list.items.map(({ id }) => getWorkoutExceptions(store, id, { sensitive })));
      const nextCursor = page.next('nextCursor' in list ? list.nextCursor : null);
      return {
        data: { asOf: page.asOf, sessions, nextCursor },
        text: lines(
          sessions.length === 0 ? 'No sessions are logged.' : sessions.map(describeExceptions).join('\n'),
          nextCursor && 'More sessions follow. Pass nextCursor.',
        ),
      };
    },
  }),

  defineTool({
    name: 'get_exercise_analytics',
    title: 'Exercise analytics',
    description:
      'Trends for one exercise: load at a pinned rep count, reps at a pinned load, measured singles, estimated strength and current records. Every figure carries its unit, method and version, sample size, sources, exclusions and limitations. An estimate is not a lifted record and never an instruction to attempt a max. `pins` lists the rep counts and loads that have data.',
    permission,
    annotations: READ,
    schema: z.object({
      exercise,
      pinReps: z.int().min(1).max(1000).optional().describe('Adds the highest load at exactly this many reps, per session'),
      pinLoad: LoadSchema.optional().describe('Adds the most reps at exactly this load, per session'),
      ...window,
    }),
    async run(query, context) {
      checkWindow(query);
      const asOf = now(context).toISOString();
      const result = exerciseAnalytics(await analyticsInput(context, asOf, query), query);
      const { latestEstimate, bestEstimate, records } = result;
      return {
        data: present(result, context),
        text: lines(
          `${query.exercise} as of ${asOf}.`,
          latestEstimate.status === 'available'
            ? `Latest estimated max ${latestEstimate.display.text}${bestEstimate.status === 'available' ? `, best ${bestEstimate.display.text}` : ''} (${latestEstimate.methodVersion}, ${plural(latestEstimate.sampleSize, 'set')}).`
            : `No estimate: ${latestEstimate.missing.message}`,
          ...records.map(({ category, kind, qualifier, localDate, metric }) =>
            `- ${category}${qualifier ? ` (${qualifier})` : ''}: ${metric.display.text}, ${kind}, ${localDate}`,
          ),
        ),
      };
    },
  }),

  defineTool({
    name: 'get_progress_summary',
    title: 'Progress summary',
    description:
      'All trained exercises with their latest and best performance and estimates, plus exceptions, adherence to the schedule and the strength score (DOTS: the estimated total of the last 12 weeks relative to body weight; estimated, never a meet result, and private without the sensitive permission). `from` and `to` limit every figure, best ones included. A past day with no log is unknown, not missed.',
    permission,
    annotations: READ,
    schema: z.object(window),
    async run(query, context) {
      checkWindow(query);
      const asOf = now(context).toISOString();
      const [input, scope] = await Promise.all([analyticsInput(context, asOf, query), loadProgressQuery(context.store)]);
      const result = progressSummary(input, scope);
      const { exercises, exceptions, adherence, strengthScore } = result;
      return {
        data: present(result, context),
        text: lines(
          `As of ${asOf}.`,
          `Adherence: ${adherence.status === 'available' ? adherence.display.text : adherence.missing.message}`,
          `Exceptions: ${exceptions.status === 'available' ? exceptions.display.text : exceptions.missing.message}`,
          `Strength score: ${strengthScore.score.status === 'available' ? `${strengthScore.score.display.text}, estimated` : strengthScore.score.missing.message}`,
          ...exercises.map(
            ({ exercise, lastPerformed, latest, latestEstimate }) =>
              `- ${exercise.name}, last on ${lastPerformed}: ${latest.display?.text ?? 'no working set'}${latestEstimate.display ? `, estimated max ${latestEstimate.display.text}` : ''}`,
          ),
        ),
      };
    },
  }),

  defineTool({
    name: 'list_records',
    title: 'Records',
    description:
      'Current records, by exercise. `kind` says whether one was lifted or estimated; never present an estimate as a lift. `previous` is what it beat, and null marks a first result rather than an improvement. A correction can revoke a record. Pages share the first page’s `asOf`.',
    permission,
    annotations: READ,
    schema: z.object({ exercise: exercise.optional(), limit: limit(25, 100), cursor }),
    async run({ limit = 25, cursor, ...query }, context) {
      const page = openPage(pageScope(context, 'list_records', query), cursor, now(context));
      const result = listRecords(await analyticsInput(context, page.asOf), { ...query, limit, cursor: page.after });
      return {
        data: { ...present(result, context), nextCursor: page.next(result.nextCursor) },
        text: lines(
          result.items.length === 0 && 'No records yet.',
          ...result.items.map(({ exercise, category, kind, qualifier, localDate, metric }) =>
            `- ${exercise.name} ${category}${qualifier ? ` (${qualifier})` : ''}: ${metric.display.text}, ${kind}, ${localDate}`,
          ),
          result.nextCursor && 'More records follow. Pass nextCursor.',
        ),
      };
    },
  }),

  defineTool({
    name: 'get_body_metrics',
    title: 'Body measurements',
    description:
      'The athlete’s body weight or one circumference, newest first, in the unit they typed. Corrections replace earlier values and removed entries are left out, so a page can be shorter than `limit` while `nextCursor` says there is more. `latestBodyWeight` is the one that applies today, whatever the `kind`. Read-only: only the athlete records measurements. Private information; never compare it with anyone or infer a diagnosis.',
    permission: PERMISSIONS.sensitive,
    annotations: READ,
    schema: z.object({ kind: MetricKindSchema.describe('What was measured'), limit: limit(25, 100), cursor }),
    async run({ kind, limit = 25, cursor }, context) {
      const { store, sensitive } = context;
      const page = openPage(pageScope(context, 'get_body_metrics', { kind }), cursor, now(context));
      const [{ items, nextCursor }, { bodyWeight }] = await Promise.all([
        listBodyMetrics(store, { kind, limit, descending: true, ...(page.after && { cursor: page.after }) }),
        getAthleteContext(store, now(context), { sensitive }),
      ]);
      return {
        data: { asOf: page.asOf, kind, items, latestBodyWeight: bodyWeight ?? null, nextCursor: page.next(nextCursor) },
        text: lines(
          bodyWeight && `Latest ${describeMetric(bodyWeight)}.`,
          items.length === 0 ? `No ${kind} entries${cursor || nextCursor ? ' on this page' : ''}.` : items.map((item) => `- ${describeMetric(item)}`).join('\n'),
          nextCursor && 'More entries follow. Pass nextCursor.',
        ),
      };
    },
  }),

  defineTool({
    name: 'get_target_weights',
    title: 'Target weights',
    description:
      'A load to consider for each movement and set scheme you name, before you prescribe it. Every answer states the reps held in reserve, each step from the evidence to a load the athlete’s equipment can make, what they did last time across all sets, and `flags`. `candidate.method` says whether it inverts a strength estimate or falls back to the last completed load. Resolve every warning with the athlete before using a load. For a movement that uses a box, send `boxHeight`: evidence from another height does not count. When the evidence is insufficient, `candidate.missing` says what to log or ask for: do not invent a number. A candidate is never an instruction, and never a max attempt.',
    permission,
    annotations: READ,
    schema: z.object(TargetCandidatesRequestSchema.shape),
    async run(request, context) {
      const result = await getTargetCandidates(context.store, request, now(context), { sensitive: context.sensitive });
      return {
        data: result,
        text: lines(
          ...result.candidates.map(({ exercise, scheme, candidate, flags }) => {
            const effort = scheme.targetRpe === null ? `${scheme.repsInReserve ?? 'over 5'} in reserve` : `RPE ${scheme.targetRpe}`;
            const answer = candidate.status === 'available' ? `consider ${candidate.display.text} (${candidate.methodVersion})` : `no candidate. ${candidate.missing.message}`;
            return lines(
              `- ${exercise} ${scheme.sets} × ${scheme.reps}${scheme.boxHeight ? ` on a ${formatBoxHeight(scheme.boxHeight)}` : ''} at ${effort}: ${answer}`,
              ...flags.map(({ severity, message }) => `  - ${severity}: ${message}`),
            );
          }),
        ),
      };
    },
  }),

  defineTool({
    name: 'evaluate_workout',
    title: 'Preview a plan change',
    description:
      'Dry run. Checks a proposed change with every rule that publishing applies and writes nothing. Send `phase` to preview publish_phase, or `phaseId` with `changes` to preview update_workouts. Returns `valid`, the current revision, what would change, and `issues` with a field path, severity and remediation. Also returns `diagnostics`: loads, effort, rest and time checked against the athlete’s equipment and history. They never stop a publish, so a plan can be `valid` and still ask for a load the athlete cannot make. Fix errors in both lists, explain warnings to the athlete, and get their agreement before publishing. Paths are relative to `phase`, or to the arguments for `changes`.',
    permission,
    annotations: READ,
    schema: z.object({
      phase: z.unknown().optional(),
      phaseId: IdSchema.optional(),
      changes: UpdateWorkoutsSchema.shape.payload.shape.changes.optional(),
      expectedRevision: z.int().min(0).optional(),
    }),
    advertised: z.object({
      phase: PhaseDraftSchema.optional().describe('A whole phase, without revision or updatedAt'),
      phaseId: IdSchema.optional().describe('With `changes`: the phase to change'),
      changes: UpdateWorkoutsSchema.shape.payload.shape.changes.optional().describe('New prescriptions for upcoming days'),
      expectedRevision: z.int().min(0).optional().describe('Also checks that the phase is still at this revision'),
    }),
    async run({ phase, phaseId, changes, expectedRevision }, { store, service, sensitive }) {
      const revision = expectedRevision === undefined ? {} : { expectedRevision };
      let result;
      if (phase !== undefined && !phaseId && !changes) result = await evaluatePhase(store, { ...revision, payload: phase }, service, { sensitive });
      else if (phase === undefined && phaseId && changes) {
        const preview = await evaluateWorkoutChanges(store, phaseId, { ...revision, payload: { changes } }, service, { sensitive });
        result = { ...preview, issues: argumentPaths(preview.issues), diagnostics: preview.diagnostics && argumentPaths(preview.diagnostics) };
      } else throw invalid('phase', 'which_change', 'Send one kind of change', 'Send phase alone, or phaseId with changes');
      const { valid, currentRevision, issues, summary, diagnostics, diagnosticsOmitted } = result;
      return {
        data: { asOf: service.now.toISOString(), ...result },
        text: lines(
          `${valid ? 'Valid' : 'Not valid'}. Nothing was written. ${currentRevision === 0 ? 'The phase does not exist yet; publish with expectedRevision 0.' : `The phase is at revision ${currentRevision}.`}`,
          summary &&
            `Would add ${summary.added.length}, update ${summary.updated.length}, remove ${summary.removed.length} and keep ${summary.preserved.length} protected days.`,
          issueLines(issues),
          describeDiagnostics(diagnostics),
          diagnosticsOmitted > 0 && `${plural(diagnosticsOmitted, 'less severe diagnostic')} left out.`,
        ),
      };
    },
  }),
];
