import { daysBetween } from '@spark/domain';
import type { LocalDate } from '@spark/domain';

/** Proposed product rules. Changing one needs a new method version. */
export const TREND_RULES = {
  /** A trend describes this many days, ending today or at the end of the chosen dates. */
  days: 84,
  minSessions: 6,
  minSpanDays: 28,
  /** Older evidence says nothing about now. */
  maxAgeDays: 28,
  /**
   * Mann–Kendall, two-sided. Stricter than the usual 0.05 because the test assumes independent sessions
   * and training has carry-over. The README has the error rates and the corrections that did worse.
   */
  significance: 0.01,
  /** Smallest change worth calling one, as a share of the median value. */
  minChange: 0.01,
  /** The same for pace decay, which is already a percentage. */
  minPacePoints: 1,
  minHoldouts: 5,
  /** The most recent ones. */
  maxHoldouts: 12,
  /** Sessions in the recent-average baseline. */
  averageOf: 3,
  /** A forecast must miss by at most this share of the better baseline's miss. */
  maxErrorRatio: 0.9,
  minCycleSeconds: 10,
  minRounds: 3,
  minMoodAnswers: 5,
} as const;

export interface Observed {
  localDate: LocalDate;
  value: number;
}

export interface PairCounts {
  higher: number;
  lower: number;
  equal: number;
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Later against earlier for every pair of sessions on different dates. `points` are oldest first. */
function pairSlopes(points: readonly Observed[]): number[] {
  return points.flatMap((later, i) =>
    points.slice(0, i).flatMap((earlier) => {
      const days = daysBetween(earlier.localDate, later.localDate);
      return days > 0 ? [(later.value - earlier.value) / days] : [];
    }),
  );
}

export function countPairs(points: readonly Observed[]): PairCounts {
  const slopes = pairSlopes(points);
  // Unit conversion leaves noise far below anything an athlete can load.
  const higher = slopes.filter((slope) => slope > 1e-9).length;
  const lower = slopes.filter((slope) => slope < -1e-9).length;
  return { higher, lower, equal: slopes.length - higher - lower };
}

/** Theil–Sen: the median slope of all pairs and the median intercept, so that one odd session cannot tilt the line. */
export function fitLine(points: readonly Observed[]): { perDay: number; at: (date: LocalDate) => number } {
  const origin = points[0]!.localDate;
  const perDay = median(pairSlopes(points));
  const base = median(points.map(({ localDate, value }) => value - perDay * daysBetween(origin, localDate)));
  return { perDay, at: (date) => base + perDay * daysBetween(origin, date) };
}

/**
 * How often `n` values in random order would lean at least this far either way (Mann–Kendall, exact).
 * Ties and same-day pairs count for neither side, which only makes the test stricter.
 */
export function orderByChance(n: number, { higher, lower }: PairCounts): number {
  const lead = Math.abs(higher - lower);
  if (lead === 0) return 1;
  // odds[k]: chance that a random order of the first m values has k pairs out of order.
  let odds = [1];
  for (let m = 2; m <= n; m += 1) {
    const next = new Array<number>((m * (m - 1)) / 2 + 1).fill(0);
    let running = 0;
    for (let k = 0; k < next.length; k += 1) {
      running += (odds[k] ?? 0) - (odds[k - m] ?? 0);
      next[k] = running / m;
    }
    odds = next;
  }
  const most = Math.floor(((n * (n - 1)) / 2 - lead) / 2);
  return Math.min(1, 2 * odds.slice(0, most + 1).reduce((sum, chance) => sum + chance, 0));
}

export type Shortfall = 'too_few_sessions' | 'span_too_short' | 'stale';

/** Why these sessions cannot carry a trend on `on`, or null if they can. The backtest applies the same test. */
export function shortfall(points: readonly Observed[], on: LocalDate): Shortfall | null {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.length < TREND_RULES.minSessions) return 'too_few_sessions';
  if (daysBetween(first.localDate, last.localDate) < TREND_RULES.minSpanDays) return 'span_too_short';
  return daysBetween(last.localDate, on) > TREND_RULES.maxAgeDays ? 'stale' : null;
}

/** Holds back one session at a time, oldest first, and predicts it from strictly earlier dates only. */
export function backtestLine<P extends Observed>(points: readonly P[]) {
  return points
    .flatMap((point) => {
      const known = points.filter(({ localDate }) => {
        const age = daysBetween(localDate, point.localDate);
        return age > 0 && age < TREND_RULES.days;
      });
      if (shortfall(known, point.localDate)) return [];
      const last = known.at(-1)!;
      return {
        point,
        trend: fitLine(known).at(point.localDate),
        carryForward: last.value,
        recentAverage: mean(known.slice(-TREND_RULES.averageOf).map(({ value }) => value)),
        daysAhead: daysBetween(last.localDate, point.localDate),
      };
    })
    .slice(-TREND_RULES.maxHoldouts);
}
