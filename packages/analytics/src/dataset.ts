import {
  EXERCISES_BY_ID,
  comparabilityKey,
  compareInstants,
  flattenWorkout,
  isPerformed,
  movementFamily,
  normalizeLoad,
  resolveEffectiveResults,
  resolveTotalLoad,
  resultRef,
} from '@spark/domain';
import type {
  Exercise,
  ExerciseId,
  ExerciseLookup,
  Instant,
  Load,
  LocalDate,
  Session,
  SessionRecord,
  SessionStatus,
  SetResult,
  StrengthSex,
  TotalLoadResult,
  Weight,
  WeightUnit,
  WorkoutStep,
} from '@spark/domain';
import { AnalyticsQueryError } from './envelope';
import type { SourceRef } from './envelope';

export interface BodyWeightReading {
  weight: Weight;
  measuredAt: Instant;
}

export interface DateWindow {
  /** Inclusive session local dates. */
  from?: LocalDate | undefined;
  to?: LocalDate | undefined;
}

/** Everything a metric may depend on. Records must belong to one athlete. */
export interface AnalyticsInput {
  /** In any order. Repeats are merged. */
  sessions: readonly SessionRecord[];
  /** Nothing recorded after this instant is seen. */
  asOf: Instant;
  /** The athlete's preferred unit. Every load in the output uses it. */
  unit: WeightUnit;
  /** Limits every metric to these dates. Omit for all history. */
  window?: DateWindow | undefined;
  /** Resolves bodyweight loads to totals: the latest reading at or before a set applies. Also for the strength score. */
  bodyWeights?: readonly BodyWeightReading[] | undefined;
  /** For the strength score. Null when not filled in. Omit it when the caller may not see private data. */
  strengthSex?: StrengthSex | null | undefined;
  /** Defaults to the built-in catalog. */
  exercises?: ExerciseLookup | undefined;
}

/** One effective result: the latest revision known at `asOf`. */
export interface Observation {
  source: SourceRef;
  result: SetResult;
  session: Session;
  /** The prescribed slot, or null if the result matches none. */
  step: WorkoutStep | null;
  /** What was performed, or null if not in the catalog. */
  exercise: Exercise | null;
  key: string | null;
  performed: boolean;
  performedAt: Instant;
  /** In the athlete's unit, unrounded. Null when unknown or recorded on the wrong basis. */
  load: Load | null;
}

export interface DatasetSession {
  session: Session;
  steps: WorkoutStep[];
  /** Status at `asOf`. */
  status: SessionStatus;
  /** End of the session, or `asOf` while it was still active. */
  until: Instant;
  /** All revisions recorded by `asOf`. */
  results: SetResult[];
  observations: Observation[];
}

/** Resolved input. Build it once with `prepare` to share the work between metrics. */
export interface Dataset {
  asOf: Instant;
  unit: WeightUnit;
  window: DateWindow;
  exercises: ExerciseLookup;
  bodyWeights: readonly BodyWeightReading[];
  /** Undefined when private to the caller. */
  strengthSex: StrengthSex | null | undefined;
  /** Oldest first. */
  sessions: DatasetSession[];
  /** Ignores `window`. */
  allSessions: DatasetSession[];
}

export type AnalyticsSource = AnalyticsInput | Dataset;

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Canonical form, so instants also order as strings. */
export function toInstant(value: Instant, field: string): Instant {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new AnalyticsQueryError(field, `${field} is not a valid instant`);
  return new Date(ms).toISOString();
}

export function prepare(source: AnalyticsSource): Dataset {
  if ('allSessions' in source) return source;
  const asOf = toInstant(source.asOf, 'asOf');
  const base = {
    asOf,
    unit: source.unit,
    window: source.window ?? {},
    exercises: source.exercises ?? EXERCISES_BY_ID,
    bodyWeights: [...(source.bodyWeights ?? [])].sort((a, b) => compareInstants(a.measuredAt, b.measuredAt)),
    strengthSex: source.strengthSex,
  };
  const allSessions = mergeRecords(source.sessions)
    .filter(({ session }) => compareInstants(session.startedAt, asOf) <= 0)
    .map((record) => prepareSession(record, base))
    .sort(
      (a, b) =>
        compareInstants(a.session.startedAt, b.session.startedAt) || compareStrings(a.session.id, b.session.id),
    );
  return { ...base, allSessions, sessions: allSessions.filter(({ session }) => inWindow(session.localDate, base.window)) };
}

export function inWindow(date: LocalDate, { from, to }: DateWindow): boolean {
  return (from === undefined || date >= from) && (to === undefined || date <= to);
}

