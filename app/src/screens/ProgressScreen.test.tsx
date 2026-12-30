import {
  achievedTotal,
  computeRecords,
  estimatedStrengthSeries,
  exerciseAnalytics,
  progressSummary,
  projectedTotal,
  type AnalyticsInput,
} from '@spark/analytics';
import { correctResult, fixtures, phaseEndDate, type ExerciseId, type SessionRecord } from '@spark/domain';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExerciseProgressDetail, ExerciseProgressRequest, ProgressOverview, ProgressPhase } from '../api';
import { fakeApi, renderApp } from '../test/fakeApp';

const BENCH: ExerciseId = 'bench.flat.barbell';
const AS_OF = '2030-03-13T15:00:00.000Z';

const history = (options: fixtures.HistoryOptions = {}) =>
  fixtures.buildLiftHistory({ sessions: 4, startDate: '2030-02-13', startLoad: 100, increment: 5, ...options });

/** One set of 150 lb × 6, then corrected to 4 reps. */
function corrected(): SessionRecord {
  const [record] = history({ sessions: 1, startDate: '2030-03-06', startLoad: 150, sets: 1, reps: 6, idPrefix: 'fixed' });
  const [set] = record!.results;
  return { ...record!, results: [set!, correctResult(set!, { reps: 4 }, '2030-03-06T18:00:00.000Z')] };
}

const phase: ProgressPhase = {
  id: 'phase-1',
  name: 'Spark starter',
  startDate: '2030-03-04',
  endDate: '2030-03-17',
  current: true,
  week: 2,
  durationWeeks: 2,
};

/** The server's answers, built by the same analytics it calls. */
function server(records: SessionRecord[]) {
  const input: AnalyticsInput = { sessions: records, asOf: AS_OF, unit: 'lb' };
  const overview = (): ProgressOverview => {
    const span = { id: phase.id, startDate: phase.startDate, durationWeeks: 2 };
    const summary = progressSummary(input, { timeZone: 'America/Chicago' });
    return {
      ...summary,
      phase,
      phases: [phase],
      records: computeRecords(input).filter(({ previous }) => previous),
      projected: projectedTotal(input, { phase: span }),
      achieved: achievedTotal(input, { window: { from: phase.startDate, to: phaseEndDate(span) } }),
      trends: summary.exercises.map(({ exercise }) => ({
        exercise: exercise.id,
        points: estimatedStrengthSeries(input, { exercise: exercise.id }).value?.points ?? [],
      })),
    };
  };
  return fakeApi({
    getProgress: vi.fn(() => Promise.resolve(overview())),
    getExerciseProgress: vi.fn((exercise: ExerciseId, { phaseId, ...pins }: ExerciseProgressRequest) => {
      const window = phaseId ? { from: phase.startDate, to: phase.endDate } : null;
      const detail: ExerciseProgressDetail = {
        ...exerciseAnalytics({ ...input, ...(window && { window }) }, { exercise, ...pins }),
        phases: [phase],
        window,
      };
      return Promise.resolve(detail);
    }),
    getSession: vi.fn((id: string) => {
      const { session, results } = records.find(({ session: s }) => s.id === id)!;
      const heads = new Map(results.map((result) => [result.targetId, result]));
      return Promise.resolve({
        session,
        results: [...heads.values()],
        setRevisions: {},
        execution: null,
        revisions: results,
      });
    }),
  });
}

const open = (records: SessionRecord[], query = `lift=${BENCH}`) => {
  const api = server(records);
  const view = renderApp(api, `/progress${query && `?${query}`}`);
  return { api, ...view, user: userEvent.setup() };
};

const chart = (name: string) => screen.findByRole('group', { name: `${name} chart` });
const marks = (container: HTMLElement) => within(container).getAllByRole('button');

beforeEach(() => window.localStorage.clear());

describe('overview', () => {
  it('says what to log before anything is', async () => {
    open([], '');
    expect(await screen.findByRole('region', { name: 'No logged sets yet' })).toBeInTheDocument();
  });

  it('shows measured and estimated totals apart and withholds incomplete ones with the reason', async () => {
    open(history({ startDate: '2030-02-21' }), '');
    const projected = await screen.findByRole('region', { name: 'Projected total' });
    expect(within(projected).getByText('Estimated')).toBeInTheDocument();
    expect(within(projected).getByText('Withheld')).toBeInTheDocument();
    expect(projected).toHaveTextContent('squat and deadlift have no qualifying set');
    expect(projected).toHaveTextContent(/Bench\d+(\.\d+)? lb · \w+ \d+/);
    const lifted = screen.getByRole('region', { name: 'Lifted total' });
    expect(within(lifted).getByText('Measured')).toBeInTheDocument();
    expect(lifted).toHaveTextContent('Withheld');
    const lifts = screen.getByRole('region', { name: 'Key lifts' });
    expect(within(lifts).getByRole('link', { name: /Bench press.*Latest estimate.*Best lifted/ })).toHaveAttribute(
      'href',
      `/progress?lift=${BENCH}`,
    );
  });

  it('celebrates a new record once', async () => {
    const records = history({ startDate: '2030-02-21' });
    const first = open(records, '');
    expect(await screen.findByTestId('record-celebration')).toBeInTheDocument();
    first.unmount();
    open(records, '');
    await screen.findByRole('region', { name: 'Recent records' });
    expect(screen.queryByTestId('record-celebration')).toBeNull();
  });
});

