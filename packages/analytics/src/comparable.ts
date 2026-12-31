import { compareInstants, comparabilityKey, formatBoxHeight, isSameBox, setRole, targetMeasure, toMeters } from '@spark/domain';
import type { BlockType, BoxHeight, ExerciseId, Id, Instant, LocalDate, SetRole, TargetMeasure, WorkoutStep } from '@spark/domain';
import type { AnalyticsSource, Observation } from './dataset';
import { findExercise, prepare } from './dataset';
import { available, insufficient } from './envelope';
import type { Exclusion, Metric, SourceRef } from './envelope';
import { comparePerformance, formatReps, toPerformance } from './performance';
import type { Performance } from './performance';
import { exclude, pickBest, scopeLimitations } from './select';
import { basisOf, unknownExercise } from './series';

/** Identifies equivalent slots: same variant, set role, block type and prescribed measure. */
export interface ComparableQuery {
  exercise: ExerciseId;
  target: TargetMeasure;
  role: SetRole;
  blockType: BlockType;
  /** Matched against the box actually used, since jumps onto different boxes are not the same work. */
  boxHeight?: BoxHeight | undefined;
  /** Prefer the same round. Without a match in that session, the top set is used. */
  round?: number | undefined;
  /** The session being logged, so that it is not compared with itself. */
  excludeSessionId?: Id | undefined;
  /** Only sessions that started before this instant. */
  before?: Instant | undefined;
}

export interface ComparablePerformance {
  sessionId: Id;
  localDate: LocalDate;
  /** The measure prescribed then. It equals the query target by definition. */
  planned: { reps: number | null; display: string };
  performance: Performance;
  source: SourceRef;
  round: number;
  /** Every equivalent set in that session, in order. */
  sets: { round: number; performance: Performance; source: SourceRef }[];
}

/** Query for the slot on screen. Pass `exercise` when the athlete substitutes a movement. */
export function comparableQuery(
  step: WorkoutStep,
  options: Pick<ComparableQuery, 'excludeSessionId' | 'before'> & { exercise?: ExerciseId } = {},
): ComparableQuery {
  const { exercise = step.target.exercise, ...rest } = options;
  return {
    exercise,
    target: targetMeasure(step.target),
    role: setRole(step.target),
    blockType: step.blockType,
    boxHeight: step.target.boxHeight,
    round: step.round,
    ...rest,
  };
}

export function isSameMeasure(a: TargetMeasure, b: TargetMeasure): boolean {
  if (a.kind === 'reps') return b.kind === 'reps' && a.reps === b.reps;
  if (a.kind === 'duration') return b.kind === 'duration' && a.durationSeconds === b.durationSeconds;
  return b.kind === 'distance' && Math.abs(toMeters(a.distance) - toMeters(b.distance)) <= 1e-6;
}

export function formatMeasure(measure: TargetMeasure): string {
  if (measure.kind === 'reps') return formatReps(measure.reps);
  if (measure.kind === 'duration') return `${measure.durationSeconds} s`;
  return `${measure.distance.value} ${measure.distance.unit}`;
}

/**
 * The most recent actual performance of an equivalent slot, however many weeks ago. The rep target
 * must match; the reps achieved may not, since a miss is still what happened last time.
 * Insufficient means there is no ghost to show.
 */
export function findComparable(source: AnalyticsSource, query: ComparableQuery): Metric<ComparablePerformance> {
  const dataset = prepare(source);
  const exercise = findExercise(dataset, query.exercise);
  if (!exercise) return unknownExercise('last-comparable', dataset, query.exercise);
  const key = comparabilityKey(exercise);
  const isEquivalent = ({ step }: Observation) =>
    step !== null &&
    step.blockType === query.blockType &&
    setRole(step.target) === query.role &&
    isSameMeasure(targetMeasure(step.target), query.target);

  const exclusions: Exclusion[] = [];
  const base = {
    method: 'last-comparable' as const,
    unit: exercise.loadBasis === 'none' ? null : dataset.unit,
    basis: basisOf(exercise),
    asOf: dataset.asOf,
    exclusions,
  };
  const limitations = scopeLimitations(dataset, exercise);

  for (const { session, observations } of dataset.sessions.toReversed()) {
    if (session.id === query.excludeSessionId) continue;
    if (query.before !== undefined && compareInstants(session.startedAt, query.before) >= 0) continue;
    const slots = observations.filter(isEquivalent);
    exclusions.push(
      ...slots
        .filter((o) => o.step?.target.exercise === exercise.id && (!o.performed || o.key !== key))
        .map((o) => exclude(o.performed ? 'substituted' : 'skipped', o)),
    );
    const done = slots.filter((o) => o.performed && o.key === key);
    const sameBox = (o: Observation) => isSameBox(o.result.boxHeight, query.boxHeight);
    // Planned on this box but done on another, or not recorded.
    exclusions.push(
      ...done.filter((o) => !sameBox(o) && isSameBox(o.step?.target.boxHeight, query.boxHeight)).map((o) => exclude('different_box', o)),
    );
    const matches = done
      .filter(sameBox)
      .sort((a, b) => (a.step?.index ?? 0) - (b.step?.index ?? 0));
    const chosen = matches.find((o) => o.step?.round === query.round) ?? pickBest(matches, comparePerformance)?.best;
    if (!chosen?.step) continue;

    const performance = toPerformance(dataset, chosen);
    if (performance.flags.length > 0) limitations.push(`That set was flagged: ${performance.flags.join(', ')}.`);
    if (performance.effort === null) limitations.push('Effort was not rated.');
    const measure = targetMeasure(chosen.step.target);
    return available(
      { ...base, sampleSize: matches.length, sourceIds: matches.map((o) => o.source), limitations },
      {
        sessionId: session.id,
        localDate: session.localDate,
        planned: { reps: measure.kind === 'reps' ? measure.reps : null, display: formatMeasure(measure) },
        performance,
        source: chosen.source,
        round: chosen.step.round,
        sets: matches.map((o) => ({
          round: o.step?.round ?? 0,
          performance: toPerformance(dataset, o),
          source: o.source,
        })),
      },
      { value: null, text: `${performance.display} on ${session.localDate}` },
    );
  }
  return insufficient(
    { ...base, limitations },
    'no_comparable',
    `No earlier ${query.role} set of ${exercise.name} with a target of ${formatMeasure(query.target)}${query.boxHeight ? ` on a ${formatBoxHeight(query.boxHeight)}` : ''} in a ${query.blockType} block.`,
  );
}
