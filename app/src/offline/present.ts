import {
  addDays,
  deriveSessionExceptions,
  flattenWorkout,
  isPerformed,
  localDateInZone,
  mergeBlockStarts,
  settleTraining,
  summarizeSession,
  trainingStateOf,
  type ActualSet,
  type Calendar,
  type CalendarEntry,
  type Instant,
  type PlannedWorkout,
  type Session,
  type SessionRecap,
  type SessionView,
  type SetResult,
  type TodayView,
  type TrainingState,
  type WorkoutStep,
} from '@spark/domain';
import type { Entry, LocalTraining, SessionRecord } from './types';

/** The API's version with unsent work on top. The higher revision of each set wins. */
export function trainingState(view: SessionView, training: LocalTraining | undefined, steps: readonly WorkoutStep[]): TrainingState {
  const server = trainingStateOf(view, steps);
  if (!training) return server;
  const results = { ...server.results };
  const revisions = { ...server.revisions };
  for (const [targetId, { revision, result }] of Object.entries(training.sets)) {
    if (revision <= (revisions[targetId] ?? 0)) continue;
    revisions[targetId] = revision;
    if (result) results[targetId] = result;
    else delete results[targetId];
  }
  const blockStarts = mergeBlockStarts(server.blockStarts, training.blockStarts);
  const { execution, lastTargetId } = training;
  return settleTraining({ execution, results, revisions, lastTargetId, ...(blockStarts.length > 0 && { blockStarts }) }, steps);
}

/** Two answers of the API may arrive out of order. Takes the newer version of every part. */
export function newerView(known: SessionView, fetched: SessionView): SessionView {
  const results = new Map(known.results.map((result) => [result.targetId, result]));
  const setRevisions = { ...known.setRevisions };
  const heads = new Map(fetched.results.map((result) => [result.targetId, result]));
  for (const [targetId, revision] of Object.entries(fetched.setRevisions)) {
    if (revision < (setRevisions[targetId] ?? 0)) continue;
    setRevisions[targetId] = revision;
    const head = heads.get(targetId);
    if (head) results.set(targetId, head);
    else results.delete(targetId);
  }
  const execution = (known.execution?.revision ?? 0) > (fetched.execution?.revision ?? 0) ? known.execution : fetched.execution;
  return {
    session: known.session.revision > fetched.session.revision ? known.session : fetched.session,
    results: [...results.values()],
    setRevisions,
    execution,
  };
}

export function withResult(view: SessionView, result: SetResult): SessionView {
  const results = view.results.filter(({ targetId }) => targetId !== result.targetId);
  if (result.status !== 'voided') results.push(result);
  return { ...view, results, setRevisions: { ...view.setRevisions, [result.targetId]: result.revision } };
}

/** The session as the athlete left it, whether or not the API knows yet. */
export function presentSession({ view, training }: SessionRecord, entries: readonly Entry[]): SessionView {
  const { results, revisions, blockStarts } = trainingState(view, training, flattenWorkout(view.session.prescription));
  let { session } = view;
  if (blockStarts) session = { ...session, blockStarts: [...blockStarts] };
  for (const { change, status, at } of entries) {
    if (status !== 'pending') continue;
    // A pause counts from the tap, connected or not: timers and ghost races read it.
    if ((change.kind === 'pause' || change.kind === 'resume') && session.status === 'active') session = withPause(session, change.kind, at);
    if ((change.kind === 'complete' || change.kind === 'abandon') && session.status === 'active') {
      session = withPause(session, 'resume', at);
      session = { ...session, status: change.kind === 'complete' ? 'completed' : 'abandoned', endedAt: later(at, session.startedAt) };
    }
    if (change.kind === 'mood') {
      const { mood: _, ...rest } = session;
      session = { ...rest, ...(change.mood && { mood: change.mood }) };
    }
  }
  return { ...view, session, results: Object.values(results), setRevisions: revisions };
}

const later = (a: Instant, b: Instant) => (Date.parse(a) > Date.parse(b) ? a : b);

/** The API's own rules: pausing twice or resuming a running session changes nothing. */
function withPause(session: Session, kind: 'pause' | 'resume', at: Instant): Session {
  const pauses = session.pauses ?? [];
  const last = pauses.at(-1);
  const open = last !== undefined && last.endedAt === undefined;
  if (open !== (kind === 'resume')) return session;
  const next = open ? [...pauses.slice(0, -1), { ...last, endedAt: later(at, last.startedAt) }] : [...pauses, { startedAt: at }];
  return { ...session, pauses: next };
}

/** The same performance, whoever recorded it and when. */
export function sameResult(a: SetResult | null, b: SetResult | null): boolean {
  if (!a || !b) return a === b;
  const facts = ({ status, exercise, load, reps, durationSeconds, distance, boxHeight, effort, flags, feedback }: SetResult) =>
    JSON.stringify([
      status,
      exercise,
      load && [load.value, load.unit, load.basis],
      reps,
      durationSeconds,
      distance && [distance.value, distance.unit],
      boxHeight && [boxHeight.value, boxHeight.unit],
      effort,
      [...(flags ?? [])].sort(),
      feedback,
    ]);
  return facts(a) === facts(b);
}

