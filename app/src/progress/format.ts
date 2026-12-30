import type { AthleteRecord, Metric } from '@spark/analytics';
import { formatDate } from '../dates';

/** What each method does, in words. The figures themselves always come from the server. */
export const FORMULAS: Record<string, string> = {
  'epley-v1':
    'Estimated max = load × (1 + reps ÷ 30), known as Epley. Each session counts its highest qualifying set: a clean work set of 2 to 8 reps rated Hard or Maxed.',
  'best-single-v1': 'The heaviest single rep actually lifted in each session. Nothing is calculated.',
  'pinned-reps-v1': 'The heaviest load lifted for exactly the pinned rep count in each session.',
  'pinned-load-v1': 'The most reps done at exactly the pinned weight in each session.',
  'projected-total-v1':
    'The latest estimated max of squat, bench and deadlift in this phase, added together. Withheld unless all three have one.',
  'achieved-total-v1':
    'The heaviest clean single of squat, bench and deadlift within the dates shown, added together. Estimates never fill a gap.',
};

export const GAP_NOTES = {
  skipped: 'skipped',
  unlogged: 'not logged',
  no_qualifying_set: 'no qualifying set',
} as const;

export const shortDay = (date: string) => formatDate(date, { month: 'short', day: 'numeric' });
export const day = (date: string) => formatDate(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
export const instant = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const recordLabel = ({ category, qualifier }: AthleteRecord): string =>
  ({
    'heaviest-load': 'Heaviest lift',
    'load-at-reps': `Heaviest for ${qualifier}`,
    'reps-at-load': `Most reps at ${qualifier}`,
    'estimated-max': 'Estimated max (calculated)',
  })[category];

export const textOf = (metric: Metric<unknown>): string | null => metric.display?.text ?? null;
