import { fixtures, TodayViewSchema } from '@spark/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import { keys } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';
import { getCalendar, getToday } from './calendar';
import { rescheduleWorkout, skipWorkout } from './plan';
import { abandonSession, completeSession, logSetResult } from './sessions';
import { at, createWorld, draftOf, MONDAY, op, publish, start } from './testing';

let a: TenantStore;
let b: TenantStore;
beforeEach(async () => {
  ({ a, b } = await createWorld());
});
const today = async (now: string, store = a) => TodayViewSchema.parse(await getToday(store, new Date(now)));

describe('Today', () => {
  beforeEach(() => publish(a));

  it('shows the scheduled workout in full, whatever was missed', async () => {
    const view = await today(MONDAY);
    expect(view).toMatchObject({
      kind: 'workout',
      date: '2026-01-12',
      workout: { occurrenceId: 'day-4', workout: draftOf().workouts[1] },
      next: { occurrenceId: 'day-5', date: '2026-01-14' },
    });
    expect(view.missed.map(({ occurrenceId }) => occurrenceId)).toEqual(['day-1', 'day-2', 'day-3']);
  });

  it('uses the athlete’s local day, not the server’s', async () => {
    // 04:00 UTC on the 13th is still Monday evening in Chicago.
    expect(await today('2026-01-13T04:00:00.000Z')).toMatchObject({ kind: 'workout', date: '2026-01-12' });
    expect(await today('2026-01-13T06:00:00.000Z')).toMatchObject({ kind: 'rest', date: '2026-01-13' });
  });

  it('resumes an unfinished session first, even across midnight, on its original date', async () => {
    await start(a, '2026-01-13T05:30:00.000Z');
    await logSetResult(a, 'session-1', 'squat-1', op(0, {}), at('2026-01-13T05:40:00.000Z'));
    expect(await today('2026-01-13T05:59:00.000Z')).toMatchObject({ kind: 'resume', carriedOver: false });
    // A workout is planned on the 14th, yet the open session still comes first.
    expect(await today('2026-01-14T15:00:00.000Z')).toMatchObject({
      kind: 'resume',
      date: '2026-01-14',
      carriedOver: true,
      options: ['finish', 'leave'],
      current: { session: { id: 'session-1', localDate: '2026-01-12' }, results: [{ targetId: 'squat-1' }] },
      entries: [{ occurrenceId: 'day-5', status: 'planned' }],
    });

    const ended = await completeSession(a, 'session-1', op(1, {}), at('2026-01-13T06:20:00.000Z'));
    expect(ended.localDate).toBe('2026-01-12');
    const { days } = await getCalendar(a, { from: '2026-01-12', to: '2026-01-13' }, new Date('2026-01-13T07:00:00.000Z'));
    expect(days.map(({ status, sessions }) => [status, sessions.length])).toEqual([['finished', 1], ['rest', 0]]);
    expect(await today('2026-01-13T07:00:00.000Z')).toMatchObject({ kind: 'rest' });
  });

  it('moves on once an old session is left', async () => {
    await start(a);
    await abandonSession(a, 'session-1', op(1, {}), at('2026-01-14T15:00:00.000Z'));
    expect(await today('2026-01-14T15:01:00.000Z')).toMatchObject({ kind: 'workout', workout: { occurrenceId: 'day-5' } });
  });

  it('resumes the latest of several unfinished sessions', async () => {
    await start(a, '2026-01-07T15:00:00.000Z', 'day-2', 'older');
    await start(a);
    expect(await today(MONDAY)).toMatchObject({ kind: 'resume', current: { session: { id: 'session-1' } }, otherUnfinished: [{ id: 'older' }] });
  });

  it('recaps what was finished today, then rests', async () => {
    await start(a);
    await logSetResult(a, 'session-1', 'bench-1', op(0, { actual: { reps: 4 } }), at(MONDAY));
    await completeSession(a, 'session-1', op(1, {}), at(MONDAY));
    expect(await today(MONDAY)).toMatchObject({
      kind: 'recap',
      recaps: [{ session: { id: 'session-1' }, performedSets: 1, skippedSets: 0, unloggedSets: 13, exceptions: 1 }],
      next: { occurrenceId: 'day-5' },
    });
    // Making up a missed workout on a free day is recapped too, and the calendar shows both dates.
    await start(a, '2026-01-13T15:00:00.000Z', 'day-3', 'late');
    await completeSession(a, 'late', op(1, {}), at('2026-01-13T16:00:00.000Z'));
    expect(await today('2026-01-13T17:00:00.000Z')).toMatchObject({ kind: 'recap', recaps: [{ session: { id: 'late' } }] });
    const { days } = await getCalendar(a, { from: '2026-01-09', to: '2026-01-13' }, new Date('2026-01-13T17:00:00.000Z'));
    expect(days[0]).toMatchObject({ status: 'finished', entries: [{ session: { localDate: '2026-01-13' } }], sessions: [] });
    expect(days[4]).toMatchObject({ status: 'finished', entries: [], sessions: [{ id: 'late' }] });
  });

  it('passes over skipped and moved workouts', async () => {
    await skipWorkout(a, { phaseId: 'phase-1', occurrenceId: 'day-4' }, op(1, {}), at(MONDAY));
    await rescheduleWorkout(a, { phaseId: 'phase-1', occurrenceId: 'day-5' }, op(2, { toDate: '2026-01-15' }), at(MONDAY));
    expect(await today(MONDAY)).toMatchObject({ kind: 'rest', entries: [{ status: 'skipped' }], next: { date: '2026-01-15' } });
    expect(await today('2026-01-11T15:00:00.000Z')).toMatchObject({ kind: 'rest', recoveryDay: true });
    expect(await today('2026-03-01T15:00:00.000Z')).toMatchObject({ kind: 'rest', next: null });
  });

  it('shows an athlete only their own day', async () => {
    await start(a);
    expect(await today(MONDAY, b)).toMatchObject({ kind: 'rest', entries: [], next: null, missed: [] });
    await publish(b, draftOf(fixtures.ATHLETE_BOREALIS));
    expect(await today(MONDAY, b)).toMatchObject({ kind: 'workout', workout: { phaseName: fixtures.ATHLETE_BOREALIS.phase.name } });
  });

  it('needs a profile to know the day', async () => {
    const { b: empty } = await createWorld();
    await empty.withIdempotency('drop', {}, (tx) => tx.delete(keys.profile(), 1) ?? null);
    await expect(getToday(empty, new Date(MONDAY))).rejects.toHaveProperty('code', 'not_found');
  });
});