/** Every field, so that logging it over any version gives exactly this result. */
export function actualOf(result: SetResult): ActualSet {
  const { status, exercise, load, reps, durationSeconds, distance, boxHeight, effort, flags, feedback } = result;
  return {
    status: status === 'partial' ? 'partial' : 'completed',
    exercise,
    load: load ?? null,
    reps: reps ?? null,
    durationSeconds: durationSeconds ?? null,
    distance: distance ?? null,
    boxHeight: boxHeight ?? null,
    effort: effort ?? null,
    flags: flags ?? null,
    feedback: feedback ?? null,
  };
}

// --- Plan views --------------------------------------------------------------------------------

const STATUS = { active: 'in-progress', completed: 'finished', abandoned: 'abandoned' } as const;
type Planned = Pick<CalendarEntry, 'phaseId' | 'occurrenceId' | 'status' | 'session'>;

const isFor = ({ session }: SessionView, day: Pick<Planned, 'phaseId' | 'occurrenceId'>) =>
  session.source?.phaseId === day.phaseId && session.source.occurrenceId === day.occurrenceId;

/** `sessions` newest first. */
export function presentPlanned<T extends Planned>(day: T, sessions: readonly SessionView[]): T {
  const session = sessions.find((view) => isFor(view, day))?.session;
  if (!session || day.status === 'moved') return day;
  return { ...day, status: STATUS[session.status], session: { id: session.id, status: session.status, localDate: session.localDate } };
}

export const presentCalendar = (calendar: Calendar, sessions: readonly SessionView[]): Calendar => {
  if (sessions.length === 0) return calendar;
  const days = calendar.days.map((day) => {
    const entries = day.entries.map((entry) => presentPlanned(entry, sessions));
    const local = sessions.filter(({ session }) => session.localDate === day.date).map(({ session }) => summarizeSession(session));
    const others = day.sessions.filter(({ id }) => !local.some((session) => session.id === id));
    // The day's own mark follows its workout where there is just one.
    const status = day.entries.length === 1 && entries[0]!.status !== day.entries[0]!.status ? entries[0]!.status : day.status;
    return { ...day, status, entries, sessions: [...local, ...others] };
  });
  return { ...calendar, days };
};

export function recapOf({ session, results }: SessionView): SessionRecap {
  const { exceptions, unloggedTargetIds } = deriveSessionExceptions(session, results);
  return {
    session: summarizeSession(session),
    performedSets: results.filter(isPerformed).length,
    skippedSets: results.filter(({ status }) => status === 'skipped').length,
    unloggedSets: unloggedTargetIds.length,
    exceptions: exceptions.length,
  };
}

/**
 * Today with what happened on this device since: the same order as the API's answer, which is resume,
 * workout, recap, rest. `sessions` are the ones the answer may not know about, newest first.
 */
export function presentToday(view: TodayView, sessions: readonly SessionView[]): TodayView {
  if (sessions.length === 0) return view;
  const { timeZone, schemaVersion, date, generatedAt, recoveryDay, next } = view;
  const missed = view.missed.filter((day) => !sessions.some((session) => isFor(session, day)));
  const base = { timeZone, schemaVersion, date, generatedAt, recoveryDay, next, missed, entries: view.entries.map((day) => presentPlanned(day, sessions)) };

  const known = new Set(sessions.map(({ session }) => session.id));
  const theirs = view.kind === 'resume' && !known.has(view.current.session.id) ? [view.current] : [];
  const active = [...sessions.filter(({ session }) => session.status === 'active'), ...theirs];
  const others = view.kind === 'resume' ? view.otherUnfinished.filter(({ id }) => !known.has(id)) : [];
  const [current, ...rest] = active.sort((a, b) => Date.parse(b.session.startedAt) - Date.parse(a.session.startedAt));
  if (current) {
    return {
      ...base,
      kind: 'resume',
      current,
      carriedOver: current.session.localDate < date,
      options: ['finish', 'leave'],
      otherUnfinished: [...rest.map(({ session }) => summarizeSession(session)), ...others],
    };
  }
  if (view.kind === 'workout' && !sessions.some((session) => isFor(session, view.workout))) return { ...view, ...base };
  const done = sessions.filter(({ session }) => session.status === 'completed' && session.localDate === date).map(recapOf);
  const recaps = [...done, ...(view.kind === 'recap' ? view.recaps.filter(({ session }) => !known.has(session.id)) : [])];
  return recaps.length > 0 ? { ...base, kind: 'recap', recaps } : { ...base, kind: 'rest' };
}

/** How far back an unfinished workout from another day still counts as recent. Same as the API. */
const MISSED_DAYS = 7;

/**
 * An answer from an earlier day, read on a later one. Claims only what is known: the next workout when
 * it falls on this date. Otherwise the earlier day stays, under its own date.
 */
export function rollToday(view: TodayView, now: Date, preview: PlannedWorkout | undefined): TodayView {
  const date = localDateInZone(now, view.timeZone);
  if (date <= view.date) return view;
  if (view.kind === 'resume') return { ...view, carriedOver: view.current.session.localDate < date };
  if (preview?.date !== date || view.next?.occurrenceId !== preview.occurrenceId || preview.status !== 'planned') return view;
  const { timeZone, schemaVersion, generatedAt } = view;
  const missed = [...view.missed, ...(view.kind === 'workout' ? view.entries.filter(({ status }) => status === 'planned') : [])]
    .filter((day) => day.date >= addDays(date, -MISSED_DAYS))
    .map((day) => ({ ...day, status: 'missed' as const }));
  return { timeZone, schemaVersion, date, generatedAt, recoveryDay: false, entries: [view.next], next: null, missed, kind: 'workout', workout: preview };
}
