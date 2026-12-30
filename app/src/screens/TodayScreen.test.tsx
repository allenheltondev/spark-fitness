import { restDayClipId, restDayScene, sleepTapClipId } from '@spark/animations';
import { computeRecords, progressSummary } from '@spark/analytics';
import { addDays, fixtures } from '@spark/domain';
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ProgressOverview } from '../api';
import { base, calendar, entry, fakeApi, planned, renderApp, session, sessionView, TODAY, todayViews, workout } from '../test/fakeApp';

beforeEach(() => {
  localStorage.clear();
  window.scrollTo = vi.fn();
});

const heading = (name: string | RegExp) => screen.findByRole('heading', { name });
const toggle = (name: RegExp) => screen.getByRole('button', { name });

describe('planned day', () => {
  it('shows the whole workout in order, with duration and equipment', async () => {
    renderApp(fakeApi());
    expect(await heading(workout.name)).toBeInTheDocument();
    expect(screen.getByText('About 55 min')).toBeInTheDocument();
    const equipment = screen.getByRole('list', { name: 'Equipment needed' });
    expect(within(equipment).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Barbell',
      'Rack',
      'Bench',
      'Dumbbells',
    ]);
    const blocks = screen.getAllByRole('button', { expanded: false }).map((button) => button.textContent);
    expect(blocks).toEqual([
      expect.stringContaining('SquatSolo · 4 sets'),
      expect.stringContaining('Bench and rowSuperset · 3 rounds'),
      expect.stringContaining('TrunkCircuit · 2 rounds'),
    ]);
    expect(screen.getByText('8 / 5 / 5 / 3 reps · 95 lb to 195 lb')).toBeInTheDocument();
    expect(screen.getByText('3 × 10 reps · 50 lb per hand')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start workout' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('expands and collapses each block on its own', async () => {
    renderApp(fakeApi());
    await heading(workout.name);
    fireEvent.click(toggle(/Bench and row/));
    expect(toggle(/Bench and row/)).toHaveAttribute('aria-expanded', 'true');
    expect(toggle(/^Squat/)).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Rest 20 s between moves, 2 min after each round')).toBeInTheDocument();
    expect(screen.getByText('Can swap for Dumbbell bench press')).toBeInTheDocument();
    expect(screen.getAllByText('5 reps · 100 lb')).toHaveLength(3);
    expect(screen.getAllByText('RPE 8')).toHaveLength(3);
    fireEvent.click(toggle(/Bench and row/));
    expect(screen.queryByText('5 reps · 100 lb')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryAllByRole('button', { expanded: true })).toHaveLength(0);
  });

  it('shows substitutions already made', async () => {
    const swapped = planned({
      exceptions: [{ type: 'substituted', occurrenceId: 'day-4', movementId: 'bench', from: 'press.overhead.barbell', to: 'bench.flat.barbell' }],
    });
    renderApp(fakeApi({ getToday: vi.fn(() => Promise.resolve({ ...todayViews.workout, workout: swapped })) }));
    expect(await screen.findByText('Swapped from Overhead press')).toBeInTheDocument();
  });

  it('is not held back by a missed day', async () => {
    const missed = entry({ date: addDays(TODAY, -1), occurrenceId: 'day-3', status: 'missed' });
    renderApp(fakeApi({ getToday: vi.fn(() => Promise.resolve({ ...todayViews.workout, missed: [missed] })) }));
    expect(await screen.findByRole('button', { name: 'Start workout' })).toBeEnabled();
    const note = screen.getByRole('link', { name: /Missed: Strength builder, yesterday/ });
    expect(note).toHaveAttribute('href', '/calendar/workout/phase-1/day-3');
  });
});

describe('interrupted session', () => {
  it('comes first, even when it was started yesterday', async () => {
    const yesterday = { ...session, localDate: addDays(TODAY, -1) };
    renderApp(
      fakeApi({
        getToday: vi.fn(() =>
          Promise.resolve({ ...todayViews.resume, carriedOver: true, current: { ...sessionView, session: yesterday } }),
        ),
      }),
    );
    expect(await heading('Workout in progress')).toBeInTheDocument();
    expect(screen.getByText('Started yesterday · 0 of 14 sets logged')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Resume' })).toHaveAttribute('href', '/train/session-9');
    expect(screen.queryByRole('button', { name: 'Start workout' })).not.toBeInTheDocument();
  });

  it.each([
    ['Finish', 'Yes, finish', 'completeSession'],
    ['Leave it', 'Yes, leave it', 'abandonSession'],
  ] as const)('can %s after a confirmation', async (first, second, method) => {
    const getToday = vi.fn().mockResolvedValueOnce(todayViews.resume).mockResolvedValue(todayViews.recap);
    const api = fakeApi({ getToday });
    renderApp(api);
    fireEvent.click(await screen.findByRole('button', { name: first }));
    expect(api[method]).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: second }));
    expect(await heading('Done: Strength builder')).toBeInTheDocument();
    expect(api[method]).toHaveBeenCalledWith('session-9', expect.objectContaining({ expectedRevision: 2, payload: { at: expect.any(String) as string } }));
  });
});

