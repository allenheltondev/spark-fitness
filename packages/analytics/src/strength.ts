import { StrengthLiftSchema, compareWeights, formatWeight, phaseEndDate, roundForDisplay } from '@spark/domain';
import type { Exercise, ExerciseId, LocalDate, Phase, Session, StrengthLift, WeightUnit } from '@spark/domain';
import type { AnalyticsSource, DateWindow, Dataset, Observation } from './dataset';
import { findExercise, inWindow, prepare, restrict } from './dataset';
import { AnalyticsQueryError, available, insufficient } from './envelope';
import type { Display, InsufficientMetric, Method, Metric } from './envelope';
import { compareLoads, toPerformance } from './performance';
import type { Performance } from './performance';
import { estimateRule, explainEmpty, pickBest, recordRule, scopeLimitations, select } from './select';
import type { Selection } from './select';
import { basisOf, buildSeries, loadDisplay, unknownExercise } from './series';
import type { Series } from './series';

/**
 * Epley v1: load × (1 + reps / 30), unrounded and in the load's unit. The one place this formula
 * lives. Written as a single division so that whole-number inputs stay exact.
 */
export function epleyEstimate(load: number, reps: number): number {
  return (load * (30 + reps)) / 30;
}

/** Estimate per unit of load. Divide an estimate by this to invert Epley. */
export function epleyFactor(reps: number): number {
  return epleyEstimate(1, reps);
}

const ESTIMATE_SET = 'set of 2 to 8 reps rated Hard or Maxed';
const ESTIMATE_LIMITATIONS = [
  'An estimate from submaximal sets, not a lifted maximum.',
  'Assumes no reps in reserve, so it can read low for sets rated Hard.',
  'Does not predict repeated sets.',
];

function estimateOf({ load, result }: Observation): number {
  return epleyEstimate(load?.value ?? 0, result.reps ?? 0);
}

function compareEstimates(a: Observation, b: Observation): number {
  const unit = a.load?.unit ?? 'kg';
  return compareWeights({ value: estimateOf(a), unit }, { value: estimateOf(b), unit: b.load?.unit ?? unit });
}

function weightDisplay(value: number, unit: WeightUnit): Display {
  return { value: roundForDisplay(value), text: formatWeight({ value, unit }) };
}

/** The exercise and its qualifying sets, or the reason there can be none. */
function selectEstimates(
  dataset: Dataset,
  id: ExerciseId,
): { exercise: Exercise; selection: Selection } | { missing: InsufficientMetric } {
  const exercise = findExercise(dataset, id);
  if (!exercise) return { missing: unknownExercise('epley', dataset, id) };
  if (!exercise.strengthLift) {
    return {
      missing: insufficient(
        { method: 'epley', unit: dataset.unit, basis: 'total', asOf: dataset.asOf },
        'unsupported_exercise',
        `Strength estimates support barbell bench, squat and deadlift only, not ${exercise.name}.`,
      ),
    };
  }
  return { exercise, selection: select(dataset, exercise, estimateRule) };
}

/** Highest qualifying Epley estimate per session. */
export function estimatedStrengthSeries(source: AnalyticsSource, query: { exercise: ExerciseId }): Metric<Series> {
  const dataset = prepare(source);
  const found = selectEstimates(dataset, query.exercise);
  if ('missing' in found) return found.missing;
  return buildSeries(dataset, found.exercise, found.selection, {
    method: 'epley',
    unit: dataset.unit,
    basis: 'total',
    what: ESTIMATE_SET,
    compare: compareEstimates,
    valueOf: estimateOf,
    displayOf: (value) => weightDisplay(value, dataset.unit),
    limitations: ESTIMATE_LIMITATIONS,
  });
}

export interface RankedEstimate {
  metric: Metric<number>;
  top: { best: Observation; previous: Observation | null } | null;
}

