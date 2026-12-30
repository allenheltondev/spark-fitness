import type { SessionView, SetResult } from '@spark/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { DataSource } from '../data';
import { sessionView } from '../test/fakeApp';
import { TrainingController, type Send } from './controller';
import { createWebTrainingStore, type LocalTraining } from './store';

const NOW = Date.parse(sessionView.session.startedAt) + 60_000;
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

const network = () => new ApiError({ kind: 'network' }, 'no');
const conflict = (currentRevision: number) => new ApiError({ kind: 'revision-conflict', currentRevision }, 'stale');

/** Answers every write as the API would, unless a test replaces one. */
function source() {
  let execution = 0;
  return {
    logSet: vi.fn(({ targetId, revision }: { targetId: string; revision: number }, _actual: unknown, _operation: { operationId: string }) =>
      Promise.resolve({ targetId, revision: revision + 1, status: 'completed', reps: 8 } as SetResult),
    ),
    saveExecution: vi.fn((_id: string, _revision: number, state: { stage: string }, _operation: { operationId: string }) =>
      Promise.resolve({ ...state, revision: ++execution }),
    ),
    pauseSession: vi.fn((_id: string, _revision: number) => Promise.resolve({})),
    finishSession: vi.fn((_id: string, _revision: number) => Promise.resolve({})),
  };
}

let ids = 0;
function open(api: ReturnType<typeof source>, options: { subject?: string; view?: SessionView; local?: LocalTraining | undefined } = {}) {
  const send: Send = async (_name, write, { operation }) => {
    try {
      return { ok: true, value: await write(api as unknown as DataSource, operation) };
    } catch (error) {
      return { ok: false, error };
    }
  };
  const store = createWebTrainingStore(localStorage);
  const controller = new TrainingController({ subject: 'aurora', view: sessionView, store, send, newId: () => `op-${++ids}`, ...options });
  return { controller, store, stop: controller.start() };
}

describe('TrainingController', () => {
  it('stores a tap before it is sent', async () => {
    const api = source();
    const { controller } = open(api);
    await settle();
    api.logSet.mockImplementation(() => {
      expect(Object.values(localStorage).join()).toContain('"kind":"log"');
      return Promise.reject(network());
    });
    controller.dispatch({ type: 'log' });
    expect(controller.getSnapshot().state.execution.stage).toBe('resting');
    await settle();
    expect(api.logSet).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().sync).toBe('waiting');
  });

  it('repeats an unanswered write with the same operation ID, before anything newer', async () => {
    const api = source();
    api.logSet.mockRejectedValueOnce(network());
    const { controller } = open(api);
    controller.dispatch({ type: 'log' });
    await settle();
    controller.dispatch({ type: 'end-rest' });
    controller.dispatch({ type: 'log' });
    await vi.advanceTimersByTimeAsync(3_000);
    const sent = api.logSet.mock.calls.map(([ref, , { operationId }]) => [ref.targetId, operationId]);
    expect(sent.map(([target]) => target)).toEqual(['squat-1', 'squat-1', 'squat-2']);
    expect(sent[0]).toEqual(sent[1]);
    expect(controller.getSnapshot().sync).toBe('idle');
    // Only the latest position matters, so the ones in between are not sent.
    expect(api.saveExecution.mock.lastCall![2]).toMatchObject({ stage: 'resting', position: { targetId: 'squat-3' } });
  });

  it('keeps two athletes with the same session ID apart', async () => {
    const api = source();
    api.logSet.mockRejectedValue(network());
    const aurora = open(api);
    aurora.controller.dispatch({ type: 'log' });
    await settle();
    aurora.stop();
    expect(await aurora.store.load('boreal', 'session-9')).toBeUndefined();

    const local = await aurora.store.load('aurora', 'session-9');
    expect(local?.queue).toHaveLength(1);
    // Signing out keeps what still has to be sent, and only touches this athlete.
    expect(await aurora.store.clearSent('boreal')).toBe(0);
    expect(await aurora.store.clearSent('aurora')).toBe(1);
    expect(await aurora.store.load('aurora', 'session-9')).toEqual(local);
  });

  it('takes the later position of another device, and says so only when it replaces work here', async () => {
    const api = source();
    const { controller } = open(api);
    await settle();
    const position = { blockId: 'bench-block', round: 1, movementId: 'bench', targetId: 'bench-1' };
    const execution = { schemaVersion: 1 as const, sessionId: 'session-9', revision: 5, stage: 'working' as const, position };
    controller.refresh({ ...sessionView, execution: { ...execution, updatedAt: new Date(NOW + 5_000).toISOString() } });
    expect(controller.getSnapshot()).toMatchObject({ state: { execution: { position } } });
    expect(controller.getSnapshot().problem).toBeUndefined();

    vi.setSystemTime(NOW + 10_000);
    api.saveExecution.mockRejectedValueOnce(conflict(6));
    controller.dispatch({ type: 'next' });
    await settle();
    controller.refresh({ ...sessionView, execution: { ...execution, revision: 6, updatedAt: new Date(NOW + 20_000).toISOString() } });
    expect(controller.getSnapshot()).toMatchObject({ state: { execution: { position } }, problem: { kind: 'moved' } });
  });

  it('never loses a set logged here to an older answer', async () => {
    const { controller } = open(source());
    controller.dispatch({ type: 'log' });
    controller.refresh({ ...sessionView });
    expect(controller.getSnapshot().state.results['squat-1']).toMatchObject({ reps: 8 });
    await settle();
    controller.refresh({ ...sessionView });
    expect(controller.getSnapshot().state.results['squat-1']).toMatchObject({ reps: 8 });
  });

  it('puts back a set that the API refuses', async () => {
    const api = source();
    api.logSet.mockRejectedValueOnce(new ApiError({ kind: 'invalid', issues: [] }, 'no'));
    const { controller } = open(api);
    controller.dispatch({ type: 'log' });
    await settle();
    expect(controller.getSnapshot()).toMatchObject({ problem: { kind: 'refused', targetId: 'squat-1' }, state: { results: {} } });
  });

  it('asks again for a pause when the session changed meanwhile', async () => {
    const api = source();
    api.pauseSession.mockRejectedValueOnce(conflict(7));
    const { controller } = open(api);
    controller.dispatch({ type: 'pause' });
    await settle();
    expect(api.pauseSession.mock.calls.map(([, revision]) => revision)).toEqual([2, 7]);
  });

  it('finishes after every set is sent, and forgets the local copy once the API agrees', async () => {
    const api = source();
    const { controller, store } = open(api);
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'finish' });
    expect(controller.getSnapshot().ending).toBe('complete');
    await settle();
    expect(api.logSet.mock.invocationCallOrder[0]).toBeLessThan(api.finishSession.mock.invocationCallOrder[0]!);
    expect(controller.getSnapshot().ending).toBeUndefined();
    expect(await store.load('aurora', 'session-9')).toBeUndefined();
  });
});

describe('createWebTrainingStore', () => {
  it('ignores a copy it cannot read', async () => {
    localStorage.setItem('spark.training.aurora/session-9', '{"version":1,"queue":[],"execution":{"stage":"dancing"}}');
    expect(await createWebTrainingStore(localStorage).load('aurora', 'session-9')).toBeUndefined();
  });
});
