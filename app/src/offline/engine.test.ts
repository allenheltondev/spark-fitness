import 'fake-indexeddb/auto';
import { deriveSessionExceptions, timerRemainingMs, type ActualSet, type TrainingEvent } from '@spark/domain';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrainingController } from '../session/controller';
import { failure, fakeRemote, type FakeRemote } from '../test/fakeRemote';
import { planned } from '../test/fakeApp';
import { createAccounts } from './accounts';
import { OfflineEngine, type EngineOptions } from './engine';
import { createOfflineSource } from './source';
import { createIdbStore } from './store';

const START = Date.parse('2030-03-13T15:00:00.000Z');
let time = START;
const now = () => new Date(time);
const tick = (seconds: number) => (time += seconds * 1000);
let ids = 0;
let online = true;
let server: FakeRemote;
const stops: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  time = START;
  online = true;
  server = fakeRemote(now);
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.unstubAllGlobals();
});

/** The app starting on this phone: new objects over whatever the database holds. */
async function launch(subject = 'aurora', { api = server, ...options }: Partial<EngineOptions> & { api?: FakeRemote } = {}) {
  const store = options.store ?? createIdbStore(subject);
  let closed = () => {};
  const isClosed = new Promise<void>((resolve) => (closed = resolve));
  const engine = new OfflineEngine({
    remote: api.remote,
    newId: () => `op-${++ids}`,
    now,
    isOnline: () => online,
    getToken: () => Promise.resolve('token'),
    ...options,
    // The engine closes its store after its last write, which can take a while on a busy machine.
    store: { ...store, close: () => (store.close(), closed()) },
  });
  const stop = engine.start();
  stops.push(stop);
  await engine.ready();
  await engine.flush();
  const source = createOfflineSource(api.remote, engine, now);
  const terminate = async () => {
    stop();
    await isClosed;
  };
  return { engine, source, terminate };
}
type Phone = Awaited<ReturnType<typeof launch>>;

/** The training page. */
function open(phone: Phone, sessionId: string) {
  const controller = new TrainingController({ engine: phone.engine, sessionId, now });
  stops.push(controller.subscribe(() => {}));
  return controller;
}
async function begin(phone: Phone) {
  await phone.source.getToday();
  const { sessionId } = await phone.source.startWorkout(planned(), { operationId: `op-${++ids}`, sessionId: `s-${++ids}` });
  const controller = open(phone, sessionId);
  controller.start();
  await phone.engine.flush();
  return { sessionId, controller };
}
const other = (sessionId: string, targetId: string, revision: number, actual: ActualSet) =>
  server.remote.logSet({ sessionId, targetId, revision }, actual, { operationId: `other-${++ids}`, sessionId }, now().toISOString());