describe('lift detail', () => {
  it('explains an empty series', async () => {
    open(history(), `lift=${BENCH}&view=singles`);
    const empty = await screen.findByRole('group', { name: 'Best singles: no data' });
    expect(empty).toHaveTextContent('Nothing to chart yet');
    expect(empty).toHaveTextContent('exactly 1 rep');
    expect(screen.queryByRole('group', { name: 'Best singles chart' })).toBeNull();
  });

  it('shows one session as one point, without a trend', async () => {
    const { container } = open(history({ sessions: 1 }));
    expect(marks(await chart('Estimated strength'))).toHaveLength(1);
    expect(container.querySelector('.spark-chart__plot path.spark-chart__line')).toBeNull();
    expect(screen.getByText(/A trend line starts with the second/)).toBeInTheDocument();
  });

  it('follows a correction from 6 to 4 reps and marks it in the source sets', async () => {
    const before = corrected();
    const uncorrected = open([{ ...before, results: before.results.slice(0, 1) }]);
    expect(marks(await chart('Estimated strength'))[0]).toHaveAccessibleName(/180 lb, estimated/);
    uncorrected.unmount();

    const { user } = open([before]);
    const [point] = marks(await chart('Estimated strength'));
    expect(point).toHaveAccessibleName(/Mar 6, 2030: 170 lb, estimated/);
    await user.click(point!);
    const sheet = await screen.findByRole('dialog', { name: /Sets from Wed, Mar 6, 2030/ });
    const set = await within(sheet).findByRole('listitem', { name: 'Set 1' });
    expect(set).toHaveTextContent('Corrected');
    expect(set).toHaveTextContent('Used in this figure');
    expect(set).toHaveTextContent('Target6 reps · 150 lb');
    expect(set).toHaveTextContent('Actual4 reps · 150 lb');
    expect(set).toHaveTextContent('Before correction6 reps · 150 lb');
    expect(set).toHaveTextContent('EffortHard');
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('switches between pinned reps and pinned weight, using the offered pins', async () => {
    const { api, user } = open(history());
    await chart('Estimated strength');
    await user.click(screen.getByRole('button', { name: 'Pin reps' }));
    expect(await chart('Pinned reps')).toHaveTextContent('115 lb');
    expect(screen.getByRole('combobox', { name: 'Pin a rep count' })).toHaveValue('5');

    await user.click(screen.getByRole('button', { name: 'Pin weight' }));
    const weight = await screen.findByRole('combobox', { name: 'Pin a weight' });
    expect(within(weight).getAllByRole('option').map((o) => o.textContent)).toEqual(['100 lb', '105 lb', '110 lb', '115 lb']);
    await user.selectOptions(weight, '105 lb');
    await waitFor(() => expect(screen.getByText('Latest reps at the pinned weight · Feb 20')).toBeInTheDocument());
    expect(marks(await chart('Pinned weight'))).toHaveLength(1);
    expect(api.getExerciseProgress).toHaveBeenLastCalledWith(BENCH, expect.objectContaining({ pinLoad: { value: 105, unit: 'lb', basis: 'total' } }));
  });

  it('filters by phase', async () => {
    const { api, user } = open(history());
    expect(marks(await chart('Estimated strength'))).toHaveLength(4);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Dates' }), 'phase-1');
    await waitFor(async () => expect(marks(await chart('Estimated strength'))).toHaveLength(1));
    expect(api.getExerciseProgress).toHaveBeenLastCalledWith(BENCH, expect.objectContaining({ phaseId: 'phase-1' }));
    expect(screen.getByRole('region', { name: 'Best lifts in these dates' })).toBeInTheDocument();
  });

  it('never mixes actual singles into the estimate', async () => {
    const single = history({ sessions: 1, startDate: '2030-03-06', startLoad: 160, reps: 1, sets: 1, idPrefix: 'single' });
    const { user } = open([...history(), ...single]);
    const estimated = await chart('Estimated strength');
    for (const mark of marks(estimated)) expect(mark).not.toHaveAccessibleName(/160 lb/);
    await user.click(screen.getByRole('button', { name: 'Singles' }));
    const singles = await chart('Best singles');
    expect(marks(singles)).toHaveLength(1);
    expect(marks(singles)[0]).toHaveAccessibleName(/160 lb, lifted/);
    expect(screen.getByText('Lifted (measured)')).toBeInTheDocument();
  });

  it('shows how a figure was calculated', async () => {
    const { user } = open(history({ effort: 'solid' }).concat(history({ sessions: 1, startDate: '2030-03-12', idPrefix: 'hard' })));
    await chart('Estimated strength');
    await user.click(screen.getByRole('button', { name: 'How is this calculated?' }));
    const detail = screen.getByRole('button', { name: 'How is this calculated?' }).closest('.spark-disclosure')!;
    expect(detail).toHaveTextContent('load × (1 + reps ÷ 30)');
    expect(detail).toHaveTextContent('epley-v1');
    expect(detail).toHaveTextContent('Qualifying sets3');
    expect(detail).toHaveTextContent('Effort was rated below Hard: 12 sets');
    expect(detail).toHaveTextContent('An estimate from submaximal sets, not a lifted maximum.');
    expect(detail).toHaveTextContent('As of');
  });
});
