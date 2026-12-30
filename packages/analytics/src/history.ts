import { comparabilityKey, setRole } from '@spark/domain';
import type { BlockType, Exercise, ExerciseId, Id, Instant, Load, LocalDate, SessionStatus, SetRole, SetTarget } from '@spark/domain';
import type { AnalyticsSource } from './dataset';
import { findExercise, prepare, toInstant } from './dataset';
import { AnalyticsQueryError, available, insufficient } from './envelope';
import type { Metric, SourceRef } from './envelope';
import { paginate } from './paginate';
import type { PageQuery } from './paginate';
import { toPerformance } from './performance';
import type { Performance } from './performance';
import { computeRecords } from './records';
import type { AthleteRecord } from './records';
import { exclude, scopeLimitations } from './select';
import { basisOf, bestSinglesSeries, formatCount, pinOptions, pinnedLoadSeries, pinnedRepsSeries, unknownExercise } from './series';
import type { PinOptions, Series } from './series';
import { bestEstimatedStrength, estimatedStrengthSeries, latestEstimatedStrength } from './strength';

export interface ExerciseSummary {
  id: ExerciseId;
  name: string;
  comparabilityKey: string;
  /** False means an estimate will never exist, not that data is missing. */
  supportsEstimate: boolean;
}

export function summarizeExercise(exercise: Exercise): ExerciseSummary {
  return {
    id: exercise.id,
    name: exercise.name,
    comparabilityKey: comparabilityKey(exercise),
    supportsEstimate: exercise.strengthLift !== undefined,
  };
}

export interface HistorySet {
  source: SourceRef;
  /** The original prescription, untouched by results. Null if the result matches no target. */
  target: SetTarget | null;
  role: SetRole | null;
  blockType: BlockType | null;
  round: number | null;
  /** The movement performed when it differs from the requested one. */
  substitutedWith: ExerciseId | null;
  performance: Performance;
}

export interface HistoryEntry {
  sessionId: Id;
  localDate: LocalDate;
  startedAt: Instant;
  status: SessionStatus;
  phaseId: Id | null;
  occurrenceId: Id | null;
  /** Logged sets, in order. Includes skipped sets and planned sets done as another movement. */
  sets: HistorySet[];
  /** Planned sets with no result. Unknown, not missed. */
  unloggedTargetIds: Id[];
}

export interface ExerciseHistory {
  exercise: ExerciseSummary | null;
  order: 'asc' | 'desc';
  /** Sessions that planned or included the movement. */
  history: Metric<HistoryEntry[]>;
  nextCursor: string | null;
}

export interface HistoryQuery extends PageQuery {
  exercise: ExerciseId;
  /** `asc` is oldest first, the default. */
  order?: 'asc' | 'desc' | undefined;
}

