import { addDays } from '@spark/domain';
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { calendar, entry, fakeApi, planned, renderApp, TODAY } from '../test/fakeApp';

beforeEach(() => {
  localStorage.clear();
  window.scrollTo = vi.fn();
});

const entries = [entry(), entry({ date: addDays(TODAY, 2), occurrenceId: 'day-5', status: 'planned' })];
const getCalendar = () => vi.fn((from: string, to: string) => Promise.resolve(calendar(from, to, entries)));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const pick = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
  const dialog = screen.getByRole('dialog', { name: 'Move Strength builder' });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Sat, Mar 16' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Sat, Mar 16' }));
};

it('shows the month and opens the preview for a day', async () => {
  const api = fakeApi({ getCalendar: getCalendar() });
  renderApp(api, `/calendar?date=${TODAY}`);
  const day = await screen.findByRole('button', { name: /Friday, March 15, Planned: Strength builder/ });
  expect(api.getCalendar).toHaveBeenCalledWith('2030-02-25', '2030-03-31');
  fireEvent.click(day);
  expect(await screen.findByRole('heading', { level: 1, name: 'Strength builder' })).toBeInTheDocument();
  expect(api.getWorkout).toHaveBeenCalledWith({ phaseId: 'phase-1', occurrenceId: 'day-5' });
  expect(screen.getByRole('button', { name: /Trunk/ })).toBeInTheDocument();
});

it('lists a week, with rest days', async () => {
  const api = fakeApi({ getCalendar: getCalendar() });
  renderApp(api, `/calendar?date=${TODAY}`);
  await screen.findByRole('button', { name: /March 15/ });
  click('Week');
  expect(await screen.findByRole('heading', { name: /Wednesday 13 · Today/ })).toBeInTheDocument();
  expect(api.getCalendar).toHaveBeenLastCalledWith('2030-03-11', '2030-03-17');
  expect(screen.getAllByText('Rest')).toHaveLength(5);
  click('Next week');
  await vi.waitFor(() => expect(api.getCalendar).toHaveBeenLastCalledWith('2030-03-18', '2030-03-24'));
});

describe('one workout', () => {
  const path = '/calendar/workout/phase-1/day-4';

  it('moves to another date using the revision that was read', async () => {
    const getWorkout = vi
      .fn()
      .mockResolvedValueOnce(planned())
      .mockResolvedValue(planned({ date: '2030-03-16', originalDate: TODAY, moved: true, phaseRevision: 2 }));
    const api = fakeApi({ getWorkout, getCalendar: getCalendar() });
    renderApp(api, path);
    await pick();
    expect(await screen.findByText('Moved to Sat, Mar 16.')).toBeInTheDocument();
    expect(screen.getByText(/Moved from Wed, Mar 13/)).toBeInTheDocument();
    expect(api.rescheduleWorkout).toHaveBeenCalledWith(
      { phaseId: 'phase-1', occurrenceId: 'day-4' },
      { operationId: expect.any(String) as string, expectedRevision: 1, payload: { toDate: '2030-03-16' } },
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows a conflict, rereads and never overwrites', async () => {
    const getWorkout = vi.fn().mockResolvedValueOnce(planned()).mockResolvedValue(planned({ phaseRevision: 7 }));
    const rescheduleWorkout = vi
      .fn()
      .mockRejectedValueOnce(new ApiError({ kind: 'revision-conflict', currentRevision: 7 }, 'stale'))
      .mockResolvedValue({});
    renderApp(fakeApi({ getWorkout, rescheduleWorkout, getCalendar: getCalendar() }), path);
    await pick();
    expect(await screen.findByRole('alert')).toHaveTextContent('nothing was saved');
    expect(getWorkout).toHaveBeenCalledTimes(2);
    expect(rescheduleWorkout).toHaveBeenCalledTimes(1);
    await pick();
    await screen.findByText('Moved to Sat, Mar 16.');
    const [first, second] = rescheduleWorkout.mock.calls.map(
      (call) => call[1] as { operationId: string; expectedRevision: number },
    );
    expect(second!.expectedRevision).toBe(7);
    expect(second!.operationId).not.toBe(first!.operationId);
  });

  it('skips and restores', async () => {
    const getWorkout = vi
      .fn()
      .mockResolvedValueOnce(planned())
      .mockResolvedValueOnce(planned({ status: 'skipped', skipped: true, phaseRevision: 2 }))
      .mockResolvedValue(planned({ phaseRevision: 3 }));
    const skipWorkout = vi.fn(() => Promise.resolve({}));
    renderApp(fakeApi({ getWorkout, skipWorkout }), path);
    fireEvent.click(await screen.findByRole('button', { name: 'Skip' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('Restored.')).toBeInTheDocument();
    expect(skipWorkout.mock.calls.map((call: unknown[]) => call[1])).toEqual([
      expect.objectContaining({ expectedRevision: 1, payload: { skipped: true } }),
      expect.objectContaining({ expectedRevision: 2, payload: { skipped: false } }),
    ]);
  });

  it('offers no edits once finished', async () => {
    const done = planned({ status: 'finished', session: { id: 'session-9', status: 'completed', localDate: TODAY } });
    renderApp(fakeApi({ getWorkout: vi.fn(() => Promise.resolve(done)) }), path);
    expect(await screen.findByText('Done', { exact: false })).toBeInTheDocument();
    for (const name of ['Move', 'Skip', 'Start workout']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });
});
