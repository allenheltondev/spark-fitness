import {
  addDays,
  CalendarDayStatusSchema,
  localDateInZone,
  phaseWeekNumber,
  SCHEMA_VERSION,
  SessionSchema,
  summarizeSession,
} from '@spark/domain';
import type { Calendar, CalendarDayStatus, CalendarEntry, LocalDate, Session, SessionStatus, TodayView } from '@spark/domain';
import { invalid } from '../errors';
import { keys, ranges } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';
import { requireProfile } from './operations';
import { lastCalendarDate, MAX_CALENDAR_DAYS } from './plan';
import {
  DayRecordSchema,
  effectiveDate,
  PhaseHeaderSchema,
  toCalendarEntry,
  toPlannedWorkout,
  type DayRecord,
  type PhaseHeader,
} from './planState';
import { ActiveSessionSchema } from './sessions';
import { getSession, recapSession, requireSession, type ReadOptions } from './sessionReads';

const LAST_DATE: LocalDate = '9999-12-31';
const MISSED_DAYS = 7;

interface PlacedDay {
  header: PhaseHeader;
  day: DayRecord;
}

const headersOf = async (store: TenantStore) =>
  new Map((await store.readAll(ranges.phases(), PhaseHeaderSchema)).map(({ data }) => [data.id, data]));

/** By date, then in the order the coach listed them. */
function place(days: readonly DayRecord[], headers: ReadonlyMap<string, PhaseHeader>): PlacedDay[] {
  const indexOf = ({ header, day }: PlacedDay) => header.schedule.findIndex(({ id }) => id === day.occurrence.id);
  return days
    .flatMap((day) => {
      const header = headers.get(day.phaseId);
      return header ? [{ header, day }] : [];
    })
    .sort((a, b) => (a.day.date < b.day.date ? -1 : a.day.date > b.day.date ? 1 : indexOf(a) - indexOf(b)));
}

const daysIn = async (store: TenantStore, from: LocalDate, to: LocalDate) =>
  (await store.readAll(ranges.daysBetween(from, to), DayRecordSchema)).map(({ data }) => data);

/** Sessions by the local date they started on. Eventually consistent. */
async function sessionsBetween(store: TenantStore, from: LocalDate, to: LocalDate): Promise<Session[]> {
  // A local date can lie a day either side of the same UTC date.
  const range = { from: `${addDays(from, -1)}T00:00:00.000Z`, to: `${addDays(to, 1)}T23:59:59.999Z` };
  const sessions: Session[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.queryTimeline(SessionSchema, { ...range, limit: 100, ...(cursor && { cursor }) });
    sessions.push(...page.items.map(({ data }) => data).filter(({ localDate }) => localDate >= from && localDate <= to));
    cursor = page.nextCursor;
  } while (cursor);
  return sessions;
}

const DAY_STATUS_OF_SESSION: Record<SessionStatus, CalendarDayStatus> = {
  active: 'in-progress',
  completed: 'finished',
  abandoned: 'abandoned',
};

/** Local dates `from` through `to`, both included, with moves applied. */
export async function getCalendar(store: TenantStore, range: { from: LocalDate; to: LocalDate }, now: Date): Promise<Calendar> {
  const { from, to } = range;
  if (to < from || to > lastCalendarDate(from)) {
    throw invalid('to', 'date_range', 'The date range is out of bounds', `Ask for 1 to ${MAX_CALENDAR_DAYS} days`);
  }
  const { timeZone } = await requireProfile(store);
  const today = localDateInZone(now, timeZone);
  const [headers, records, sessions] = await Promise.all([
    headersOf(store),
    daysIn(store, from, to),
    sessionsBetween(store, from, to),
  ]);

  // Workouts that moved away leave a mark on their original date.
  const departed = await Promise.all(
    [...headers.values()].flatMap((header) =>
      header.schedule.flatMap((occurrence) => {
        const exceptions = header.exceptions.filter(({ occurrenceId }) => occurrenceId === occurrence.id);
        const date = effectiveDate(occurrence.date, exceptions);
        if (date === occurrence.date || occurrence.date < from || occurrence.date > to) return [];
        const read = async (): Promise<CalendarEntry[]> => {
          const day = await store.getItem(keys.day(date, header.id, occurrence.id), DayRecordSchema);
          return day ? [{ ...toCalendarEntry(header, day.data, today), status: 'moved' }] : [];
        };
        return [read()];
      }),
    ),
  );

  const placed = place(records, headers);
  const days: Calendar['days'] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const entries: CalendarEntry[] = [
      ...placed.filter(({ day }) => day.date === date).map(({ header, day }) => toCalendarEntry(header, day, today)),
      ...departed.flat().filter(({ originalDate }) => originalDate === date),
    ];
    const started = sessions.filter(({ localDate }) => localDate === date);
    const covering = [...headers.values()].filter((header) => phaseWeekNumber(header, date) !== undefined);
    const statuses = new Set<CalendarDayStatus>([
      ...entries.map(({ status }) => status),
      ...started.map(({ status }) => DAY_STATUS_OF_SESSION[status]),
      covering.length > 0 ? 'rest' : 'empty',
    ]);
    days.push({
      date,
      status: CalendarDayStatusSchema.options.find((status) => statuses.has(status)) ?? 'empty',
      recoveryDay: covering.some(({ recoveryDays }) => recoveryDays.includes(date)),
      entries,
      sessions: started.map(summarizeSession),
    });
  }
  return { timeZone, today, days };
}