/** `get_exercise_history`: effective observations beside their original prescriptions, one page of sessions at a time. */
export function exerciseHistory(source: AnalyticsSource, query: HistoryQuery): ExerciseHistory {
  const dataset = prepare(source);
  const { order = 'asc' } = query;
  if (query.cursor !== undefined && !/^[^|]+Z\|[^|]+$/.test(query.cursor)) {
    throw new AnalyticsQueryError('cursor', 'cursor is not one returned by this query');
  }
  const exercise = findExercise(dataset, query.exercise);
  if (!exercise) {
    const history = unknownExercise('effective-observations', dataset, query.exercise);
    return { exercise: null, order, history, nextCursor: null };
  }
  const key = comparabilityKey(exercise);

  const all = dataset.sessions.flatMap(({ session, steps, status, observations }) => {
    const sets = observations.filter((o) => (o.performed && o.key === key) || o.step?.target.exercise === exercise.id);
    const logged = new Set(observations.map((o) => o.source.targetId));
    const unloggedTargetIds = steps
      .filter((step) => step.target.exercise === exercise.id && !logged.has(step.targetId))
      .map((step) => step.targetId);
    if (sets.length === 0 && unloggedTargetIds.length === 0) return [];
    const entry: HistoryEntry = {
      sessionId: session.id,
      localDate: session.localDate,
      startedAt: toInstant(session.startedAt, 'startedAt'),
      status,
      phaseId: session.source?.phaseId ?? null,
      occurrenceId: session.source?.occurrenceId ?? null,
      sets: sets.map((o) => ({
        source: o.source,
        target: o.step?.target ?? null,
        role: o.step && setRole(o.step.target),
        blockType: o.step?.blockType ?? null,
        round: o.step?.round ?? null,
        substitutedWith: o.performed && o.key !== key ? o.result.exercise : null,
        performance: toPerformance(dataset, o),
      })),
      unloggedTargetIds,
    };
    return [{ entry, sets }];
  });
  if (order === 'desc') all.reverse();
  const page = paginate(all, ({ entry }) => `${entry.startedAt}|${entry.sessionId}`, query, order);

  const performed = page.items.flatMap(({ sets }) => sets.filter((o) => o.performed && o.key === key));
  const input = {
    method: 'effective-observations' as const,
    unit: exercise.loadBasis === 'none' ? null : dataset.unit,
    basis: basisOf(exercise),
    asOf: dataset.asOf,
    sampleSize: performed.length,
    sourceIds: performed.map((o) => o.source),
    exclusions: page.items.flatMap(({ sets }) =>
      sets.filter((o) => !performed.includes(o)).map((o) => exclude(o.performed ? 'substituted' : 'skipped', o)),
    ),
    limitations: [...scopeLimitations(dataset, exercise), 'Unlogged sets are unknown, not missed.'],
  };
  const entries = page.items.map(({ entry }) => entry);
  const history: Metric<HistoryEntry[]> =
    entries.length === 0
      ? insufficient(input, 'no_observations', `No ${query.cursor ? 'more sessions include' : 'session includes'} ${exercise.name}.`)
      : available(input, entries, {
          value: null,
          text: `${formatCount(performed.length, 'set')} in ${formatCount(entries.length, 'session')}`,
        });
  return { exercise: summarizeExercise(exercise), order, history, nextCursor: page.nextCursor };
}

export interface AnalyticsQuery {
  exercise: ExerciseId;
  pinReps?: number | undefined;
  pinLoad?: Load | undefined;
}

export interface ExerciseAnalytics {
  exercise: ExerciseSummary | null;
  asOf: Instant;
  pins: PinOptions;
  /** Null when that pin was not requested. */
  pinnedReps: Metric<Series> | null;
  pinnedLoad: Metric<Series> | null;
  /** Measured. Never merge with the estimates. */
  singles: Metric<Series>;
  estimates: Metric<Series>;
  latestEstimate: Metric<number>;
  bestEstimate: Metric<number>;
  records: AthleteRecord[];
}

/** `get_exercise_analytics`: everything the progress screen shows for one movement. */
export function exerciseAnalytics(source: AnalyticsSource, query: AnalyticsQuery): ExerciseAnalytics {
  const dataset = prepare(source);
  const { exercise: id, pinReps, pinLoad } = query;
  const exercise = findExercise(dataset, id);
  return {
    exercise: exercise ? summarizeExercise(exercise) : null,
    asOf: dataset.asOf,
    pins: pinOptions(dataset, query),
    pinnedReps: pinReps === undefined ? null : pinnedRepsSeries(dataset, { exercise: id, reps: pinReps }),
    pinnedLoad: pinLoad === undefined ? null : pinnedLoadSeries(dataset, { exercise: id, load: pinLoad }),
    singles: bestSinglesSeries(dataset, query),
    estimates: estimatedStrengthSeries(dataset, query),
    latestEstimate: latestEstimatedStrength(dataset, query),
    bestEstimate: bestEstimatedStrength(dataset, query),
    records: computeRecords(dataset, { exercise: id }),
  };
}