/** The metric with the observations behind it. Use the public functions below outside this package. */
export function rankEstimates(dataset: Dataset, id: ExerciseId, which: 'latest' | 'best'): RankedEstimate {
  const found = selectEstimates(dataset, id);
  if ('missing' in found) return { metric: found.missing, top: null };
  const { exercise, selection } = found;
  const { qualifying, exclusions } = selection;
  const lastSession = qualifying.at(-1)?.session;
  const candidates = which === 'best' ? qualifying : qualifying.filter(({ session }) => session === lastSession);
  const top = pickBest(candidates, compareEstimates);
  const input = {
    method: 'epley' as const,
    unit: dataset.unit,
    basis: 'total' as const,
    asOf: dataset.asOf,
    sampleSize: qualifying.length,
    sourceIds: top ? [top.best.source] : [],
    exclusions,
    limitations: [...ESTIMATE_LIMITATIONS, ...scopeLimitations(dataset, exercise)],
  };
  if (!top) {
    return { metric: insufficient(input, 'no_qualifying_sets', explainEmpty(exercise, ESTIMATE_SET, exclusions)), top };
  }
  const value = estimateOf(top.best);
  return { metric: available(input, value, weightDisplay(value, dataset.unit)), top };
}

/** Best estimate from the most recent session that has one. */
export function latestEstimatedStrength(source: AnalyticsSource, query: { exercise: ExerciseId }): Metric<number> {
  return rankEstimates(prepare(source), query.exercise, 'latest').metric;
}

/** Highest estimate on record. Ties keep the earliest. */
export function bestEstimatedStrength(source: AnalyticsSource, query: { exercise: ExerciseId }): Metric<number> {
  return rankEstimates(prepare(source), query.exercise, 'best').metric;
}

export interface TotalComponent {
  lift: StrengthLift;
  exercise: ExerciseId | null;
  /** Date of the set behind this component. */
  localDate: LocalDate | null;
  metric: Metric<number>;
  performance: Performance | null;
}

export interface StrengthTotal {
  window: { from: LocalDate; to: LocalDate };
  /** Bench, squat, deadlift, always all three. Shown even when the total is withheld. */
  components: TotalComponent[];
  total: Metric<number>;
}

export type PhaseScope = Pick<Phase, 'id' | 'startDate' | 'durationWeeks'>;

/** Sessions started from the phase, plus unplanned ones during its dates. */
export function inPhase(session: Session, phase: PhaseScope): boolean {
  if (session.source) return session.source.phaseId === phase.id;
  return inWindow(session.localDate, { from: phase.startDate, to: phaseEndDate(phase) });
}

function buildTotal(
  dataset: Dataset,
  method: Method,
  window: StrengthTotal['window'],
  limitation: string,
  measure: (exercise: ExerciseId) => Metric<number>,
): StrengthTotal {
  const components = StrengthLiftSchema.options.map((lift): TotalComponent => {
    // A custom catalog may support several variants of a lift. One is chosen, never blended.
    const candidates = [...dataset.exercises.values()]
      .filter((exercise) => exercise.strengthLift === lift)
      .map((exercise) => ({ exercise, metric: measure(exercise.id) }));
    const chosen = candidates.reduce<(typeof candidates)[number] | undefined>(
      (best, next) => (!best || preferred(method, next.metric, best.metric) ? next : best),
      undefined,
    );
    const metric = chosen?.metric ??
      insufficient(
        { method, asOf: dataset.asOf, unit: dataset.unit },
        'unsupported_exercise',
        `The exercise catalog has no supported ${lift}.`,
      );
    const ref = metric.sourceIds[0]?.ref;
    const observation = dataset.sessions.flatMap((s) => s.observations).find((o) => o.source.ref === ref);
    return {
      lift,
      exercise: chosen?.exercise.id ?? null,
      localDate: observation?.source.localDate ?? null,
      metric,
      performance: observation ? toPerformance(dataset, observation) : null,
    };
  });

  const input = {
    method,
    unit: dataset.unit,
    basis: 'total' as const,
    asOf: dataset.asOf,
    sampleSize: components.reduce((sum, { metric }) => sum + metric.sampleSize, 0),
    sourceIds: components.flatMap(({ metric }) => metric.sourceIds),
    exclusions: components.flatMap(({ metric }) => metric.exclusions),
    limitations: [limitation, `Covers ${window.from} through ${window.to}.`],
  };
  const missing = components.filter(({ metric }) => metric.status === 'insufficient').map(({ lift }) => lift);
  if (missing.length > 0) {
    const message = `The total is withheld because ${missing.join(' and ')} ${missing.length === 1 ? 'has' : 'have'} no qualifying set.`;
    return { window, components, total: insufficient(input, 'incomplete_total', message) };
  }
  const value = components.reduce((sum, { metric }) => sum + (metric.value ?? 0), 0);
  return { window, components, total: available(input, value, weightDisplay(value, dataset.unit)) };
}