/** The first planned workout after `today`. */
async function nextPlanned(store: TenantStore, headers: ReadonlyMap<string, PhaseHeader>, today: LocalDate) {
  let cursor: string | undefined;
  let next: CalendarEntry | undefined;
  do {
    const page = await store.queryByPrefix(ranges.daysBetween(addDays(today, 1), LAST_DATE), DayRecordSchema, {
      limit: 10,
      ...(cursor && { cursor }),
    });
    next = place(page.items.map(({ data }) => data), headers)
      .map(({ header, day }) => toCalendarEntry(header, day, today))
      .find(({ status }) => status === 'planned');
    cursor = page.nextCursor;
  } while (!next && cursor);
  return next ?? null;
}

/**
 * What to show now, for the athlete's local day: an unfinished session, else today's next planned
 * workout, else a recap of what was finished today, else rest. Missed days are only listed.
 */
export async function getToday(store: TenantStore, now: Date, options: ReadOptions = {}): Promise<TodayView> {
  const { timeZone } = await requireProfile(store);
  const today = localDateInZone(now, timeZone);
  const [headers, records, active] = await Promise.all([
    headersOf(store),
    daysIn(store, addDays(today, -MISSED_DAYS), today),
    store.readAll(ranges.active(), ActiveSessionSchema),
  ]);
  const recent = place(records, headers);
  const entries = recent.map(({ header, day }) => toCalendarEntry(header, day, today));
  const base = {
    schemaVersion: SCHEMA_VERSION,
    timeZone,
    date: today,
    generatedAt: now.toISOString(),
    recoveryDay: [...headers.values()].some(({ recoveryDays }) => recoveryDays.includes(today)),
    entries: entries.filter(({ date }) => date === today),
    next: await nextPlanned(store, headers, today),
    missed: entries.filter(({ status }) => status === 'missed'),
  } as const;

  const unfinished = (await Promise.all(active.map(({ data }) => requireSession(store, data.sessionId))))
    .filter(({ status }) => status === 'active')
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  const [latest, ...others] = unfinished;
  if (latest) {
    return {
      ...base,
      kind: 'resume',
      current: await getSession(store, latest.id, options),
      carriedOver: latest.localDate < today,
      options: ['finish', 'leave'],
      otherUnfinished: others.map(summarizeSession),
    };
  }

  const planned = recent
    .filter(({ day }) => day.date === today)
    .map(({ header, day }) => toPlannedWorkout(header, day, today))
    .find(({ status }) => status === 'planned');
  if (planned) return { ...base, kind: 'workout', workout: planned };

  // Day records are strongly consistent but only know today's plan. The timeline adds the rest.
  const linked = recent.flatMap(({ day: { session } }) =>
    session?.status === 'completed' && session.localDate === today ? [session.id] : [],
  );
  const finished = (await sessionsBetween(store, today, today)).filter(({ status }) => status === 'completed');
  const ids = [...new Set([...finished.map(({ id }) => id), ...linked])];
  if (ids.length > 0) {
    const recaps = await Promise.all(ids.map(async (id) => recapSession(store, await requireSession(store, id))));
    return { ...base, kind: 'recap', recaps };
  }
  return { ...base, kind: 'rest' };
}
