import type { AthleteRecord, Metric } from '@spark/analytics';
import { formatDate } from '../dates';

/** What each method does, in words. The figures themselves always come from the server. */
export const FORMULAS: Record<string, string> = {
  'epley-v1':
    'Estimated max = load × (1 + reps ÷ 30), known as Epley. Each session counts its highest qualifying set: a clean work set of 2 to 8 reps rated Hard or Maxed.',
  'best-single-v1': 'The heaviest single rep actually lifted in each session. Nothing is calculated.',
  'pinned-reps-v1': 'The heaviest load lifted for exactly the pinned rep count in each session.',
  'pinned-load-v1': 'The most reps done at exactly the pinned weight in each session.',
  'trend-v2':
    'The rate is the median change between every pair of sessions. A direction is given only when the order of the sessions would come up by chance at most 1 time in 100 if sessions did not affect each other, and the change is at least 1% (1 point for pace). It needs 6 sessions, 28 days between the first and the last, and one from the last 28 days.',
  'strength-backtest-v1':
    'Each recent session was held back and predicted from earlier dates only: by the trend line, by repeating the last result, and by the average of the last 3. The figure is the average miss.',
  'strength-forecast-v2':
    'The trend line continued to your usual next session. Shown only when the trend is clear and, on at least 5 held-back sessions, the line missed by at least 10% less than both simple guesses.',
  'density-v2': 'Load × reps of the working sets, added up and divided by the active minutes of the blocks that hold them, or of the whole session when those blocks were not timed.',
  'pace-decay-v1':
    'A round runs from logging one set to logging the next. The figure is how much longer the later half of the matching rounds took than the earlier half. It needs 3 matching sets in a row.',
  'mood-pairs-v1':
    'Counts sessions by your answer after training or, without one, by the ratings before and after. It needs 5 answers in 12 weeks.',
  'projected-total-v1':
    'The latest estimated max of squat, bench and deadlift in this phase, added together. Withheld unless all three have one.',
  'dots-v1':
    'DOTS = estimated total × 500 ÷ a published curve of body weight, in kilograms. The total adds the latest estimated max of squat, bench and deadlift from the last 12 weeks.',
  'achieved-total-v1':
    'The heaviest clean single of squat, bench and deadlift within the dates shown, added together. Estimates never fill a gap.',
};

export const GAP_NOTES = {
  skipped: 'skipped',
  unlogged: 'not logged',
  no_qualifying_set: 'no qualifying set',
  no_value: 'nothing to compare',
  different_work: 'different work',
  different_timing: 'timed differently',
} as const;

export const shortDay = (date: string) => formatDate(date, { month: 'short', day: 'numeric' });
export const day = (date: string) => formatDate(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
export const instant = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const recordLabel = ({ category, qualifier }: AthleteRecord): string =>
  ({
    'heaviest-load': qualifier ? `Heaviest, ${qualifier}` : 'Heaviest lift',
    'load-at-reps': `Heaviest for ${qualifier}`,
    'reps-at-load': `Most reps at ${qualifier}`,
    'estimated-max': 'Estimated max (calculated)',
  })[category];

export const textOf = (metric: Metric<unknown>): string | null => metric.display?.text ?? null;
