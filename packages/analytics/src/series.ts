import { formatLoad, isSameLoad, normalizeLoad, roundForDisplay } from '@spark/domain';
import type { Exercise, ExerciseId, Id, Instant, Load, LocalDate } from '@spark/domain';
import type { AnalyticsSource, Dataset, Observation } from './dataset';
import { findExercise, prepare } from './dataset';
import { AnalyticsQueryError, available, insufficient } from './envelope';
import type { Display, Method, Metric, SourceRef } from './envelope';
import { compareLoads, formatReps, loadKey, toPerformance } from './performance';
import type { Performance } from './performance';
import { explainEmpty, liftedRule, pickBest, scopeLimitations, select, selectOnLatestBox } from './select';
import type { Selection } from './select';

export interface SeriesPoint {
  sessionId: Id;
  localDate: LocalDate;
  performedAt: Instant;
  value: number;
  display: Display;
  performance: Performance;
  source: SourceRef;
}

/** A session that planned or included the movement but has no point. Draw a break, never a zero. */
export interface SeriesGap {
  sessionId: Id;
  localDate: LocalDate;
  reason: 'skipped' | 'unlogged' | 'no_qualifying_set';
}

export interface Series {
  /** Oldest first, at most one per session. */
  points: SeriesPoint[];
  gaps: SeriesGap[];
}

interface SeriesSpec {
  method: Method;
  unit: string;
  basis: Load['basis'] | null;
  what: string;
  compare: (a: Observation, b: Observation) => number;
  valueOf: (observation: Observation) => number;
  displayOf: (value: number) => Display;
  limitations?: string[];
}

export function buildSeries(
  dataset: Dataset,
  exercise: Exercise,
  { qualifying, exclusions }: Selection,
  spec: SeriesSpec,
): Metric<Series> {
  const points: SeriesPoint[] = [];
  const gaps: SeriesGap[] = [];
  for (const { session, steps, status, observations } of dataset.sessions) {
    const { id: sessionId, localDate } = session;
    const top = pickBest(
      qualifying.filter((observation) => observation.session === session),
      spec.compare,
    );
    if (top) {
      const value = spec.valueOf(top.best);
      points.push({
        sessionId,
        localDate,
        performedAt: top.best.performedAt,
        value,
        display: spec.displayOf(value),
        performance: toPerformance(dataset, top.best),
        source: top.best.source,
      });
      continue;
    }
    const planned = steps.filter((step) => step.target.exercise === exercise.id);
    const logged = observations.filter(
      ({ step, result }) => step?.target.exercise === exercise.id || result.exercise === exercise.id,
    );
    if (planned.length === 0 && logged.length === 0) continue;
    if (logged.length === 0) {
      // Still under way: the sets are pending, not missing.
      if (status !== 'active') gaps.push({ sessionId, localDate, reason: 'unlogged' });
    } else {
      const skipped = logged.length >= planned.length && logged.every(({ performed }) => !performed);
      gaps.push({ sessionId, localDate, reason: skipped ? 'skipped' : 'no_qualifying_set' });
    }
  }

  const flagged = points.filter(({ performance }) => performance.flags.length > 0).length;
  const input = {
    method: spec.method,
    unit: spec.unit,
    basis: spec.basis,
    asOf: dataset.asOf,
    sampleSize: qualifying.length,
    sourceIds: points.map((point) => point.source),
    exclusions,
    limitations: [
      ...(spec.limitations ?? []),
      ...scopeLimitations(dataset, exercise),
      ...(points.length === 1 ? ['Only one session has data, so there is no trend.'] : []),
      ...(flagged > 0 ? [`Includes ${formatCount(flagged, 'set')} with discomfort or form breakdown.`] : []),
    ],
  };
  const latest = points.at(-1);
  if (!latest) return insufficient(input, 'no_qualifying_sets', explainEmpty(exercise, spec.what, exclusions));
  return available(input, { points, gaps }, {
    value: latest.display.value,
    text: `Latest ${latest.display.text} on ${latest.localDate}, ${formatCount(points.length, 'session')}`,
  });
}

export const formatCount = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

export function unknownExercise(method: Method, dataset: Dataset, id: ExerciseId) {
  return insufficient(
    { method, asOf: dataset.asOf, unit: dataset.unit },
    'unknown_exercise',
    `"${id}" is not in the exercise catalog.`,
  );
}