describe('acceptance scenario', () => {
  it('survives a disconnect, a correction, a relaunch during rest and two replays', async () => {
    let phone = await launch();
    const { sessionId, controller } = await begin(phone);
    controller.dispatch({ type: 'go-to', targetId: 'bench-1' });
    await phone.engine.flush();

    online = false;
    tick(40);
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'correct', targetId: 'bench-1', actual: { reps: 4 } });
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 2 });
    await phone.terminate();

    tick(5);
    phone = await launch();
    const again = open(phone, sessionId).getSnapshot();
    expect(again.state.execution).toMatchObject({ stage: 'resting', position: { targetId: 'row-1' } });
    expect(again.state.execution.stage === 'resting' && timerRemainingMs(again.state.execution.timer, time)).toBe(15_000);
    expect(again.state.results['bench-1']).toMatchObject({ reps: 4 });
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 2, phase: 'waiting' });

    // The answers to the first replay get lost on the way, so everything is sent again.
    online = true;
    server.script.lose = true;
    for (let i = 0; i < 4; i += 1) await phone.engine.flush();
    expect(phone.engine.getStatus().unsent).toBe(2);
    server.script.lose = false;
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, phase: 'idle', problems: [] });

    expect(server.revisionsOf(sessionId, 'bench-1').map(({ reps }) => reps)).toEqual([5, 4]);
    const { session, results } = server.view(sessionId);
    const { exceptions } = deriveSessionExceptions(session, results);
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]).toMatchObject({ target: { reps: 5 }, result: { reps: 4 } });
  });

  it('starts, trains, pauses, undoes and finishes without a connection', async () => {
    const before = await launch();
    await before.source.getToday();
    await before.terminate();

    online = false;
    server.script.before = () => {
      throw failure('network');
    };
    const phone = await launch();
    expect(await phone.source.getToday()).toMatchObject({ kind: 'workout' });
    const { sessionId, controller } = await begin(phone);
    const act = (event: TrainingEvent, seconds = 30) => {
      tick(seconds);
      controller.dispatch(event);
    };
    act({ type: 'log' });
    act({ type: 'log', actual: { reps: 0 } });
    act({ type: 'undo', targetId: 'squat-2' });
    act({ type: 'pause' });
    act({ type: 'resume' });
    act({ type: 'skip-set' });
    act({ type: 'go-to', targetId: 'plank-1' });
    expect(await phone.source.getToday()).toMatchObject({ kind: 'resume', current: { results: { length: 2 } } });
    act({ type: 'finish' });
    expect(await phone.source.getToday()).toMatchObject({ kind: 'recap', recaps: [{ performedSets: 1, skippedSets: 1 }] });
    const seen = phone.engine.present(sessionId)!;
    expect(server.sessions.size).toBe(0);

    online = true;
    server.script.before = undefined;
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.writes()).toEqual(['start', 'log', 'log', 'undo', 'pause', 'resume', 'skip', 'complete']);
    const { session, results, setRevisions } = server.view(sessionId);
    expect(session).toMatchObject({ status: 'completed', startedAt: seen.session.startedAt, endedAt: seen.session.endedAt });
    expect(session.prescription).toEqual(planned().workout);
    expect(setRevisions).toEqual(seen.setRevisions);
    expect(results.map(({ targetId, status, reps }) => [targetId, status, reps])).toEqual([
      ['squat-1', 'completed', 8],
      ['squat-2', 'skipped', undefined],
    ]);
    // Both blocks began where they did, although only the last position matters otherwise.
    expect(server.view(sessionId).execution?.blockStarts?.map(({ blockId }) => blockId)).toEqual(['squat-block', 'trunk']);
  });
});

describe('restoring', () => {
  it('shows an expired rest as done and credits nothing', async () => {
    let phone = await launch();
    const { sessionId, controller } = await begin(phone);
    controller.dispatch({ type: 'log' });
    await phone.terminate();
    tick(3_600);
    phone = await launch();
    const restored = open(phone, sessionId);
    const { execution, results } = restored.getSnapshot().state;
    expect(execution).toMatchObject({ stage: 'resting', position: { targetId: 'squat-2' } });
    expect(execution.stage === 'resting' && timerRemainingMs(execution.timer, time)).toBe(0);
    restored.dispatch({ type: 'rest-over' });
    expect(restored.getSnapshot().state.execution).toMatchObject({ stage: 'working', position: { targetId: 'squat-2' } });
    expect(Object.keys(results)).toEqual(['squat-1']);
    await phone.engine.flush();
    expect(Object.keys(server.view(sessionId).setRevisions)).toEqual(['squat-1']);
  });

  it('goes on in memory when the browser refuses to store, and says so', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createIdbStore('aurora');
    const phone = await launch('aurora', { store: { ...store, commit: () => Promise.reject(new DOMException('full', 'QuotaExceededError')) } });
    const { sessionId, controller } = await begin(phone);
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    expect(phone.engine.getStatus().stored).toBe(false);
    expect(server.view(sessionId).results).toHaveLength(1);
    warn.mockRestore();
  });
});

