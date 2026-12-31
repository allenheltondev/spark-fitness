import { exerciseAnalytics, progressSummary, trendReport, type AnalyticsInput } from '@spark/analytics';
import { fixtures, type ExerciseId, type Mood, type SessionRecord } from '@spark/domain';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TrendsRequest } from '../api';
import { fakeApi, renderApp } from '../test/fakeApp';

const BENCH: ExerciseId = 'bench.flat.barbell';
const AS_OF = '2030-03-13T23:00:00.000Z';
const phase = { id: 'phase-1', name: 'Spark starter', startDate: '2030-03-04', endDate: '2030-03-17', current: true, week: 2, durationWeeks: 2 };

/** Weekly bench up to today, 5 lb more each time. */
const weeks = (count: number) =>
  fixtures.buildLiftHistory({
    sessions: count,
    startDate: new Date(Date.parse('2030-03-13T12:00:00Z') - (count - 1) * 7 * 86_400_000).toISOString().slice(0, 10),
    startLoad: 100,
    reps: 6,
  });
const withMood = (records: SessionRecord[], mood: Mood) => records.map((record) => ({ ...record, session: { ...record.session, mood } }));

/** The server's answers, from the analytics it calls. */
function open(records: SessionRecord[], query: string, overrides: object = {}) {
  const input: AnalyticsInput = { sessions: records, asOf: AS_OF, unit: 'lb' };
  const api = fakeApi({
    getProgress: vi.fn(() =>
      Promise.resolve({ ...progressSummary(input, { timeZone: 'America/Chicago' }), phase, phases: [phase], records: [], projected: null, achieved: null, trends: [] }),
    ),
    getExerciseProgress: vi.fn((exercise: ExerciseId) => Promise.resolve({ ...exerciseAnalytics(input, { exercise }), phases: [phase], window: null })),
    getTrends: vi.fn(({ exercise, phaseId }: TrendsRequest) =>
      Promise.resolve(trendReport({ ...input, ...(phaseId && { window: { from: phase.startDate, to: phase.endDate } }) }, { exercise, mood: true })),
    ),
    ...overrides,
  });
  return { api, user: userEvent.setup(), ...renderApp(api, `/progress${query}`) };
}
const card = (name: string) => screen.findByRole('region', { name });

beforeEach(() => window.localStorage.clear());

it('shows a clear trend with its evidence, a tested forecast and the rules', async () => {
  const { user } = open(weeks(12), `?lift=${BENCH}&view=trends`);
  const strength = await card('Strength trend');
  expect(within(strength).getByText('Estimated')).toBeInTheDocument();
  expect(strength).toHaveTextContent('Estimated max up about 6 lb a week over 12 sessions');
  expect(strength).toHaveTextContent('The later session was higher in 66 of 66 pairs');
  expect(strength).toHaveTextContent('About 192 lb estimated max around Mar 20. Not a lift to attempt.');
  expect(strength).toHaveTextContent('In 6 past sessions this method missed by 0 lb on average');
  expect(strength).not.toHaveTextContent(/probability|% chance/);
  await user.click(screen.getByRole('button', { name: 'How the strength trend works' }));
  expect(strength).toHaveTextContent('trend-v2');
  expect(strength).toHaveTextContent('Sessions used12');
});

it('names what is missing instead of a trend, and filters by phase', async () => {
  const { api, user } = open(weeks(3), `?lift=${BENCH}&view=trends`);
  const strength = await card('Strength trend');
  expect(strength).toHaveTextContent('Too little to call a trend');
  expect(strength).toHaveTextContent('3 sessions in this period have an estimated max. A trend needs at least 6 of them.');
  expect(strength).toHaveTextContent('No forecast.');
  expect(screen.queryByRole('region', { name: 'Best lifts' })).toBeNull();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Dates' }), 'phase-1');
  expect(await screen.findByText(/^2 sessions in this period have an estimated max/)).toBeInTheDocument();
  expect(api.getTrends).toHaveBeenLastCalledWith({ exercise: BENCH, phaseId: 'phase-1' });
});

it('charts density and pace, marks flagged sessions and opens their sets', async () => {
  const records = weeks(7);
  const last = records.at(-1)!;
  records[6] = { ...last, results: last.results.map((result, i) => (i === 0 ? { ...result, flags: ['discomfort'] } : result)) };
  const { api, user } = open(records, `?lift=${BENCH}&view=trends`);
  const density = within(await card('Training density')).getByRole('group', { name: 'Training density chart' });
  const marks = within(density).getAllByRole('button');
  expect(marks).toHaveLength(7);
  expect(marks[6]).toHaveAccessibleName(/lb·reps\/min, from logged sets, flagged\. Show sets/);
  expect(await card('Training density')).toHaveTextContent(/a week over 6 sessions/);
  expect(await card('Pace decay')).toHaveTextContent('No clear change over 6 sessions');
  expect(await card('Pace decay')).toHaveTextContent('Every session was the same.');
  await user.click(marks[0]!);
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(api.getSession).toHaveBeenCalledWith('history-1', { revisions: true });
});

it('offers no strength trend for a movement without estimates', async () => {
  const records = fixtures.buildLiftHistory({ exercise: 'row.bent-over.barbell', sessions: 2, startDate: '2030-03-01' });
  open(records, '?lift=row.bent-over.barbell&view=trends');
  expect(await card('Training density')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Strength trend' })).toBeNull();
});

it('summarizes lifts and mood on the overview with denominators', async () => {
  open([...withMood(weeks(6), { change: 'better' }), ...fixtures.buildLiftHistory({ sessions: 1, startDate: '2030-03-02', idPrefix: 'other' })], '');
  const trends = await card('Strength trends');
  expect(within(trends).getByRole('link', { name: /Bench press/ })).toHaveAttribute('href', `/progress?lift=${BENCH}&view=trends`);
  const mood = await card('How training felt');
  expect(mood).toHaveTextContent('Better6Same0Worse0');
  expect(mood).toHaveTextContent('6 of 7 sessions have an answer.');
  expect(mood).toHaveTextContent('not proof of what caused it');
});

it('stays quiet on the overview when trends do not load, and explains on the lift', async () => {
  const getTrends = vi.fn(() => Promise.reject(new TypeError('offline')));
  const first = open(weeks(6), '', { getTrends });
  await card('Key lifts');
  expect(screen.queryByRole('region', { name: 'How training felt' })).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  first.unmount();
  open(weeks(6), `?lift=${BENCH}&view=trends`, { getTrends });
  expect(await card('Trends did not load')).toBeInTheDocument();
});