describe('finished day', () => {
  it('recaps the session', async () => {
    renderApp(fakeApi({ getToday: vi.fn(() => Promise.resolve(todayViews.recap)) }));
    const card = await screen.findByRole('region', { name: 'Done: Strength builder' });
    for (const text of ['Sets done17', 'Exceptions2', 'Duration47min']) {
      expect(card).toHaveTextContent(text);
    }
    expect(card).toHaveTextContent('1 skipped');
    expect(screen.queryByRole('button', { name: 'Start workout' })).not.toBeInTheDocument();
  });
});

/** The answer of an athlete with one lift on record. */
function stats(): ProgressOverview {
  const input = { sessions: fixtures.buildLiftHistory({ sessions: 3, startDate: '2030-02-21', startLoad: 100, increment: 5 }), asOf: base.generatedAt, unit: 'lb' } as const;
  return {
    ...progressSummary(input, { timeZone: base.timeZone }),
    phase: null,
    phases: [],
    records: computeRecords(input).filter(({ previous }) => previous),
    projected: null,
    achieved: null,
    trends: [],
  };
}

describe('lift stats', () => {
  it.each(['rest', 'recap'] as const)('follow the %s view, with one Spark and no celebration', async (kind) => {
    renderApp(fakeApi({ getToday: vi.fn(() => Promise.resolve(todayViews[kind])), getProgress: vi.fn(() => Promise.resolve(stats())) }));
    const lifts = await screen.findByRole('region', { name: 'Key lifts' });
    expect(within(lifts).getByRole('link', { name: /Bench press.*Latest estimate/ })).toHaveAttribute('href', '/progress?lift=bench.flat.barbell');
    expect(screen.getByRole('region', { name: 'Recent records' })).toBeInTheDocument();
    expect(screen.getAllByTestId('spark')).toHaveLength(1);
  });

  it.each(['network', 'unauthenticated'] as const)('leave a line, not an error, when the answer is %s', async (kind) => {
    const getProgress = vi.fn(() => Promise.reject(new ApiError({ kind }, 'no')));
    renderApp(fakeApi({ getToday: vi.fn(() => Promise.resolve(todayViews.rest)), getProgress }));
    expect(await screen.findByText('Lifts and records need a connection. They are not available right now.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Next workout' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stay out of a planned day', async () => {
    const getProgress = vi.fn(() => Promise.resolve(stats()));
    renderApp(fakeApi({ getProgress }));
    await heading(workout.name);
    expect(getProgress).not.toHaveBeenCalled();
  });
});

describe('rest day', () => {
  const api = () =>
    fakeApi({
      getToday: vi.fn(() => Promise.resolve(todayViews.rest)),
      getCalendar: vi.fn((from: string, to: string) =>
        Promise.resolve(calendar(from, to, [entry({ date: '2030-03-11', occurrenceId: 'day-2', status: 'missed' })])),
      ),
    });

  it('shows a resting Spark, the next workout and the week', async () => {
    renderApp(api());
    expect(await heading('Rest day')).toBeInTheDocument();
    expect(screen.getByTestId('spark')).toHaveAttribute('data-energy', 'chill');
    const next = screen.getByRole('region', { name: 'Next workout' });
    expect(within(next).getByRole('link', { name: /Strength builder.*Tomorrow/ })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'This week' })).toHaveTextContent('Missed1');
  });

  it('gives a sleepy side-eye when a sleeping Spark is tapped', async () => {
    const sleeping = Array.from({ length: 3 }, (_, i) => addDays(TODAY, i)).find((date) =>
      sleepTapClipId(restDayClipId(restDayScene(date, 'synthetic-sub-aurora'))),
    )!;
    renderApp(fakeApi({ getToday: vi.fn(() => Promise.resolve({ ...todayViews.rest, date: sleeping })) }));
    const spark = await screen.findByRole('button', { name: /^Spark\./ });
    expect(spark).not.toHaveAccessibleName(/side-eye/);
    fireEvent.click(spark);
    expect(spark).toHaveAccessibleName(/side-eye/);
  });

  it('says so when there is no plan at all', async () => {
    renderApp(
      fakeApi({
        getToday: vi.fn(() => Promise.resolve({ ...base, kind: 'rest' as const })),
        getCalendar: vi.fn((from: string, to: string) => Promise.resolve(calendar(from, to, [], false))),
      }),
    );
    expect(await screen.findByRole('region', { name: 'No workout yet' })).toBeInTheDocument();
  });
});

it('shows a failed load and retries', async () => {
  const getToday = vi
    .fn()
    .mockRejectedValueOnce(new ApiError({ kind: 'network' }, 'no'))
    .mockResolvedValue(todayViews.workout);
  renderApp(fakeApi({ getToday }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach Spark');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await heading(workout.name)).toBeInTheDocument();
});