describe('when what an earlier visit left cannot be read', () => {
  const unreadable = () => Promise.reject(new DOMException('broken', 'UnknownError'));
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => void vi.restoreAllMocks());

  const accounts = createAccounts({ now: () => time });
  const names = async () => (await indexedDB.databases()).map(({ name }) => name);
  const visit = (store = createIdbStore('aurora')) => launch('aurora', { store, onUnsent: (unsent) => accounts.use('aurora', unsent) });
  /** One set logged without a connection, then the app is closed. */
  async function leaveWork() {
    const phone = await visit();
    const { sessionId, controller } = await begin(phone);
    online = false;
    controller.dispatch({ type: 'log' });
    await phone.terminate();
    return sessionId;
  }

  it('keeps the unsent work through a visit that could not read it, and sends it on the next', async () => {
    const sessionId = await leaveWork();
    const blind = await visit({ ...createIdbStore('aurora'), load: unreadable, hasWork: unreadable });
    expect(blind.engine.getStatus()).toMatchObject({ stored: false, unread: true, unsent: 0 });
    await blind.terminate();
    await accounts.sweep('borealis');
    await accounts.sweep(null);
    expect(await names()).toEqual(['spark:aurora']);

    online = true;
    expect(accounts.wasInterrupted('aurora')).toBe(true);
    const back = await visit();
    expect(server.view(sessionId).results).toHaveLength(1);
    expect(back.engine.getStatus()).toMatchObject({ unread: false, unsent: 0 });
    await back.terminate();
    await accounts.sweep(null);
    expect(await names()).toEqual([]);
  });

  it('does not take work sent in such a visit as proof that nothing older waits', async () => {
    await leaveWork();
    online = true;
    // Reading fails once, at the start. The store works again afterwards.
    const blind = await visit({ ...createIdbStore('aurora'), load: unreadable });
    const { controller } = await begin(blind);
    controller.dispatch({ type: 'log' });
    await blind.engine.flush();
    await vi.waitFor(() => expect(blind.engine.getStatus().unsent).toBe(0));
    await blind.terminate();
    await accounts.sweep(null);
    expect(await names()).toEqual(['spark:aurora']);
  });

  it('does not report another tab’s unsent work as sent', async () => {
    const first = await visit();
    const second = await visit();
    const { controller } = await begin(first);
    online = false;
    controller.dispatch({ type: 'log' });
    await first.terminate();
    online = true;
    // The second tab knows nothing of that set, and sends all of its own.
    await begin(second);
    await second.engine.flush();
    await second.terminate();
    await accounts.sweep(null);
    expect(await names()).toEqual(['spark:aurora']);
  });
});

describe('replay', () => {
  it('keeps order, retries an unanswered change with its own ID and sends nothing newer first', async () => {
    const phone = await launch();
    const { controller } = await begin(phone);
    const from = server.calls.length;
    let failures = 2;
    server.script.before = () => {
      if (failures-- > 0) throw failure('network');
    };
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'end-rest' });
    controller.dispatch({ type: 'log' });
    for (let i = 0; i < 3; i += 1) await phone.engine.flush();
    const sent = server.calls.slice(from).filter(({ name }) => name === 'log');
    expect(sent).toHaveLength(4);
    expect(new Set(sent.slice(0, 3).map(({ operationId }) => operationId)).size).toBe(1);
    // The positions in between are of no use to anyone.
    expect(server.calls.slice(from).filter(({ name }) => name === 'execution')).toHaveLength(1);
  });

  it('lets one failing change wait without holding back other sets', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    server.script.before = (name) => {
      if (name === 'log' && !server.revisionsOf(sessionId, 'squat-1').length && broken) throw failure('server', { status: 500 });
      broken = name !== 'log';
    };
    let broken = true;
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'end-rest' });
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    expect(phone.engine.getStatus().phase).toBe('waiting');
    server.script.before = undefined;
    await phone.engine.flush();
    expect(server.view(sessionId).results).toHaveLength(2);
    expect(phone.engine.getStatus()).toMatchObject({ phase: 'idle', unsent: 0 });
  });

  it('backs off by itself and tries again', async () => {
    const phone = await launch();
    const { controller } = await begin(phone);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    server.script.before = () => {
      throw failure('network');
    };
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ phase: 'waiting', unsent: 1 });
    server.script.before = undefined;
    vi.advanceTimersByTime(3_000);
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ phase: 'idle', unsent: 0 });
    vi.useRealTimers();
  });

  it('points changes at the session that was already under way', async () => {
    const first = { phaseId: 'phase-1', occurrenceId: 'day-4' };
    let phone = await launch();
    await phone.source.getToday();
    online = false;
    const { sessionId, controller } = await begin(phone);
    controller.dispatch({ type: 'log' });
    await phone.terminate();

    await server.remote.startSession(first, { operationId: 'other-start', sessionId: 'elsewhere' }, {});
    await other('elsewhere', 'squat-3', 0, { reps: 3 });
    online = true;
    phone = await launch();
    expect(phone.engine.resolveId(sessionId)).toBe('elsewhere');
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.sessions.size).toBe(1);
    expect(Object.keys(server.view('elsewhere').setRevisions).sort()).toEqual(['squat-1', 'squat-3']);
    expect(phone.engine.present(sessionId)!.results.every((result) => result.sessionId === 'elsewhere')).toBe(true);
    // The old address still leads there after another launch.
    await phone.terminate();
    expect((await launch()).engine.resolveId(sessionId)).toBe('elsewhere');
  });
});