describe('calendar', () => {
  it('gives every day one status', async () => {
    await publish(a);
    await start(a);
    const { days, today } = await getCalendar(a, { from: '2026-01-04', to: '2026-01-19' }, new Date(MONDAY));
    expect(today).toBe('2026-01-12');
    expect(days.map(({ status }) => status)).toEqual([
      'empty', 'missed', 'rest', 'missed', 'rest', 'missed', 'rest', 'rest',
      'in-progress', 'rest', 'planned', 'rest', 'planned', 'rest', 'rest', 'empty',
    ]);
    expect(days[7]!.recoveryDay).toBe(true);
    for (const [from, to] of [['2026-01-05', '2026-01-04'], ['2026-01-01', '2026-04-11']] as const) {
      await expect(getCalendar(a, { from, to }, new Date(MONDAY))).rejects.toHaveProperty('code', 'validation_failed');
    }
  });

  // Chicago springs forward at 02:00 on 8 March 2026 and falls back at 02:00 on 1 November.
  it.each([
    ['spring', '2026-03-08', '2026-03-08T05:59:00.000Z', '2026-03-08T06:00:00.000Z', '2026-03-09T04:59:00.000Z', '2026-03-09T05:00:00.000Z', 23],
    ['autumn', '2026-11-01', '2026-11-01T04:59:00.000Z', '2026-11-01T05:00:00.000Z', '2026-11-02T05:59:00.000Z', '2026-11-02T06:00:00.000Z', 25],
  ])('keeps local days whole through the %s clock change', async (_season, date, before, first, last, after, hours) => {
    const days = Math.round((Date.parse(date) - Date.parse(fixtures.PHASE_START)) / 86_400_000) - 7;
    const { revision: _, ...draft } = fixtures.shiftPhase({ ...draftOf(), revision: 1 }, days);
    await publish(a, draft, 0, at('2026-01-04T18:00:00.000Z', 'coach'));
    expect((Date.parse(after) - Date.parse(first)) / 3_600_000).toBe(hours);
    for (const [now, local] of [[before, -1], [first, 0], [last, 0], [after, 1]] as const) {
      const expected = new Date(Date.parse(date) + local * 86_400_000).toISOString().slice(0, 10);
      expect((await today(now)).date, now).toBe(expected);
      expect((await today(now)).kind, now).toBe(local === 0 ? 'workout' : 'rest');
    }

    // Started before the change and finished after it.
    const started = new Date(Date.parse(first) + 90 * 60_000).toISOString();
    const ended = new Date(Date.parse(started) + 60 * 60_000).toISOString();
    await start(a, started);
    const session = await completeSession(a, 'session-1', op(1, {}), at(ended));
    expect(session).toMatchObject({ localDate: date, startedAt: started, endedAt: ended });
    const range = { from: draft.startDate, to: draft.recoveryDays[1]! };
    const calendar = await getCalendar(a, range, new Date(last));
    expect(calendar.days).toHaveLength(14);
    expect(new Set(calendar.days.map((day) => day.date)).size).toBe(14);
    expect(calendar.days[7]).toMatchObject({ date, status: 'finished', sessions: [{ id: 'session-1' }] });
    await rescheduleWorkout(a, { phaseId: 'phase-1', occurrenceId: 'day-6' }, op(1, { toDate: calendar.days[8]!.date }), at(last));
    expect(await today(after)).toMatchObject({ kind: 'workout', workout: { occurrenceId: 'day-6' } });
  });
});
