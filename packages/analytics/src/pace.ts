import { comparabilityKey, compareInstants, convertWeight, isSameBox, roundForDisplay, targetMeasure } from '@spark/domain';
import type { ExerciseId, Id, Instant, Pause, WeightUnit } from '@spark/domain';
import { isSameMeasure } from './comparable';
import type { AnalyticsSource, DatasetSession } from './dataset';
import { findExercise, prepare, totalLoadOf } from './dataset';
import { available, insufficient } from './envelope';
import type { ExclusionReason, Metric } from './envelope';
import { explainEmpty, liftedRule, scopeLimitations, select } from './select';
import { unknownExercise } from './series';

/**
 * Milliseconds from start to `until`, rest included and explicit pauses removed. Pauses may overlap,
 * run past `until` or still be open.
 */
export function activeElapsedMs(span: { startedAt: Instant; until: Instant; pauses?: readonly Pause[] | undefined }): number {
  const start = Date.parse(span.startedAt);
  const end = Date.parse(span.until);
  let elapsed = Math.max(0, end - start);
  let counted = start;
  for (const pause of [...(span.pauses ?? [])].sort((a, b) => compareInstants(a.startedAt, b.startedAt))) {
    const from = Math.max(counted, Date.parse(pause.startedAt));
    const to = Math.min(end, pause.endedAt === undefined ? end : Date.parse(pause.endedAt));
    if (to > from) {
      elapsed -= to - from;
      counted = to;
    }
  }
  return elapsed;
}

/** Sum of total load × reps, per active minute. Null without elapsed time. */
export function densityPerMinute(sets: readonly { totalLoad: number; reps: number }[], elapsedMs: number): number | null {
  if (elapsedMs <= 0) return null;
  return sets.reduce((sum, { totalLoad, reps }) => sum + totalLoad * reps, 0) / (elapsedMs / 60_000);
}

export const densityUnit = (unit: WeightUnit): string => `${unit}·reps/min`;

/** When one block ran. */
export interface BlockSpan {
  startedAt: Instant;
  until: Instant;
}

/**
 * A block's recorded start to its last performed set, or to `until` while sets are still open in an
 * active session. Null without a start, or when sets of the block and another block were interleaved,
 * since the time between then belongs to neither.
 */
export function blockSpan(side: Pick<DatasetSession, 'session' | 'steps' | 'status' | 'until' | 'observations'>, blockId: Id): BlockSpan | null {
  const startedAt = side.session.blockStarts?.find((start) => start.blockId === blockId)?.startedAt;
  if (startedAt === undefined) return null;
  const own = side.observations.filter((o) => o.performed && o.step?.blockId === blockId);
  if (own.some((o) => compareInstants(o.performedAt, startedAt) < 0)) return null;
  const open =
    side.status === 'active' &&
    side.steps.some((step) => step.blockId === blockId && !side.observations.some((o) => o.step === step));
  const until = open ? side.until : own.at(-1)?.performedAt;
  if (until === undefined) return null;
  const interleaved = side.observations.some(
    (o) =>
      o.performed &&
      o.step?.blockId !== blockId &&
      compareInstants(o.performedAt, startedAt) > 0 &&
      compareInstants(o.performedAt, until) < 0,
  );
  return interleaved ? null : { startedAt, until };
}

/**
 * One movement's working density. Time is that of the blocks holding the counted sets, or the whole
 * session when any of those has no timing. Asks for a single exercise so that different implements
 * are never added together.
 */
export function sessionDensity(source: AnalyticsSource, query: { sessionId: Id; exercise: ExerciseId }): Metric<number> {
  const dataset = prepare(source);
  const exercise = findExercise(dataset, query.exercise);
  if (!exercise) return unknownExercise('density', dataset, query.exercise);
  const unit = densityUnit(dataset.unit);
  const base = { method: 'density' as const, unit, asOf: dataset.asOf };
  const target = dataset.sessions.find(({ session }) => session.id === query.sessionId);
  if (!target) return insufficient(base, 'unknown_session', `No session "${query.sessionId}" is available.`);

  const { qualifying, exclusions } = select({ ...dataset, sessions: [target] }, exercise, (observation) => {
    const reasons: ExclusionReason[] = liftedRule(observation);
    const total = totalLoadOf(dataset, observation);
    return total && !total.resolved && reasons.length === 0 ? [total.reason] : reasons;
  });
  const blockIds = [...new Set(qualifying.flatMap(({ step }) => (step ? [step.blockId] : [])))];
  const spans = blockIds.map((blockId) => blockSpan(target, blockId));
  const timed = spans.length > 0 && spans.every((span) => span !== null);
  const input = {
    ...base,
    sampleSize: qualifying.length,
    sourceIds: qualifying.map((observation) => observation.source),
    exclusions,
    limitations: [
      timed
        ? 'Time covers the blocks with this movement, including rest and paired movements, minus explicit pauses.'
        : 'Time covers the whole session, including rest and other movements, minus explicit pauses.',
      ...(exercise.implementCount === 2 ? ['Both implements count toward the load.'] : []),
      ...scopeLimitations({ ...dataset, sessions: [target] }, exercise).filter((text) => !text.startsWith('Loads are')),
    ],
  };
  if (qualifying.length === 0) {
    return insufficient(input, 'no_qualifying_sets', explainEmpty(exercise, 'loaded working set', exclusions));
  }
  const sets = qualifying.map((observation) => {
    const total = totalLoadOf(dataset, observation);
    return {
      totalLoad: total?.resolved ? convertWeight(total.total.value, total.total.unit, dataset.unit) : 0,
      reps: observation.result.reps ?? 0,
    };
  });
  const elapsed = timed
    ? spans.reduce((sum, span) => sum + activeElapsedMs({ ...span, pauses: target.session.pauses }), 0)
    : elapsedAt(target, target.until);
  const value = densityPerMinute(sets, elapsed);
  if (value === null) return insufficient(input, 'no_elapsed_time', 'The session has no active time yet.');
  return available(input, value, { value: roundForDisplay(value), text: `${roundForDisplay(value)} ${unit}` });
}

