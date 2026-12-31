import type { ExerciseId } from './exercise';
import { convertWeight, isSameLoad } from './load';
import type { Load, WeightUnit } from './load';
import { isSameBox, toMeters } from './measure';
import type { BoxHeight, Distance } from './measure';
import type { Id, Instant, TimeZone } from './primitives';
import { SCHEMA_VERSION } from './primitives';
import { SessionSchema, SetResultSchema } from './session';
import type { Session, SetResult } from './session';
import { flattenWorkout, stepPosition } from './steps';
import type { StepPosition, WorkoutStep } from './steps';
import { compareInstants, localDateInZone } from './time';
import type { SetTarget, Workout } from './workout';

/** Absent rather than undefined, so records survive JSON and DynamoDB unchanged. */
function withoutUndefined(record: object): object {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

/** Snapshot a prescription into a new active session. The copy shares nothing with the source workout. */
export function startSession(input: {
  id: Id;
  workout: Workout;
  startedAt: Instant;
  timeZone: TimeZone;
  source?: Session['source'];
}): Session {
  return SessionSchema.parse(withoutUndefined({
    schemaVersion: SCHEMA_VERSION,
    id: input.id,
    revision: 1,
    source: input.source,
    timeZone: input.timeZone,
    localDate: localDateInZone(input.startedAt, input.timeZone),
    status: 'active',
    startedAt: input.startedAt,
    prescription: input.workout,
  }));
}

/** The "Nailed it" result: records the target as performed. Leaves effort unset. */
export function resultFromTarget(target: SetTarget, at: { sessionId: Id; recordedAt: Instant }): SetResult {
  return SetResultSchema.parse(withoutUndefined({
    schemaVersion: SCHEMA_VERSION,
    id: target.id,
    revision: 1,
    sessionId: at.sessionId,
    targetId: target.id,
    exercise: target.exercise,
    status: 'completed',
    load: target.load,
    reps: target.reps,
    durationSeconds: target.durationSeconds,
    distance: target.distance,
    boxHeight: target.boxHeight,
    completedAt: at.recordedAt,
    recordedAt: at.recordedAt,
  }));
}

export type ResultCorrection = Partial<
  Omit<SetResult, 'schemaVersion' | 'id' | 'revision' | 'sessionId' | 'targetId' | 'recordedAt'>
>;

/**
 * The next revision of a result. Does not modify `previous`. Pass `undefined` to clear a field.
 * Changing to `skipped` or `voided` drops the measurements, which stay on the earlier revision.
 */
export function correctResult(previous: SetResult, changes: ResultCorrection, recordedAt: Instant): SetResult {
  const next = { ...previous, ...changes, revision: previous.revision + 1, recordedAt };
  if (next.status === 'skipped' || next.status === 'voided') {
    for (const field of ['load', 'reps', 'durationSeconds', 'distance', 'boxHeight', 'effort'] as const) delete next[field];
  }
  return SetResultSchema.parse(withoutUndefined(next));
}

/** True when work was done, so the numbers are real observations. */
export function isPerformed(result: SetResult): boolean {
  return result.status === 'completed' || result.status === 'partial';
}

/** Globally unambiguous source ID for one observation within an athlete's records. */
export function resultRef(result: Pick<SetResult, 'sessionId' | 'id' | 'revision'>): string {
  return `${result.sessionId}/${result.id}@${result.revision}`;
}

/**
 * The one result that counts for each prescribed set: the highest revision recorded by `asOf`
 * (inclusive; omit it for the current view). Voided slots are absent. Input order and repeated
 * records do not matter. Keyed by target ID, so pass the results of a single session.
 */
export function resolveEffectiveResults(results: readonly SetResult[], asOf?: Instant): Map<Id, SetResult> {
  const latest = new Map<Id, SetResult>();
  for (const result of results) {
    if (asOf !== undefined && compareInstants(result.recordedAt, asOf) > 0) continue;
    const current = latest.get(result.targetId);
    if (!current || supersedes(result, current)) latest.set(result.targetId, result);
  }
  for (const [targetId, result] of latest) if (result.status === 'voided') latest.delete(targetId);
  return latest;
}

function supersedes(a: SetResult, b: SetResult): boolean {
  // Revision wins over time because device clocks drift. The rest only makes ties deterministic.
  return (a.revision - b.revision || compareInstants(a.recordedAt, b.recordedAt) || (a.id > b.id ? 1 : -1)) > 0;
}

/** One way an actual set differed from its prescription. `delta` is actual minus planned. */
export type SetDifference =
  | { kind: 'skipped' }
  | { kind: 'substitution'; planned: ExerciseId; actual: ExerciseId }
  /** `delta` is in `unit`: the planned unit, or the actual one for unplanned added load. Null when unknowable. */
  | { kind: 'load'; planned: Load | null; actual: Load | null; delta: number | null; unit: WeightUnit }
  | { kind: 'reps'; planned: number; actual: number | null; delta: number | null }
  | { kind: 'duration'; planned: number; actual: number | null; delta: number | null }
  | { kind: 'distance'; planned: Distance; actual: Distance | null; deltaMeters: number | null }
  | { kind: 'box-height'; planned: BoxHeight; actual: BoxHeight | null };

/** At most one per prescribed set, however many ways it differed. */
export interface SessionException extends StepPosition {
  target: SetTarget;
  result: SetResult;
  differences: SetDifference[];
}

export interface SessionExceptions {
  exceptions: SessionException[];
  /** Sets with no effective result. Unknown, not skipped and not missed. */
  unloggedTargetIds: Id[];
}

/** Planned versus actual as of an instant, in execution order. */
export function deriveSessionExceptions(
  session: Session,
  results: readonly SetResult[],
  asOf?: Instant,
): SessionExceptions {
  const effective = resolveEffectiveResults(
    results.filter((result) => result.sessionId === session.id),
    asOf,
  );
  const exceptions: SessionException[] = [];
  const unloggedTargetIds: Id[] = [];
  for (const step of flattenWorkout(session.prescription)) {
    const result = effective.get(step.targetId);
    if (!result) {
      unloggedTargetIds.push(step.targetId);
      continue;
    }
    const differences = compareToTarget(step, result);
    if (differences.length > 0) exceptions.push({ ...stepPosition(step), target: step.target, result, differences });
  }
  return { exceptions, unloggedTargetIds };
}

function compareToTarget({ target }: WorkoutStep, result: SetResult): SetDifference[] {
  if (result.status === 'skipped') return [{ kind: 'skipped' }];
  const differences: SetDifference[] = [];

  if (result.exercise !== target.exercise) {
    // Loads of different movements are not comparable, so no load difference is reported.
    differences.push({ kind: 'substitution', planned: target.exercise, actual: result.exercise });
  } else {
    const load = compareLoad(target.load, result.load);
    if (load) differences.push(load);
    if (target.boxHeight && !isSameBox(target.boxHeight, result.boxHeight)) {
      differences.push({ kind: 'box-height', planned: target.boxHeight, actual: result.boxHeight ?? null });
    }
  }

  if (target.reps !== undefined && target.reps !== result.reps) {
    differences.push({ kind: 'reps', ...numbers(target.reps, result.reps) });
  }
  if (target.durationSeconds !== undefined && target.durationSeconds !== result.durationSeconds) {
    differences.push({ kind: 'duration', ...numbers(target.durationSeconds, result.durationSeconds) });
  }
  if (target.distance) {
    const deltaMeters = result.distance ? toMeters(result.distance) - toMeters(target.distance) : null;
    if (deltaMeters === null || Math.abs(deltaMeters) > 1e-6) {
      differences.push({ kind: 'distance', planned: target.distance, actual: result.distance ?? null, deltaMeters });
    }
  }
  return differences;
}

function numbers(planned: number, actual: number | undefined) {
  return { planned, actual: actual ?? null, delta: actual === undefined ? null : actual - planned };
}

function compareLoad(planned: Load | undefined, actual: Load | undefined): SetDifference | undefined {
  if (!planned) {
    // With no prescribed load the athlete chooses, except that plain bodyweight work means nothing added.
    if (actual?.basis !== 'bodyweight' || actual.value === 0) return undefined;
    return { kind: 'load', planned: null, actual, delta: actual.value, unit: actual.unit };
  }
  if (!actual) {
    if (planned.basis === 'bodyweight' && planned.value === 0) return undefined;
    return { kind: 'load', planned, actual: null, delta: null, unit: planned.unit };
  }
  if (isSameLoad(planned, actual)) return undefined;
  const delta =
    planned.basis === actual.basis ? convertWeight(actual.value, actual.unit, planned.unit) - planned.value : null;
  return { kind: 'load', planned, actual, delta, unit: planned.unit };
}