describe('conflicts', () => {
  it('puts another device’s version to the athlete, and lets other sets go on', async () => {
    let phone = await launch();
    const { sessionId, controller } = await begin(phone);
    online = false;
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'correct', targetId: 'squat-1', actual: { reps: 7 } });
    controller.dispatch({ type: 'end-rest' });
    controller.dispatch({ type: 'log' });
    await other(sessionId, 'squat-1', 0, { reps: 6 });
    online = true;
    await phone.engine.flush();

    expect(server.revisionsOf(sessionId, 'squat-1').map(({ reps }) => reps)).toEqual([6]);
    expect(server.view(sessionId).results).toHaveLength(2);
    const [problem] = phone.engine.getStatus().problems;
    expect(problem).toMatchObject({ status: 'conflict', mine: { reps: 7 }, theirs: { reps: 6 } });
    expect(controller.getSnapshot().state.results['squat-1']).toMatchObject({ reps: 6 });
    expect(phone.engine.getStatus().unsent).toBe(1);

    // The question outlives the app, and is not answered by replaying.
    await phone.terminate();
    phone = await launch();
    expect(phone.engine.getStatus().problems).toHaveLength(1);
    phone.engine.resolve(problem!.operationId, 'mine');
    await phone.engine.flush();
    expect(server.revisionsOf(sessionId, 'squat-1').map(({ reps }) => reps)).toEqual([6, 7]);
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
  });

  it('keeps the other version when asked, or when the athlete corrects it', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    const clash = async (targetId: string, reps: number) => {
      online = false;
      controller.dispatch({ type: 'log', targetId });
      await other(sessionId, targetId, 0, { reps });
      online = true;
      await phone.engine.flush();
      return phone.engine.getStatus().problems[0]!;
    };
    phone.engine.resolve((await clash('squat-1', 6)).operationId, 'theirs');
    await phone.engine.flush();
    expect(server.revisionsOf(sessionId, 'squat-1')).toHaveLength(1);

    await clash('squat-2', 2);
    controller.dispatch({ type: 'correct', targetId: 'squat-2', actual: { reps: 3 } });
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.revisionsOf(sessionId, 'squat-2').map(({ reps }) => reps)).toEqual([2, 3]);
  });

  it('shows a set that another device logged first, and goes on to the next', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    await other(sessionId, 'squat-1', 0, { reps: 6 });
    await phone.source.getSession(sessionId);
    const { state } = controller.getSnapshot();
    expect(state.results['squat-1']).toMatchObject({ reps: 6 });
    expect(state.execution).toMatchObject({ position: { targetId: 'squat-2' } });
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.revisionsOf(sessionId, 'squat-1')).toMatchObject([{ reps: 6 }]);
    expect(server.revisionsOf(sessionId, 'squat-2')).toHaveLength(1);
  });

  it('asks when a set changed elsewhere while the athlete was editing what it was before', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    const seen = (targetId: string) => ({ result: controller.getSnapshot().state.results[targetId] });
    const answer = async (choice: 'mine' | 'theirs') => {
      phone.engine.resolve(phone.engine.getStatus().problems[0]!.operationId, choice);
      await phone.engine.flush();
    };

    // An open set, logged elsewhere at another weight, with that answer already here.
    let opened = seen('squat-1');
    await other(sessionId, 'squat-1', 0, { reps: 6, load: { value: 90, unit: 'lb', basis: 'total' } });
    await phone.source.getSession(sessionId);
    controller.dispatch({ type: 'log', targetId: 'squat-1', actual: { reps: 7 } }, opened);
    await phone.engine.flush();
    expect(server.revisionsOf(sessionId, 'squat-1')).toHaveLength(1);
    expect(phone.engine.getStatus().problems).toMatchObject([
      { status: 'conflict', mine: { reps: 7, load: { value: 95 } }, theirs: { reps: 6, load: { value: 90 } } },
    ]);
    await answer('mine');
    expect(server.revisionsOf(sessionId, 'squat-1').at(-1)).toMatchObject({ reps: 7, load: { value: 95 }, revision: 2 });

    // A logged set, corrected and then undone elsewhere.
    opened = seen('squat-1');
    await other(sessionId, 'squat-1', 2, { reps: 5 });
    await phone.source.getSession(sessionId);
    controller.dispatch({ type: 'correct', targetId: 'squat-1', actual: { reps: 8 } }, opened);
    await phone.engine.flush();
    expect(phone.engine.getStatus().problems).toMatchObject([{ mine: { reps: 8 }, theirs: { reps: 5 } }]);
    await answer('theirs');
    opened = seen('squat-1');
    await server.remote.undoSet({ sessionId, targetId: 'squat-1', revision: 3 }, { operationId: 'other-undo', sessionId });
    await phone.source.getSession(sessionId);
    controller.dispatch({ type: 'correct', targetId: 'squat-1', actual: { reps: 8 } }, opened);
    await phone.engine.flush();
    expect(phone.engine.getStatus().problems).toMatchObject([{ mine: { reps: 8 }, theirs: null }]);
    expect(server.revisionsOf(sessionId, 'squat-1')).toHaveLength(4);
  });

  it('asks again when the edited set was refused meanwhile, but not when it was only confirmed', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    online = false;
    controller.dispatch({ type: 'log' });
    const opened = { result: controller.getSnapshot().state.results['squat-1'] };
    await other(sessionId, 'squat-1', 0, { reps: 6 });
    online = true;
    await phone.engine.flush();
    controller.dispatch({ type: 'correct', targetId: 'squat-1', actual: { reps: 7 } }, opened);
    await phone.engine.flush();
    expect(phone.engine.getStatus().problems).toMatchObject([{ mine: { reps: 7 }, theirs: { reps: 6 } }]);

    controller.dispatch({ type: 'log', targetId: 'squat-2' });
    const second = { result: controller.getSnapshot().state.results['squat-2'] };
    await phone.engine.flush();
    controller.dispatch({ type: 'correct', targetId: 'squat-2', actual: { reps: 4 } }, second);
    await phone.engine.flush();
    expect(phone.engine.getStatus().problems).toHaveLength(1);
    expect(server.revisionsOf(sessionId, 'squat-2').map(({ reps }) => reps)).toEqual([5, 4]);
  });

  it('asks nothing when both devices recorded the same', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    online = false;
    controller.dispatch({ type: 'log' });
    await other(sessionId, 'squat-1', 0, {});
    online = true;
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.revisionsOf(sessionId, 'squat-1')).toHaveLength(1);
  });

  it('moves a correction onto the revision of its own earlier write', async () => {
    // Two tabs over one database: the first sends the log, and the second corrects a version it still takes for unsent.
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    online = false;
    controller.dispatch({ type: 'log' });
    await phone.terminate();
    const second = await launch();
    const late = open(second, sessionId);
    online = true;
    await launch();
    expect(server.revisionsOf(sessionId, 'squat-1')).toHaveLength(1);
    late.dispatch({ type: 'correct', targetId: 'squat-1', actual: { reps: 6 } });
    await second.engine.flush();
    expect(second.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.revisionsOf(sessionId, 'squat-1').map(({ reps }) => reps)).toEqual([8, 6]);
  });

  it('rebases when the refusal names a revision that this device wrote', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    phone.engine.add(sessionId, [{ change: { kind: 'correct', targetId: 'squat-1', actual: { reps: 6 } }, label: 'stale', revision: 0 }]);
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.revisionsOf(sessionId, 'squat-1').map(({ reps }) => reps)).toEqual([8, 6]);
  });

  it('follows a later cursor from another device, and says so when it replaces one from here', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    online = false;
    tick(10);
    controller.dispatch({ type: 'next' });
    tick(10);
    const position = { blockId: 'bench-block', round: 1, movementId: 'bench', targetId: 'bench-1' };
    await server.remote.saveExecution(sessionId, 1, { stage: 'working', position }, { operationId: 'other-cursor', sessionId }, now().toISOString());
    online = true;
    await phone.engine.flush();
    expect(phone.engine.getStatus().moved).toEqual([sessionId]);
    expect(controller.getSnapshot().state.execution).toMatchObject({ position });
    expect(server.view(sessionId).execution?.revision).toBe(2);
  });

  it('asks again for a pause when the session changed meanwhile, but never replaces a mood', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    online = false;
    controller.dispatch({ type: 'pause' });
    void phone.source.setMood(sessionId, 1, { change: 'better' }, { operationId: 'mood-1', sessionId });
    await server.remote.setMood(sessionId, 1, { change: 'worse' }, { operationId: 'other-mood', sessionId });
    online = true;
    await phone.engine.flush();
    expect(server.view(sessionId).session).toMatchObject({ mood: { change: 'worse' } });
    expect(server.view(sessionId).session.pauses).toHaveLength(1);
    expect(phone.engine.getStatus().problems).toMatchObject([{ status: 'failed', label: 'How you felt' }]);
  });
});

