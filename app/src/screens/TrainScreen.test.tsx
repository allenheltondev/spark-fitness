import { applyActual, flattenWorkout, type ExecutionState } from '@spark/domain';
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { fakeApi, renderApp, session, sessionView, trainingApi } from '../test/fakeApp';

const NOW = Date.parse(session.startedAt) + 60_000;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  window.scrollTo = vi.fn();
  vi.useFakeTimers({
    now: NOW,
    shouldAdvanceTime: true,
    // The fake database runs on setImmediate, which has to be real for it to answer.
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'],
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const title = () => screen.getByRole('heading', { level: 1 });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const rest = () => screen.getByRole('timer', { name: 'Rest left' });
const advance = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
const realTimeout = setTimeout;
/** Lets queued writes and their answers through, without time passing. */
const settle = () =>
  act(async () => {
    // The database answers over several ticks.
    for (let i = 0; i < 25; i += 1) {
      await new Promise((resolve) => realTimeout(resolve, 0));
      await vi.advanceTimersByTimeAsync(0);
    }
  });
const field = (name: RegExp) => screen.getByRole('textbox', { name });

async function train(api = trainingApi()) {
  const view = renderApp(api.client, '/train/session-9');
  await screen.findByRole('button', { name: 'Plan' });
  await settle();
  return { api, ...view };
}

const at = (targetId: string, blockId: string, movementId: string, round: number): ExecutionState => ({
  schemaVersion: 1,
  sessionId: session.id,
  revision: 1,
  updatedAt: session.startedAt,
  stage: 'working',
  position: { blockId, round, movementId, targetId },
});

it('starts a workout without an answer and retries the start with the same IDs', async () => {
  const startSession = vi.fn()    .mockRejectedValue(new ApiError({ kind: 'network' }, 'no'));
  const api = trainingApi({}, { startSession });
  renderApp(api.client);
  fireEvent.click(await screen.findByRole('button', { name: 'Start workout' }));
  // It opens at once. The start goes out again by itself.
  expect(await screen.findByRole('heading', { level: 1, name: 'Back squat' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  expect(screen.getByText('Saved on this phone. Waiting for a connection.')).toBeInTheDocument();
  // The API then answers with the session it already had, and the workout goes on as that one.
  startSession.mockResolvedValue({ session, created: false });
  await advance(10);
  await settle();
  expect(startSession.mock.calls.length).toBeGreaterThan(1);
  const [first, ...others] = startSession.mock.calls.map(([mutation]) => mutation as object);
  for (const other of others) expect(other).toEqual(first);
  expect(screen.queryByText(/Waiting for a connection/)).not.toBeInTheDocument();
  click('Nailed it');
  await settle();
  expect(api.logSet.mock.lastCall!.slice(0, 2)).toEqual(['session-9', 'squat-1']);
});

it('logs the target with one tap and rests, without asking anything', async () => {
  const { api } = await train();
  click('Nailed it');
  expect(title()).toHaveTextContent('Rest');
  expect(rest()).toHaveTextContent('1:00');
  await settle();
  expect(api.logSet).toHaveBeenCalledTimes(1);
  const [id, targetId, sent] = api.logSet.mock.calls[0]!;
  expect([id, targetId, sent.expectedRevision]).toEqual(['session-9', 'squat-1', 0]);
  // No actual values: the API records the target itself.
  expect(sent.payload).toEqual({ at: expect.any(String) as string });
  await expect(api.logSet.mock.results[0]!.value).resolves.toMatchObject({ status: 'completed', reps: 8, load: { value: 95 } });
  expect(api.saveExecution.mock.lastCall![1].payload.state).toMatchObject({ stage: 'resting', position: { targetId: 'squat-2' } });
});

it('logs the next set without an effort rating, and sends none', async () => {
  const { api } = await train();
  click('Nailed it');
  click('Skip rest');
  click('Nailed it');
  await settle();
  expect(api.logSet).toHaveBeenCalledTimes(2);
  expect(api.correctSet).not.toHaveBeenCalled();
  expect(JSON.stringify(api.logSet.mock.calls)).not.toContain('effort');
});

it('attaches an effort to the set just done, and lets it change', async () => {
  const { api } = await train();
  click('Nailed it');
  click('Hard');
  expect(button('Hard')).toHaveAttribute('aria-pressed', 'true');
  click('Solid');
  expect(button('Hard')).toHaveAttribute('aria-pressed', 'false');
  await settle();
  expect(api.correctSet.mock.calls.map(([, id, { expectedRevision, payload }]) => [id, expectedRevision, payload.actual])).toEqual([
    ['squat-1', 1, { effort: 'hard' }],
    ['squat-1', 2, { effort: 'solid' }],
  ]);
  expect(title()).toHaveTextContent('Rest');
});

it('extends a rest, previews the next set at the end, and never starts it', async () => {
  const { api } = await train();
  click('Nailed it');
  const spark = () => screen.getByTestId('spark');
  await advance(50);
  expect(rest()).toHaveTextContent('0:10');
  expect(spark()).toHaveAttribute('data-energy', 'determined');
  click('+30 s');
  expect(rest()).toHaveTextContent('0:40');
  expect(spark()).toHaveAttribute('data-energy', 'chill');
  await advance(41);
  expect(title()).toHaveTextContent('Back squat');
  expect(screen.getByText('Rest is done. Start when you are ready.')).toBeInTheDocument();
  expect(api.logSet).toHaveBeenCalledTimes(1);
});

it('starts Adjust at the target and takes zero, extra and decimal values', async () => {
  const { api } = await train();
  click('Adjust');
  expect(field(/^Reps/)).toHaveValue('8');
  expect(field(/^Weight/)).toHaveValue('95');
  click('Reps: 1 more');
  expect(field(/^Reps/)).toHaveValue('9');
  fireEvent.change(field(/^Reps/), { target: { value: '0' } });
  fireEvent.change(field(/^Weight/), { target: { value: '97.5' } });
  click('Save set');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await settle();
  expect(api.logSet.mock.lastCall![2].payload.actual).toMatchObject({ reps: 0, load: { value: 97.5, unit: 'lb' } });
});

it('closing Adjust logs nothing', async () => {
  const { api } = await train();
  click('Adjust');
  click('Reps: 1 less');
  click('Cancel');
  await settle();
  expect(api.logSet).not.toHaveBeenCalled();
  expect(title()).toHaveTextContent('Back squat');
});

it('offers a swap only where the plan allows one', async () => {
  const { api } = await train(trainingApi({ execution: at('bench-1', 'bench-block', 'bench', 1) }));
  click('Adjust');
  click(/Dumbbell bench press/);
  click('Save set');
  await settle();
  expect(api.logSet.mock.lastCall![2].payload.actual).toMatchObject({ exercise: 'bench.flat.dumbbell' });
});

it('undoes a set and returns to it', async () => {
  const { api } = await train();
  click('Nailed it');
  click('Undo');
  expect(title()).toHaveTextContent('Back squat');
  expect(screen.getByText('Set 1 of 4')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  click('Nailed it');
  await settle();
  expect(api.undoSet.mock.lastCall![2].expectedRevision).toBe(1);
  // The slot keeps its history, so the second log builds on the undo.
  expect(api.logSet.mock.lastCall![2].expectedRevision).toBe(2);
});

it('skips a set apart from logging it', async () => {
  const { api } = await train();
  click('Skip set');
  await settle();
  expect(api.skipSet).toHaveBeenCalledTimes(1);
  expect(api.logSet).not.toHaveBeenCalled();
  expect(screen.getByText('Then set 2 of 4')).toBeInTheDocument();
});

it('keeps the remaining rest while paused', async () => {
  const { api } = await train();
  click('Nailed it');
  await advance(20);
  click('Pause');
  expect(title()).toHaveTextContent('Paused');
  await advance(300);
  expect(screen.getByTestId('figures')).toHaveTextContent('0:40');
  click('Resume');
  expect(rest()).toHaveTextContent('0:40');
  await settle();
  expect(api.pauseSession).toHaveBeenCalledTimes(1);
  expect(api.resumeSession.mock.lastCall![1].expectedRevision).toBe(3);
});

it('restores the same place, the running timer and the plan as it was left', async () => {
  const { api } = await train(trainingApi({ execution: at('bench-1', 'bench-block', 'bench', 1) }));
  const moves = within(screen.getByRole('list', { name: 'Moves in round 1' })).getAllByRole('listitem');
  expect(moves).toHaveLength(2);
  expect(moves[0]).toHaveAttribute('aria-current', 'step');
  click('Nailed it');
  expect(title()).toHaveTextContent('Switch moves');

  click('Plan');
  expect(title()).toHaveTextContent('Plan');
  expect(button('Back to workout')).toHaveFocus();
  const current = button(/^02|Bench and row/);
  expect(current).toHaveAccessibleName(/You are here/);
  expect(current).toHaveAttribute('aria-expanded', 'true');
  click(/Trunk/);
  await advance(5);

  click('Back to workout');
  expect(await screen.findByRole('heading', { level: 1, name: 'Switch moves' })).toBeInTheDocument();
  expect(rest()).toHaveTextContent('0:15');
  expect(button('Plan')).toHaveFocus();
  click('Plan');
  expect(button(/Trunk/)).toHaveAttribute('aria-expanded', 'true');
  expect(api.logSet).toHaveBeenCalledTimes(1);
});

it('corrects a logged set from the plan and keeps the target beside it', async () => {
  const { api } = await train();
  click('Nailed it');
  await settle();
  click('Plan');
  click('Correct Back squat, set 1. Logged 8 reps · 95 lb');
  fireEvent.change(field(/^Reps/), { target: { value: '7' } });
  click('Save correction');
  await settle();
  const [, id, sent] = api.correctSet.mock.lastCall!;
  expect([id, sent.expectedRevision, sent.payload.actual]).toEqual(['squat-1', 1, { reps: 7 }]);
  const corrected = button('Correct Back squat, set 1. Logged 7 reps · 95 lb');
  expect(corrected.parentElement).toHaveTextContent('8 reps · 95 lb');
});

it('restores an unsent set and its rest after a reload, and sends it once', async () => {
  const api = trainingApi();
  const { unmount } = await train(api);
  const answer = api.logSet.getMockImplementation()!;
  api.logSet.mockRejectedValue(new ApiError({ kind: 'network' }, 'no'));
  click('Nailed it');
  await settle();
  expect(screen.getByText('Saved on this phone. Waiting for a connection.')).toBeInTheDocument();
  await advance(20);
  unmount();
  await advance(10);

  api.logSet.mockImplementation(answer);
  await train(api);
  expect(rest()).toHaveTextContent('0:30');
  expect(new Set(api.logSet.mock.calls.map(([, , { operationId }]) => operationId)).size).toBe(1);
  expect((await api.getSession()).results).toMatchObject([{ targetId: 'squat-1', reps: 8, revision: 1 }]);
  expect(screen.queryByText(/Waiting for a connection/)).not.toBeInTheDocument();
});

it('shows a finished rest, not a negative one, after a long absence', async () => {
  const { api, unmount } = await train();
  click('Nailed it');
  await settle();
  unmount();
  await advance(3_600);
  await train(api);
  expect(screen.getByText('Rest is done. Start when you are ready.')).toBeInTheDocument();
  expect(screen.getByText('Set 2 of 4')).toBeInTheDocument();
  expect(api.logSet).toHaveBeenCalledTimes(1);
});

it('stops a timed interval at zero and waits for the athlete', async () => {
  const { api } = await train(trainingApi({ execution: at('plank-1', 'trunk', 'plank', 1) }));
  const left = () => screen.getByRole('timer', { name: 'Time left, Plank' });
  expect(left()).toHaveTextContent('0:45');
  click('Start timer');
  await advance(60);
  expect(left()).toHaveTextContent('0:00');
  expect(screen.getByText('Time. Log what you did.')).toBeInTheDocument();
  expect(api.logSet).not.toHaveBeenCalled();
  click('Nailed it');
  await settle();
  expect(api.logSet).toHaveBeenCalledTimes(1);
});

it('shows the last comparable set with its date, and nothing without one', async () => {
  const getSessionComparables = vi.fn(() =>
    Promise.resolve({
      asOf: session.startedAt,
      sets: [
        {
          targetId: 'squat-1',
          comparable: { status: 'available', value: { localDate: '2030-03-08', performance: { display: '90 lb × 8' } } },
        },
        { targetId: 'squat-2', comparable: { status: 'missing', value: null } },
      ],
    }),
  );
  await train(trainingApi({}, { getSessionComparables }));
  expect(screen.getByText(/Last time/)).toHaveTextContent('Last time 90 lb × 8 · Fri, Mar 8');
  click('Nailed it');
  click('Skip rest');
  expect(screen.queryByText(/Last time/)).not.toBeInTheDocument();
});

it('puts a conflict to the athlete and overwrites nothing', async () => {
  const { api } = await train();
  await api.logSet('session-9', 'squat-1', { operationId: 'other', expectedRevision: 0, payload: { actual: { reps: 6 } } });
  click('Nailed it');
  expect(await screen.findByRole('alert')).toHaveTextContent('There: 6 reps · 95 lb. Yours: 8 reps · 95 lb.');
  expect(rest()).toBeInTheDocument();
  click('Keep the other');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect((await api.getSession()).results).toMatchObject([{ reps: 6, revision: 1 }]);
});

it('asks when another device logs the set that is open in the drawer', async () => {
  const { api } = await train();
  click('Adjust');
  fireEvent.change(field(/^Reps/), { target: { value: '7' } });
  await api.logSet('session-9', 'squat-1', { operationId: 'other', expectedRevision: 0, payload: { actual: { reps: 6 } } });
  // Coming back to the app rereads the workout behind the drawer.
  fireEvent(document, new Event('visibilitychange'));
  await settle();
  expect(screen.getByRole('dialog', { name: 'Adjust set' })).toBeInTheDocument();
  click('Save set');
  expect(await screen.findByRole('alert')).toHaveTextContent('There: 6 reps · 95 lb. Yours: 7 reps · 95 lb.');
  await settle();
  expect((await api.getSession()).results).toMatchObject([{ reps: 6, revision: 1 }]);
});

it('finishes after the last set and shows what was done', async () => {
  const results = flattenWorkout(session.prescription)
    .slice(0, -1)
    .map(({ target }) => applyActual({ target, sessionId: session.id, completedAt: session.startedAt, recordedAt: session.startedAt }));
  const { api } = await train(trainingApi({ execution: at('carry-2', 'trunk', 'carry', 2), results }));
  click('Adjust');
  fireEvent.change(field(/^Distance/), { target: { value: '30' } });
  click('Save set');
  expect(await screen.findByText('Workout done')).toBeInTheDocument();
  await settle();
  expect(api.completeSession).toHaveBeenCalledTimes(1);
  expect(screen.getByText('of 14')).toBeInTheDocument();
  expect(await screen.findByRole('region', { name: 'Different from plan' })).toHaveTextContent('Farmer carry, round 230 yd, planned 40 yd');
  expect(api.annotateSession).not.toHaveBeenCalled();
  click('Better');
  await settle();
  expect(api.annotateSession.mock.lastCall![1].payload).toEqual({ mood: { change: 'better' } });
  click('Done');
  expect(title()).toHaveTextContent('Today');
});

it('asks before finishing early or leaving', async () => {
  const { api } = await train();
  click('Menu');
  click('Finish workout');
  expect(screen.getByRole('dialog')).toHaveTextContent('0 of 14 sets are done.');
  click('Keep going');
  click('Menu');
  click('Leave it');
  expect(api.abandonSession).not.toHaveBeenCalled();
  click('Yes, leave it');
  expect(await screen.findByRole('heading', { level: 1, name: 'Today' })).toBeInTheDocument();
  await settle();
  expect(api.abandonSession).toHaveBeenCalledTimes(1);
  expect(api.completeSession).not.toHaveBeenCalled();
});

it('celebrates a record once', async () => {
  const record = {
    id: 'squat.back.barbell|heaviest-load',
    category: 'heaviest-load',
    exercise: { id: 'squat.back.barbell', name: 'Back squat' },
    metric: { display: { text: '95 lb' }, sourceIds: [{ sessionId: 'session-9', targetId: 'squat-1', revision: 1 }] },
  };
  const getSessionRecords = vi.fn().mockResolvedValueOnce({ records: [] }).mockResolvedValue({ records: [record] });
  const { api, unmount } = await train(trainingApi({}, { getSessionRecords }));
  click('Nailed it');
  await waitFor(() => expect(screen.getByTestId('spark')).toHaveAttribute('data-emotion', 'proud'));
  expect(screen.getByText('New record · Back squat, heaviest yet: 95 lb')).toBeInTheDocument();
  await advance(5);
  expect(screen.getByTestId('spark')).not.toHaveAttribute('data-emotion', 'proud');
  unmount();
  await train(api);
  await settle();
  expect(screen.getByText(/New record/)).toBeInTheDocument();
  expect(screen.getByTestId('spark')).not.toHaveAttribute('data-emotion', 'proud');
});

it('keeps a way out for a session that is over', async () => {
  const over = { ...sessionView, session: { ...session, status: 'abandoned' as const, endedAt: session.startedAt } };
  renderApp(fakeApi({ getSession: vi.fn(() => Promise.resolve(over)) }), '/train/session-9');
  expect(await screen.findByRole('heading', { level: 1, name: 'Workout over' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '‹ Today' })).toBeInTheDocument();
});
