import { compareWeights, convertWeight, formatBoxHeight, formatLoad, roundForDisplay, toMeters } from '@spark/domain';
import type { BoxHeight, Distance, Effort, Load, ResultFlag, SetResult, Weight } from '@spark/domain';
import type { Dataset, Observation } from './dataset';
import { totalLoadOf } from './dataset';

/** What was actually done in one set. */
export interface Performance {
  status: SetResult['status'];
  /** In the athlete's unit, unrounded. Null when unknown. */
  load: Load | null;
  /** Exactly as logged, in the logged unit. */
  recordedLoad: Load | null;
  /** All implements, or body weight included. Null when it cannot be resolved. */
  totalLoad: Weight | null;
  reps: number | null;
  durationSeconds: number | null;
  distance: Distance | null;
  /** The box actually used. Null when there was none or it is unknown. */
  boxHeight: BoxHeight | null;
  /** Null is unknown, never maximal. */
  effort: Effort | null;
  flags: ResultFlag[];
  /** Such as `100 lb × 5`, `Bodyweight × 8` or `45 s`. */
  display: string;
}

export function toPerformance(dataset: Dataset, observation: Observation): Performance {
  const { result, load } = observation;
  const total = totalLoadOf(dataset, observation);
  return {
    status: result.status,
    load,
    recordedLoad: result.load ?? null,
    totalLoad: total?.resolved ? total.total : null,
    reps: result.reps ?? null,
    durationSeconds: result.durationSeconds ?? null,
    distance: result.distance ?? null,
    boxHeight: result.boxHeight ?? null,
    effort: result.effort ?? null,
    flags: [...(result.flags ?? [])].sort(),
    display: formatPerformance(result, load),
  };
}

export const formatReps = (reps: number): string => `${reps} ${reps === 1 ? 'rep' : 'reps'}`;

function formatPerformance(result: SetResult, load: Load | null): string {
  if (result.status === 'skipped') return 'Skipped';
  const { reps, durationSeconds, distance } = result;
  const work = [
    ...(reps === undefined ? [] : [load ? `${reps}` : formatReps(reps)]),
    ...(distance ? [`${roundForDisplay(distance.value)} ${distance.unit}`] : []),
    ...(durationSeconds === undefined ? [] : [`${roundForDisplay(durationSeconds)} s`]),
  ].join(' in ');
  return (load ? `${formatLoad(load)} × ${work}` : work) + (result.boxHeight ? ` on a ${formatBoxHeight(result.boxHeight)}` : '');
}

/** Order loads on the same basis across units, tolerating conversion noise. */
export function compareLoads(a: Load | null, b: Load | null): number {
  if (!a || !b) return Number(a !== null) - Number(b !== null);
  return compareWeights(a, b);
}

/** Heavier first, then more reps, longer and farther. For picking a top set within one variant. */
export function comparePerformance(a: Observation, b: Observation): number {
  const meters = ({ result }: Observation) => (result.distance ? toMeters(result.distance) : -1);
  return (
    compareLoads(a.load, b.load) ||
    (a.result.reps ?? -1) - (b.result.reps ?? -1) ||
    (a.result.durationSeconds ?? -1) - (b.result.durationSeconds ?? -1) ||
    meters(a) - meters(b)
  );
}

/** Stable text key for grouping equal loads whatever unit they were logged in. */
export function loadKey(load: Load): string {
  // Offset keeps assisted (negative) loads in numeric order when sorted as text.
  return (convertWeight(load.value, load.unit, 'kg') + 10_000).toFixed(6).padStart(12, '0');
}