describe('refusals', () => {
  it('sets an invalid change aside, visibly, and goes on with the rest', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    const issue = { path: 'payload.at', severity: 'error', code: 'future_time', message: 'This time has not happened yet', remediation: 'r' };
    let first = true;
    server.script.before = (name) => {
      if (name === 'log' && first) {
        first = false;
        throw failure('invalid', { issues: [issue] });
      }
    };
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'end-rest' });
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    const [problem] = phone.engine.getStatus().problems;
    expect(problem).toMatchObject({ status: 'failed', reason: issue.message, mine: { reps: 8 } });
    expect(Object.keys(server.view(sessionId).setRevisions)).toEqual(['squat-2']);
    expect(controller.getSnapshot().state.results).not.toHaveProperty('squat-1');
    phone.engine.resolve(problem!.operationId, 'mine');
    await phone.engine.flush();
    expect(server.view(sessionId).results).toHaveLength(2);
    expect(phone.engine.getStatus().unsent).toBe(0);
  });

  it('stops at an expired sign-in and keeps everything', async () => {
    const phone = await launch();
    const { controller } = await begin(phone);
    const from = server.calls.length;
    server.script.before = () => {
      throw failure('unauthenticated');
    };
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'end-rest' });
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ phase: 'sign-in', unsent: 2, problems: [] });
    expect(server.calls.length).toBeLessThanOrEqual(from + 3);
    expect(new Set(server.calls.slice(from).map(({ operationId }) => operationId)).size).toBe(1);
  });

  it('waits instead when an expired token cannot be renewed without a connection', async () => {
    const phone = await launch('aurora', { getToken: () => Promise.resolve(null) });
    const { controller } = await begin(phone);
    server.script.before = () => {
      throw failure('unauthenticated');
    };
    controller.dispatch({ type: 'log' });
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ phase: 'waiting', unsent: 1 });
  });

  it('refuses a start of a finished workout and keeps nothing of it', async () => {
    const phone = await launch();
    server.script.before = (name) => {
      if (name === 'start') throw failure('invalid', { issues: [{ path: 'p', severity: 'error', code: 'already_finished', message: 'Finished', remediation: 'r' }] });
    };
    await expect(phone.source.startWorkout(planned(), { operationId: 'start-1', sessionId: 'gone' })).rejects.toThrow();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(phone.engine.session('gone')).toBeUndefined();
  });
});