function elapsedAt({ session }: DatasetSession, until: Instant): number {
  return activeElapsedMs({ startedAt: session.startedAt, until, pauses: session.pauses });
}

/** Previous minus current, in seconds. Positive means ahead of the ghost. */
export function ghostLeadSeconds(previousElapsedMs: number, currentElapsedMs: number): number {
  return (previousElapsedMs - currentElapsedMs) / 1000;
}

/** `1:05 ahead`, `0:12 behind` or `Even`. */
export function formatLead(seconds: number): string {
  const whole = Math.round(Math.abs(seconds));
  if (whole === 0) return 'Even';
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')} ${seconds > 0 ? 'ahead' : 'behind'}`;
}

/**
 * Lead over an earlier session on completing the same prescribed set. Both sessions must have
 * performed the same prescribed movements and measures up to it, so skipping work never looks faster.
 */
export function ghostLead(
  source: AnalyticsSource,
  query: { previousSessionId: Id; currentSessionId: Id; targetId: Id },
): Metric<number> {
  const dataset = prepare(source);
  const base = { method: 'ghost-lead' as const, unit: 's', asOf: dataset.asOf };
  const find = (id: Id) => dataset.sessions.find(({ session }) => session.id === id);
  const previous = find(query.previousSessionId);
  const current = find(query.currentSessionId);
  if (!previous || !current) {
    const id = previous ? query.currentSessionId : query.previousSessionId;
    return insufficient(base, 'unknown_session', `No session "${id}" is available.`);
  }
  const index = current.steps.findIndex((step) => step.targetId === query.targetId);
  const route = current.steps.slice(0, index + 1);
  const matches = route.every((step, i) => {
    const other = previous.steps[i];
    return (
      other !== undefined &&
      other.target.exercise === step.target.exercise &&
      other.intervalSeconds === step.intervalSeconds &&
      isSameBox(other.target.boxHeight, step.target.boxHeight) &&
      isSameMeasure(targetMeasure(other.target), targetMeasure(step.target))
    );
  });
  if (index < 0 || !matches) {
    return insufficient(base, 'checkpoint_mismatch', 'The sessions do not prescribe the same work up to this set.');
  }

  const arrive = (side: DatasetSession) => {
    const done = side.steps.slice(0, index + 1).map((step) => side.observations.find((o) => o.step === step));
    const keyOf = (id: ExerciseId | undefined) => {
      const exercise = id === undefined ? undefined : findExercise(dataset, id);
      return exercise && comparabilityKey(exercise);
    };
    if (!done.every((o) => o?.performed && o.key === keyOf(o.step?.target.exercise) && isSameBox(o.result.boxHeight, o.step?.target.boxHeight))) return null;
    const last = done.at(-1);
    return last?.result.completedAt === undefined
      ? null
      : { elapsedMs: elapsedAt(side, last.result.completedAt), source: last.source };
  };
  const [before, now] = [arrive(previous), arrive(current)];
  if (!before || !now) {
    return insufficient(
      base,
      'checkpoint_not_reached',
      `The ${before ? 'current' : 'previous'} session has not performed and timed every prescribed set up to this one.`,
    );
  }
  const value = ghostLeadSeconds(before.elapsedMs, now.elapsedMs);
  return available(
    {
      ...base,
      sampleSize: 2,
      sourceIds: [before.source, now.source],
      limitations: ['Compares time only. Loads and achieved reps may differ.'],
    },
    value,
    { value: Math.round(value), text: formatLead(value) },
  );
}
