import { compareInstants, deriveSessionExceptions, isSameBox, localDateInZone, resolveSchedule, setRole } from '@spark/domain';
import type { Exercise, Id, LocalDate, Phase, Session, SessionStatus, TimeZone } from '@spark/domain';
import type { AnalyticsSource, Dataset, DatasetSession } from './dataset';
import { inWindow, prepare } from './dataset';
import { strengthScore } from './dots';
import type { StrengthScore } from './dots';
import { available, insufficient } from './envelope';
import type { Metric, SourceRef } from './envelope';
import type { ExerciseSummary } from './history';
import { summarizeExercise } from './history';
import { comparePerformance, toPerformance } from './performance';
import type { Performance } from './performance';
import { computeRecords } from './records';
import type { AthleteRecord } from './records';
import { explainEmpty, pickBest, scopeLimitations, select } from './select';
import { basisOf, formatCount } from './series';
import { bestEstimatedStrength, latestEstimatedStrength } from './strength';

export interface ExerciseProgress {
  exercise: ExerciseSummary;
  lastPerformed: LocalDate;
  sessions: number;
  /** Top working set of the most recent session. */
  latest: Metric<Performance>;
  /** Heaviest clean lift, with its date. Null when the movement has no loaded record. */
  best: AthleteRecord | null;
  latestEstimate: Metric<number>;
  bestEstimate: Metric<number>;
}

export interface ExceptionSummary {
  /** Sets that differed from the prescription. */
  exceptions: number;
  /** Planned sets without a result in ended sessions. Unknown, so never counted as exceptions. */
  unlogged: number;
  /** Sessions with either, newest first. */
  sessions: { sessionId: Id; localDate: LocalDate; exceptions: number; unlogged: number }[];
}

/**
 * `unknown` is a past day with no session and no skip: nobody said what happened.
 * `upcoming` includes today until something is logged.
 */
export type OccurrenceOutcome = 'completed' | 'in-progress' | 'abandoned' | 'skipped' | 'unknown' | 'upcoming';

export interface Adherence {
  counts: Record<OccurrenceOutcome, number>;
  /** Occurrences that are not upcoming. */
  due: number;
  unplannedSessions: number;
  occurrences: {
    phaseId: Id;
    occurrenceId: Id;
    date: LocalDate;
    originalDate: LocalDate;
    outcome: OccurrenceOutcome;
    sessionId: Id | null;
  }[];
}

export interface ProgressSummary {
  asOf: string;
  /** Most recently performed first. */
  exercises: ExerciseProgress[];
  exceptions: Metric<ExceptionSummary>;
  adherence: Metric<Adherence>;
  /** Ends at the window's last day, or today. */
  strengthScore: StrengthScore;
}

export interface ProgressQuery {
  /** The athlete's zone. Decides which scheduled days are past. */
  timeZone: TimeZone;
  phases?: readonly Pick<Phase, 'id' | 'schedule' | 'exceptions'>[] | undefined;
}

/** `get_progress_summary`. Set `window` on the input for a recent view; it applies to every figure. */
export function progressSummary(source: AnalyticsSource, query: ProgressQuery): ProgressSummary {
  const dataset = prepare(source);
  return {
    asOf: dataset.asOf,
    exercises: exerciseProgress(dataset),
    exceptions: exceptionSummary(dataset),
    adherence: adherence(dataset, query),
    strengthScore: strengthScore(dataset, query),
  };
}

function exerciseProgress(dataset: Dataset): ExerciseProgress[] {
  const seen = new Map<string, { exercise: Exercise; lastPerformed: LocalDate; sessions: Set<Id>; order: number }>();
  dataset.sessions.forEach(({ session, observations }, order) => {
    for (const { performed, exercise } of observations) {
      if (!performed || !exercise) continue;
      const sessions = seen.get(exercise.id)?.sessions ?? new Set();
      seen.set(exercise.id, { exercise, lastPerformed: session.localDate, sessions: sessions.add(session.id), order });
    }
  });
  const heaviest = computeRecords(dataset).filter((record) => record.category === 'heaviest-load');
  return [...seen.values()]
    .sort((a, b) => b.order - a.order || (a.exercise.id < b.exercise.id ? -1 : 1))
    .map(({ exercise, lastPerformed, sessions }) => ({
      exercise: summarizeExercise(exercise),
      lastPerformed,
      sessions: sessions.size,
      ...latestAndBest(dataset, exercise, heaviest),
      latestEstimate: latestEstimatedStrength(dataset, { exercise: exercise.id }),
      bestEstimate: bestEstimatedStrength(dataset, { exercise: exercise.id }),
    }));
}

/** The best is on the same box as the latest, for a movement that uses one. */
function latestAndBest(dataset: Dataset, exercise: Exercise, heaviest: readonly AthleteRecord[]) {
  const latest = latestPerformance(dataset, exercise);
  const box = latest.value?.boxHeight ?? undefined;
  const best = heaviest.find((record) => record.exercise.id === exercise.id && isSameBox(record.performance.boxHeight ?? undefined, box)) ?? null;
  return { latest, best };
}