export function basisOf(exercise: Exercise): Load['basis'] | null {
  return exercise.loadBasis === 'none' ? null : exercise.loadBasis;
}

export function loadDisplay(load: Load): Display {
  return { value: roundForDisplay(load.value), text: formatLoad(load) };
}

function heaviestSeries(dataset: Dataset, id: ExerciseId, reps: number, method: Method, what: string): Metric<Series> {
  const exercise = findExercise(dataset, id);
  if (!exercise) return unknownExercise(method, dataset, id);
  const basis = basisOf(exercise);
  const { selection, limitations } = selectOnLatestBox(
    dataset,
    exercise,
    liftedRule,
    ({ result }) => result.reps === undefined || result.reps === reps,
  );
  return buildSeries(dataset, exercise, selection, {
    method,
    unit: dataset.unit,
    basis,
    what,
    limitations,
    compare: (a, b) => compareLoads(a.load, b.load),
    valueOf: ({ load }) => load?.value ?? 0,
    displayOf: (value) => loadDisplay({ value, unit: dataset.unit, basis: basis ?? 'total' }),
  });
}

/** Highest load at exactly `reps`, per session. */
export function pinnedRepsSeries(source: AnalyticsSource, query: { exercise: ExerciseId; reps: number }): Metric<Series> {
  if (!Number.isInteger(query.reps) || query.reps < 1) {
    throw new AnalyticsQueryError('reps', 'reps must be a whole number of at least 1');
  }
  return heaviestSeries(prepare(source), query.exercise, query.reps, 'pinned-reps', `set of ${formatReps(query.reps)}`);
}

/** Heaviest actual single per session. A measured result, kept apart from estimates. */
export function bestSinglesSeries(source: AnalyticsSource, query: { exercise: ExerciseId }): Metric<Series> {
  return heaviestSeries(prepare(source), query.exercise, 1, 'best-single', 'single');
}

/** Most reps at exactly `load`, per session. Equal loads match across units. A logged zero is a real result. */
export function pinnedLoadSeries(source: AnalyticsSource, query: { exercise: ExerciseId; load: Load }): Metric<Series> {
  const dataset = prepare(source);
  const exercise = findExercise(dataset, query.exercise);
  if (!exercise) return unknownExercise('pinned-load', dataset, query.exercise);
  const pin = normalizeLoad(query.load, dataset.unit);
  if (pin.basis !== exercise.loadBasis) {
    return insufficient(
      { method: 'pinned-load', unit: 'reps', asOf: dataset.asOf },
      'basis_mismatch',
      `${exercise.name} is logged with load basis "${exercise.loadBasis}", so a "${pin.basis}" load cannot be compared.`,
    );
  }
  const { selection, limitations } = selectOnLatestBox(dataset, exercise, liftedRule, ({ load }) => !load || isSameLoad(load, pin));
  return buildSeries(dataset, exercise, selection, {
    method: 'pinned-load',
    unit: 'reps',
    basis: null,
    what: `set at ${formatLoad(pin)}`,
    limitations,
    compare: (a, b) => (a.result.reps ?? 0) - (b.result.reps ?? 0),
    valueOf: ({ result }) => result.reps ?? 0,
    displayOf: (value) => ({ value, text: formatReps(value) }),
  });
}

export interface PinOptions {
  reps: number[];
  loads: { load: Load; display: string }[];
}

/** Rep counts and loads that have at least one point, for pin pickers. Ascending. */
export function pinOptions(source: AnalyticsSource, query: { exercise: ExerciseId }): PinOptions {
  const dataset = prepare(source);
  const exercise = findExercise(dataset, query.exercise);
  const sets = exercise ? select(dataset, exercise, liftedRule).qualifying : [];
  const loads = new Map<string, Load>();
  for (const { load } of sets) if (load && !loads.has(loadKey(load))) loads.set(loadKey(load), load);
  return {
    reps: [...new Set(sets.map(({ result }) => result.reps ?? 0))].filter((reps) => reps > 0).sort((a, b) => a - b),
    loads: [...loads.values()].sort(compareLoads).map((load) => ({ load, display: formatLoad(load) })),
  };
}