/** The same dataset limited to some of its sessions. */
export function restrict(dataset: Dataset, keep: (session: Session) => boolean): Dataset {
  return { ...dataset, sessions: dataset.sessions.filter(({ session }) => keep(session)) };
}

/** Overlapping pages or a retried read can repeat a session. The newest session revision wins. */
function mergeRecords(records: readonly SessionRecord[]): SessionRecord[] {
  const merged = new Map<string, SessionRecord>();
  for (const { session, results } of records) {
    const known = merged.get(session.id);
    merged.set(session.id, {
      session: known && known.session.revision >= session.revision ? known.session : session,
      results: [...(known?.results ?? []), ...results.filter((result) => result.sessionId === session.id)],
    });
  }
  return [...merged.values()];
}

function prepareSession(
  { session, results }: SessionRecord,
  { asOf, unit, exercises }: Pick<Dataset, 'asOf' | 'unit' | 'exercises'>,
): DatasetSession {
  const steps = flattenWorkout(session.prescription);
  const byTarget = new Map(steps.map((step) => [step.targetId, step]));
  const ended = session.endedAt !== undefined && compareInstants(session.endedAt, asOf) <= 0;
  const known = results.filter((result) => compareInstants(result.recordedAt, asOf) <= 0);

  const observations = [...resolveEffectiveResults(known, asOf).values()].map((result): Observation => {
    const step = byTarget.get(result.targetId) ?? null;
    const exercise = exercises.get(result.exercise) ?? null;
    const performedAt = toInstant(result.completedAt ?? firstRecordedAt(known, result), 'completedAt');
    return {
      source: {
        ref: resultRef(result),
        sessionId: session.id,
        localDate: session.localDate,
        targetId: result.targetId,
        resultId: result.id,
        revision: result.revision,
        performedAt,
      },
      result,
      session,
      step,
      exercise,
      key: exercise && comparabilityKey(exercise),
      performed: isPerformed(result),
      performedAt,
      load: effectiveLoad(result, step, exercise, unit),
    };
  });
  observations.sort(
    (a, b) =>
      compareInstants(a.performedAt, b.performedAt) ||
      (a.step?.index ?? Infinity) - (b.step?.index ?? Infinity) ||
      compareStrings(a.source.ref, b.source.ref),
  );
  return {
    session,
    steps,
    status: ended ? session.status : 'active',
    until: ended && session.endedAt !== undefined ? session.endedAt : asOf,
    results: known,
    observations,
  };
}

/** Without `completedAt`, a later correction must not make the set look newer. */
function firstRecordedAt(results: readonly SetResult[], result: SetResult): Instant {
  return results
    .filter((other) => other.targetId === result.targetId)
    .reduce((first, other) => (compareInstants(other.recordedAt, first) < 0 ? other.recordedAt : first), result.recordedAt);
}

function effectiveLoad(
  result: SetResult,
  step: WorkoutStep | null,
  exercise: Exercise | null,
  unit: WeightUnit,
): Load | null {
  if (!exercise || !isPerformed(result)) return null;
  if (result.load) return result.load.basis === exercise.loadBasis ? normalizeLoad(result.load, unit) : null;
  if (exercise.loadBasis !== 'bodyweight') return null;
  // As in the domain's exceptions: no load on a bodyweight movement means nothing added, unless some was prescribed.
  const planned = step?.target.exercise === result.exercise ? step.target.load : undefined;
  return planned === undefined || planned.value === 0 ? { value: 0, unit, basis: 'bodyweight' } : null;
}

/** Total mass moved, using the body weight known at the time of the set. Null without a load. */
export function totalLoadOf(dataset: Dataset, observation: Observation): TotalLoadResult | null {
  if (!observation.load) return null;
  const reading = dataset.bodyWeights.findLast(
    ({ measuredAt }) => compareInstants(measuredAt, observation.performedAt) <= 0,
  );
  return resolveTotalLoad(observation.load, {
    implementCount: observation.exercise?.implementCount,
    bodyWeight: reading?.weight,
  });
}

export function findExercise(dataset: Dataset, id: ExerciseId): Exercise | undefined {
  return dataset.exercises.get(id);
}

/** Names of logged movements in the same family that must not be compared with this one. */
export function otherVariants(dataset: Dataset, exercise: Exercise): string[] {
  const key = comparabilityKey(exercise);
  const names = new Set<string>();
  for (const { observations } of dataset.sessions) {
    for (const { performed, exercise: other, key: otherKey } of observations) {
      if (performed && other && otherKey !== key && movementFamily(other.id) === movementFamily(exercise.id)) {
        names.add(other.name);
      }
    }
  }
  return [...names].sort(compareStrings);
}