function latestPerformance(dataset: Dataset, exercise: Exercise): Metric<Performance> {
  const { qualifying, exclusions } = select(dataset, exercise, ({ step }) => {
    if (!step) return ['unknown_target'];
    return setRole(step.target) === 'warmup' ? ['warmup'] : [];
  });
  const lastSession = qualifying.at(-1)?.session;
  const top = pickBest(
    qualifying.filter(({ session }) => session === lastSession),
    comparePerformance,
  );
  const input = {
    method: 'latest-performance' as const,
    unit: exercise.loadBasis === 'none' ? null : dataset.unit,
    basis: basisOf(exercise),
    asOf: dataset.asOf,
    sampleSize: qualifying.length,
    sourceIds: top ? [top.best.source] : [],
    exclusions,
    limitations: scopeLimitations(dataset, exercise),
  };
  if (!top) return insufficient(input, 'no_qualifying_sets', explainEmpty(exercise, 'working set', exclusions));
  const performance = toPerformance(dataset, top.best);
  return available(input, performance, { value: null, text: performance.display });
}

function exceptionSummary(dataset: Dataset): Metric<ExceptionSummary> {
  const sourceIds: SourceRef[] = [];
  const sessions = dataset.sessions
    .map(({ session, status, results, observations }) => {
      const derived = deriveSessionExceptions(session, results, dataset.asOf);
      const targets = new Set(derived.exceptions.map(({ targetId }) => targetId));
      sourceIds.push(...observations.filter(({ result }) => targets.has(result.targetId)).map((o) => o.source));
      return {
        sessionId: session.id,
        localDate: session.localDate,
        exceptions: derived.exceptions.length,
        unlogged: status === 'active' ? 0 : derived.unloggedTargetIds.length,
      };
    })
    .filter(({ exceptions, unlogged }) => exceptions + unlogged > 0)
    .reverse();
  const input = {
    method: 'session-exceptions' as const,
    unit: 'sets',
    asOf: dataset.asOf,
    sampleSize: dataset.sessions.reduce((sum, { observations }) => sum + observations.length, 0),
    sourceIds,
    limitations: ['Unlogged sets are unknown and are not exceptions.'],
  };
  if (dataset.sessions.length === 0) return insufficient(input, 'no_observations', 'No session is logged in this period.');
  const total = (field: 'exceptions' | 'unlogged') => sessions.reduce((sum, session) => sum + session[field], 0);
  const value = { exceptions: total('exceptions'), unlogged: total('unlogged'), sessions };
  return available(input, value, { value: value.exceptions, text: formatCount(value.exceptions, 'exception') });
}

const OUTCOME_OF: Record<SessionStatus, OccurrenceOutcome> = {
  completed: 'completed',
  active: 'in-progress',
  abandoned: 'abandoned',
};
const BEST_FIRST: SessionStatus[] = ['completed', 'active', 'abandoned'];

function adherence(dataset: Dataset, { timeZone, phases = [] }: ProgressQuery): Metric<Adherence> {
  const today = localDateInZone(dataset.asOf, timeZone);
  const known = (recordedAt: string | undefined) =>
    recordedAt === undefined || compareInstants(recordedAt, dataset.asOf) <= 0;

  const occurrences = phases.flatMap((phase) => {
    const exceptions = phase.exceptions.filter(({ recordedAt }) => known(recordedAt));
    return resolveSchedule({ schedule: phase.schedule, exceptions }).flatMap((day) => {
      // A moved day can be trained outside the window, so look at every session.
      const session = bestSession(
        dataset.allSessions.filter(
          ({ session: { source } }) => source?.phaseId === phase.id && source.occurrenceId === day.occurrenceId,
        ),
      );
      if (!inWindow(day.date, dataset.window)) return [];
      const withoutSession = day.skipped ? 'skipped' : day.date < today ? 'unknown' : 'upcoming';
      return {
        phaseId: phase.id,
        occurrenceId: day.occurrenceId,
        date: day.date,
        originalDate: day.originalDate,
        outcome: session ? OUTCOME_OF[session.status] : (withoutSession satisfies OccurrenceOutcome),
        sessionId: session?.session.id ?? null,
      };
    });
  });

  const counts: Adherence['counts'] = {
    completed: 0,
    'in-progress': 0,
    abandoned: 0,
    skipped: 0,
    unknown: 0,
    upcoming: 0,
  };
  for (const { outcome } of occurrences) counts[outcome] += 1;
  const due = occurrences.length - counts.upcoming;
  const used = new Set(occurrences.map(({ sessionId }) => sessionId));
  const input = {
    method: 'adherence' as const,
    unit: 'sessions',
    asOf: dataset.asOf,
    sampleSize: due,
    sourceIds: dataset.allSessions.filter(({ session }) => used.has(session.id)).map(({ session }) => sessionRef(session)),
    limitations: ['A past day with no session and no skip is unknown, not missed.'],
  };
  if (occurrences.length === 0) return insufficient(input, 'no_schedule', 'No scheduled workout falls in this period.');
  const value: Adherence = {
    counts,
    due,
    unplannedSessions: dataset.sessions.filter(({ session }) => !session.source).length,
    occurrences,
  };
  const others = (['in-progress', 'abandoned', 'skipped', 'unknown'] as const)
    .filter((outcome) => counts[outcome] > 0)
    .map((outcome) => `${counts[outcome]} ${outcome.replace('-', ' ')}`);
  return available(input, value, {
    value: counts.completed,
    text: due === 0 ? 'Nothing due yet' : [`${counts.completed} of ${due} completed`, ...others].join(', '),
  });
}

function bestSession(sessions: readonly DatasetSession[]): DatasetSession | undefined {
  return BEST_FIRST.map((status) => sessions.find((session) => session.status === status)).find(Boolean);
}

export function sessionRef(session: Session): SourceRef {
  return {
    ref: session.id,
    sessionId: session.id,
    localDate: session.localDate,
    targetId: null,
    resultId: null,
    revision: null,
    performedAt: null,
  };
}
