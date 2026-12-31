import { addDays, type LocalDate } from '@spark/domain';

/** A local date has no zone, so format its noon in UTC to keep the calendar day. */
export function formatDate(date: LocalDate, options: Intl.DateTimeFormatOptions): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
}

export const longDate = (date: LocalDate) => formatDate(date, { weekday: 'long', month: 'long', day: 'numeric' });
export const shortDate = (date: LocalDate) => formatDate(date, { weekday: 'short', month: 'short', day: 'numeric' });

/** `today`, `tomorrow`, `yesterday` or a short date. */
export function relativeDay(date: LocalDate, today: LocalDate): string {
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  if (date === addDays(today, -1)) return 'yesterday';
  return shortDate(date);
}

/** 0 is Monday. */
export const weekday = (date: LocalDate) => (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
export const startOfWeek = (date: LocalDate) => addDays(date, -weekday(date));
export const startOfMonth = (date: LocalDate): LocalDate => `${date.slice(0, 7)}-01`;

export function addMonths(date: LocalDate, months: number): LocalDate {
  const next = new Date(`${startOfMonth(date)}T12:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + months);
  return next.toISOString().slice(0, 10);
}

export function deviceToday(now = new Date()): LocalDate {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}