describe('accounts', () => {
  it('keeps two athletes with the same session ID apart, in every direction', async () => {
    const aurora = await launch('aurora');
    const { sessionId, controller } = await begin(aurora);
    online = false;
    controller.dispatch({ type: 'log' });
    await aurora.terminate();

    const theirs = fakeRemote(now);
    online = true;
    const borealis = await launch('borealis', { api: theirs });
    expect(borealis.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(borealis.engine.session(sessionId)).toBeUndefined();
    expect(borealis.engine.presentSince('1970-01-01T00:00:00.000Z')).toEqual([]);
    expect(await borealis.engine.readCached('today')).toBeUndefined();
    expect(theirs.calls).toEqual([]);
    await expect(borealis.source.getSession(sessionId)).rejects.toMatchObject({ failure: { kind: 'not-found' } });

    // Aurora's change is still there for Aurora, and only for her API.
    await borealis.terminate();
    const back = await launch('aurora');
    expect(back.engine.getStatus().unsent).toBe(0);
    expect(server.view(sessionId).results).toHaveLength(1);
    expect(theirs.calls).toEqual([]);
  });

  it('deletes the database on sign-out, and never writes to it again', async () => {
    const phone = await launch();
    const { controller } = await begin(phone);
    online = false;
    controller.dispatch({ type: 'log' });
    expect(await phone.engine.drain(50)).toMatchObject([{ label: 'Back squat, set 1: 8 reps · 95 lb' }]);
    await phone.engine.destroy();
    controller.dispatch({ type: 'end-rest' });
    phone.engine.keep({ key: 'today', fetchedAt: now().toISOString(), data: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await indexedDB.databases()).toEqual([]);
  });
});

describe('block timing', () => {
  const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

  it('survives offline logging, a pause, a correction, a restart and a replay', async () => {
    let phone = await launch();
    const { sessionId, controller } = await begin(phone);
    online = false;
    tick(30);
    controller.dispatch({ type: 'go-to', targetId: 'bench-1' });
    tick(30);
    controller.dispatch({ type: 'log' });
    controller.dispatch({ type: 'pause' });
    tick(60);
    controller.dispatch({ type: 'resume' });
    controller.dispatch({ type: 'correct', targetId: 'bench-1', actual: { reps: 4 } });
    const starts = [
      { blockId: 'squat-block', startedAt: at(0) },
      { blockId: 'bench-block', startedAt: at(30) },
    ];
    await phone.terminate();

    phone = await launch();
    // The pause counts before the API has heard of it, and a correction keeps the set's own time.
    const { view, state } = open(phone, sessionId).getSnapshot();
    expect(view.session.blockStarts).toEqual(starts);
    expect(view.session.pauses).toEqual([{ startedAt: at(60), endedAt: at(120) }]);
    expect(state.results['bench-1']).toMatchObject({ reps: 4, completedAt: at(60) });

    online = true;
    server.script.lose = true;
    await phone.engine.flush();
    server.script.lose = false;
    await phone.engine.flush();
    expect(phone.engine.getStatus()).toMatchObject({ unsent: 0, problems: [] });
    expect(server.view(sessionId).execution?.blockStarts).toEqual(starts);

    open(phone, sessionId).dispatch({ type: 'finish' });
    await phone.engine.flush();
    expect(server.view(sessionId).session).toMatchObject({ status: 'completed', blockStarts: starts });
  });

  it('reaches the API with the finish when the cursor save was dropped', async () => {
    const phone = await launch();
    const { sessionId, controller } = await begin(phone);
    server.script.before = (name) => {
      if (name === 'execution') throw failure('not-found');
    };
    tick(20);
    controller.dispatch({ type: 'go-to', targetId: 'plank-1' });
    await phone.engine.flush();
    controller.end('complete');
    await phone.engine.flush();
    expect(server.view(sessionId).session.blockStarts?.map(({ blockId }) => blockId)).toEqual(['squat-block', 'trunk']);
  });
});