function preferred(method: Method, next: Metric<number>, best: Metric<number>): boolean {
  if (next.status === 'insufficient') return false;
  if (best.status === 'insufficient') return true;
  if (method === 'achieved-total') return next.value > best.value;
  return (next.sourceIds[0]?.performedAt ?? '') > (best.sourceIds[0]?.performedAt ?? '');
}

/** Sum of each lift's latest qualifying estimate in one phase. */
export function projectedTotal(source: AnalyticsSource, query: { phase: PhaseScope }): StrengthTotal {
  const { phase } = query;
  const dataset = restrict(prepare(source), (session) => inPhase(session, phase));
  return buildTotal(
    dataset,
    'projected-total',
    { from: phase.startDate, to: phaseEndDate(phase) },
    'A projection from estimates made on different days, not a lifted total.',
    (exercise) => latestEstimatedStrength(dataset, { exercise }),
  );
}

/** The same sum over any dates, for the strength score. */
export function estimatedTotal(source: Dataset, window: StrengthTotal['window']): StrengthTotal {
  const dataset = restrict(source, (session) => inWindow(session.localDate, window));
  return buildTotal(dataset, 'projected-total', window, 'Adds up estimates made on different days.', (exercise) =>
    latestEstimatedStrength(dataset, { exercise }),
  );
}

/** Heaviest clean single. Ties keep the earliest. */
export function bestSingle(source: AnalyticsSource, query: { exercise: ExerciseId }): Metric<number> {
  const dataset = prepare(source);
  const exercise = findExercise(dataset, query.exercise);
  if (!exercise) return unknownExercise('best-single', dataset, query.exercise);
  const { qualifying, exclusions } = select(dataset, exercise, recordRule, ({ result }) => result.reps === 1);
  const top = pickBest(qualifying, (a, b) => compareLoads(a.load, b.load));
  const load = top?.best.load;
  const input = {
    method: 'best-single' as const,
    unit: dataset.unit,
    basis: basisOf(exercise),
    asOf: dataset.asOf,
    sampleSize: qualifying.length,
    sourceIds: top ? [top.best.source] : [],
    exclusions,
    limitations: scopeLimitations(dataset, exercise),
  };
  if (!load) return insufficient(input, 'no_qualifying_sets', explainEmpty(exercise, 'single', exclusions));
  return available(input, load.value, loadDisplay(load));
}

/** Sum of actual singles inside an explicit challenge window. Never filled in with estimates. */
export function achievedTotal(source: AnalyticsSource, query: { window: Required<DateWindow> }): StrengthTotal {
  const { from, to } = query.window;
  if (from === undefined || to === undefined) {
    throw new AnalyticsQueryError('window', 'An achieved total needs an explicit challenge window');
  }
  if (from > to) throw new AnalyticsQueryError('window', 'The challenge window ends before it starts');
  const dataset = restrict(prepare(source), (session) => inWindow(session.localDate, { from, to }));
  return buildTotal(
    dataset,
    'achieved-total',
    { from, to },
    'Sums actual singles, which may come from different days.',
    (exercise) => bestSingle(dataset, { exercise }),
  );
}

