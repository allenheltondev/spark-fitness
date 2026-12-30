const DAY = 86_400_000;

/** A local date as a day number, so that spacing on the axis follows the calendar. */
export const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY;

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });

export const axisDate = (date: string) => format(date, { month: 'short', day: 'numeric' });
export const fullDate = (date: string) => format(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

export interface Scale {
  min: number;
  max: number;
  ticks: number[];
}

/** Round tick values that bracket the data. The axis need not start at zero: a line shows change, not size. */
export function valueScale(values: readonly number[], integer = false): Scale {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || Math.max(Math.abs(high) * 0.1, 2);
  const raw = span / 3;
  const power = 10 ** Math.floor(Math.log10(raw));
  let step = power * ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10);
  if (integer) step = Math.max(1, Math.ceil(step));
  let min = Math.floor(low / step) * step;
  let max = Math.ceil(high / step) * step;
  if (min === low && low === high) min -= step;
  if (max === high && low === high) max += step;
  if (min === max) max += step;
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => Number((min + i * step).toFixed(6)));
  return { min, max, ticks };
}
