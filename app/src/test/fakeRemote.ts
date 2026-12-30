import {
  applyActual,
  correctResult,
  deriveSessionExceptions,
  flattenWorkout,
  mergeBlockStarts,
  startSession,
  summarizeSession,
  type ActualSet,
  type BlockStart,
  type ExecutionInput,
  type ExecutionState,
  type Instant,
  type Session,
  type SessionView,
  type SetResult,
} from '@spark/domain';
import { ApiError, type ApiFailure } from '../api';
import type { Operation, RemoteSource, SetRef } from '../data';
import { calendar, entry, planned, todayViews, workout } from './fakeApp';

export const failure = (kind: ApiFailure['kind'], details: object = {}) => new ApiError({ kind, ...details } as ApiFailure, kind);

/**
 * One athlete's data on the server, with the documented rules: an operation applies once and answers
 * the same again, a used ID with other content is refused, and a stale revision writes nothing.
 */
export function fakeRemote(now: () => Date) {
  const sessions = new Map<string, Session>();
  const executions = new Map<string, ExecutionState>();
  const history = new Map<string, SetResult[]>();
  const operations = new Map<string, { request: string; answer: unknown }>();
  const calls: { name: string; operationId: string; sessionId: string; revision: number }[] = [];
  /** Runs first. Throw to fail; `lose` applies the write and loses the answer. */
  const script: { before?: ((name: string, operationId: string) => void) | undefined; lose?: boolean } = {};

  const nowText = () => now().toISOString();
  const once = <T,>(name: string, sessionId: string, operationId: string, revision: number, payload: unknown, current: () => number, apply: () => T): Promise<T> =>
    Promise.resolve().then(() => {
      calls.push({ name, operationId, sessionId, revision });
      script.before?.(name, operationId);
      const request = JSON.stringify([name, sessionId, revision, payload]);
      const seen = operations.get(operationId);
      if (seen && seen.request !== request) throw failure('operation-conflict');
      if (!seen) {
        if (current() !== revision) throw failure('revision-conflict', { currentRevision: current() });
        operations.set(operationId, { request, answer: apply() });
      }
      if (script.lose) throw failure('network');
      return structuredClone(operations.get(operationId)!.answer) as T;
    });
  const required = (id: string) => {
    const session = sessions.get(id);
    if (!session) throw failure('not-found');
    return session;
  };
  const requireActive = (id: string) => {
    if (required(id).status !== 'active') {
      throw failure('invalid', { issues: [{ path: 'sessionId', severity: 'error', code: 'session_ended', message: 'This session is already over', remediation: 'r' }] });
    }
  };

  const keyOf = (sessionId: string, targetId: string) => `${sessionId}/${targetId}`;
  const revisionsOf = (sessionId: string, targetId: string) => history.get(keyOf(sessionId, targetId)) ?? [];
  const head = (sessionId: string, targetId: string) => revisionsOf(sessionId, targetId).at(-1);
  const heads = (sessionId: string) => [...history].flatMap(([key, results]) => (key.startsWith(`${sessionId}/`) ? [results.at(-1)!] : []));
  const writeSet = (name: string, { sessionId, targetId, revision }: SetRef, { operationId }: Operation, payload: unknown, change: (previous: SetResult | undefined) => SetResult) =>
    once(name, sessionId, operationId, revision, [targetId, payload], () => (required(sessionId), head(sessionId, targetId)?.revision ?? 0), () => {
      const result = change(head(sessionId, targetId));
      history.set(keyOf(sessionId, targetId), [...revisionsOf(sessionId, targetId), result]);
      return result;
    });
  const apply = ({ sessionId, targetId }: SetRef, previous: SetResult | undefined, actual: ActualSet | undefined, at: Instant) => {
    const { target } = flattenWorkout(required(sessionId).prescription).find((step) => step.targetId === targetId)!;
    return applyActual({ target, sessionId, previous, actual, completedAt: at, recordedAt: nowText() });
  };
  const changeSession = (name: string, id: string, revision: number, { operationId }: Operation, payload: unknown, change: (session: Session) => Session, endedToo = false) =>
    once(name, id, operationId, revision, payload, () => {
      if (!endedToo) requireActive(id);
      return required(id).revision;
    }, () => {
      const next = { ...change(required(id)), revision: required(id).revision + 1 };
      sessions.set(id, next);
      return next;
    });
  const end = (name: string, status: 'completed' | 'abandoned') => (id: string, revision: number, operation: Operation, at: Instant = nowText(), starts?: BlockStart[]) =>
    changeSession(name, id, revision, operation, [at, starts], (session) => {
      const blockStarts = mergeBlockStarts(session.blockStarts, executions.get(id)?.blockStarts, starts);
      return { ...session, status, endedAt: at, ...(blockStarts.length > 0 && { blockStarts }) };
    });
  const read = <T,>(load: () => T): Promise<T> =>
    Promise.resolve().then(() => {
      script.before?.('read', '');
      return structuredClone(load());
    });
  const viewOf = (id: string): SessionView => ({
    session: required(id),
    results: heads(id).filter(({ status }) => status !== 'voided'),
    setRevisions: Object.fromEntries(heads(id).map(({ targetId, revision }) => [targetId, revision])),
    execution: executions.get(id) ?? null,
  });

  const remote: RemoteSource = {
    getToday: () =>
      read(() => {
        const active = [...sessions.values()].find(({ status }) => status === 'active');
        return active ? { ...todayViews.resume, current: viewOf(active.id) } : todayViews.workout;
      }),
    getCalendar: (from, to) => read(() => calendar(from, to, [entry()])),
    getWorkout: () => read(() => planned()),
    getWorkoutComparables: () => read(() => ({ asOf: nowText(), sets: [] })),
    getWorkoutGhosts: () => read(() => ({ asOf: nowText(), blocks: [] })),
    getGhosts: () => read(() => ({ asOf: nowText(), blocks: [] })),
    getSession: (id) => read(() => viewOf(id)),
    startWorkout: () => Promise.reject(new Error('Starts go through the queue')),
    startSession: (ref, { operationId, sessionId }, { at = nowText(), snapshot }) =>
      once('start', sessionId, operationId, 0, [ref, at, snapshot], () => 0, () => {
        const active = [...sessions.values()].find(({ status, source }) => status === 'active' && source?.occurrenceId === ref.occurrenceId);
        if (active) return active;
        const session = startSession({
          id: sessionId,
          workout: snapshot?.prescription ?? workout,
          startedAt: at,
          timeZone: 'America/Chicago',
          source: { ...ref, phaseRevision: snapshot?.phaseRevision ?? 1 },
        });
        sessions.set(sessionId, session);
        return session;
      }),
    finishSession: end('complete', 'completed'),
    leaveSession: end('abandon', 'abandoned'),
    pauseSession: (id, revision, operation, at) =>
      changeSession('pause', id, revision, operation, at, (session) => ({ ...session, pauses: [...(session.pauses ?? []), { startedAt: at }] })),
    resumeSession: (id, revision, operation, at) =>
      changeSession('resume', id, revision, operation, at, (session) => ({
        ...session,
        pauses: session.pauses!.map((pause) => ({ endedAt: at, ...pause })),
      })),
    setMood: (id, revision, mood, operation) =>
      changeSession('mood', id, revision, operation, mood, ({ mood: _, ...session }) => ({ ...session, ...(mood && { mood }) }), true),
    saveExecution: (id, revision, state: ExecutionInput, { operationId }, at, reported) =>
      once('execution', id, operationId, revision, [state, at, reported], () => (requireActive(id), executions.get(id)?.revision ?? 0), () => {
        const starts = mergeBlockStarts(executions.get(id)?.blockStarts, reported);
        const blockId = state.stage === 'working' ? state.position.blockId : undefined;
        const blockStarts = blockId && !starts.some((start) => start.blockId === blockId) ? [...starts, { blockId, startedAt: at }] : starts;
        const next: ExecutionState = { ...state, schemaVersion: 1, sessionId: id, revision: revision + 1, updatedAt: at, blockStarts };
        executions.set(id, next);
        return next;
      }),
    logSet: (set, actual, operation, at) =>
      writeSet('log', set, operation, [actual, at], (previous) => apply(set, previous && { ...previous, status: 'voided' }, actual, at)),
    correctSet: (set, actual, operation) => writeSet('correct', set, operation, actual, (previous) => apply(set, previous, actual, nowText())),
    skipSet: (set, operation) =>
      writeSet('skip', set, operation, null, (previous) => ({
        schemaVersion: 1,
        id: set.targetId,
        targetId: set.targetId,
        sessionId: set.sessionId,
        revision: (previous?.revision ?? 0) + 1,
        exercise: apply(set, undefined, undefined, nowText()).exercise,
        status: 'skipped',
        recordedAt: nowText(),
      })),
    undoSet: (set, operation) => writeSet('undo', set, operation, null, (previous) => correctResult(previous!, { status: 'voided' }, nowText())),
    getComparables: () => read(() => ({ asOf: nowText(), sets: [] })),
    getExceptions: (id) =>
      read(() => ({ session: summarizeSession(required(id)), planChanges: [], ...deriveSessionExceptions(required(id), heads(id)) })),
    getRecords: (sessionId) => read(() => ({ sessionId, asOf: nowText(), records: [] })),
    moveWorkout: () => Promise.resolve(),
    setSkipped: () => Promise.resolve(),
  };
  return {
    remote,
    script,
    calls,
    /** Requests by name, in order, without cursor saves. */
    writes: () => calls.filter(({ name }) => name !== 'execution').map(({ name }) => name),
    view: viewOf,
    revisionsOf,
    sessions,
  };
}
export type FakeRemote = ReturnType<typeof fakeRemote>;
