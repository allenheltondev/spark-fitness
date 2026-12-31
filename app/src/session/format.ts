import { formatBoxHeight, formatLoad, formatWeight, roundForDisplay, type SetResult, type SetTarget } from '@spark/domain';
import { formatMeasure, formatSeconds } from '../workout/format';

/** `1:42`. Rounds up, so that zero appears only at the end. */
export function formatClock(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

type Work = Pick<SetTarget, 'load' | 'reps' | 'durationSeconds' | 'distance' | 'boxHeight'>;

function measureText({ reps, durationSeconds, distance }: Work): string {
  if (reps !== undefined) return `${reps} ${reps === 1 ? 'rep' : 'reps'}`;
  if (durationSeconds !== undefined) return formatSeconds(durationSeconds);
  return distance ? `${roundForDisplay(distance.value)} ${distance.unit}` : '';
}

/** `5 reps · 100 lb`, matching the plan. */
export const describeWork = (work: Work) => measureText(work) + (work.boxHeight ? ` · ${formatBoxHeight(work.boxHeight)}` : '') + (work.load ? ` · ${formatLoad(work.load)}` : '');

export const describeResult = (result: SetResult) => (result.status === 'skipped' ? 'Skipped' : describeWork(result));

const notes = (...parts: (string | false | undefined)[]) => {
  const said = parts.filter(Boolean);
  return said.length > 0 ? { note: said.join(' · ') } : {};
};

/** The figures to read from a distance, and the words that qualify them. */
export function bigFigures(target: SetTarget): { figures: string[]; note?: string } {
  const { load, reps, boxHeight } = target;
  const box = boxHeight && formatBoxHeight(boxHeight);
  if (reps !== undefined && load && load.basis !== 'bodyweight') {
    return { figures: [formatWeight(load), `× ${reps}`], ...notes(load.basis === 'per-hand' && 'Per hand', box) };
  }
  return { figures: [formatMeasure(target)], ...notes(load && formatLoad(load), box) };
}
