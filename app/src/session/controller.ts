import {
  executionInput,
  flattenWorkout,
  reduceTraining,
  settleTraining,
  trainingStateOf,
  type Id,
  type SessionView,
  type SetResult,
  type TrainingEvent,
  type TrainingState,
  type WorkoutStep,
} from '@spark/domain';
import { ApiError } from '../api';
import { isRetryable, type ActionOptions, type DataSource, type Operation } from '../data';
import { isSent, type LocalTraining, type QueuedExecution, type QueuedWrite, type TrainingStore } from './store';

export type SendOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
/** One write through the data layer, which rereads what is on screen after a refusal. */
export type Send = <T>(
  name: string,
  write: (source: DataSource, operation: Operation) => Promise<T>,
  options: ActionOptions & { operation: Operation },
) => Promise<SendOutcome<T>>;

type SetWrite = Extract<QueuedWrite, { targetId: Id }>;
type SessionWrite = Exclude<QueuedWrite, SetWrite>;
const isSetWrite = (write: QueuedWrite): write is SetWrite => 'targetId' in write;

export type Problem =
  /** Someone else changed this set. Nothing was overwritten, and the athlete's version is kept here. */
  | { kind: 'conflict'; targetId: Id; mine: SetResult | undefined; writes: SetWrite[]; currentRevision: number }
  /** The API will never accept it. */
  | { kind: 'refused'; targetId?: Id | undefined; error: unknown }
  /** Another device moved on in this workout after the last tap here. */
  | { kind: 'moved' };

export interface TrainingSnapshot {
  state: TrainingState;
  /** Milliseconds since the epoch when this was made, so that a fresh timer is not read with an old clock. */
  at: number;
  /** `waiting`: stored on this device, to be sent when the API answers again. */
  sync: 'idle' | 'sending' | 'waiting';
  problem?: Problem | undefined;
  /** An end that is not confirmed yet. */
  ending?: 'complete' | 'abandon' | undefined;
}

export interface TrainingOptions {
  subject: string;
  view: SessionView;
  local?: LocalTraining | undefined;
  store: TrainingStore;
  send: Send;
  now?: () => Date;
  newId: () => Id;
}

const RETRY_MS = [3_000, 10_000, 30_000, 60_000];

/**
 * One session on this device. A tap changes the state, then the local copy, then the API, in that
 * order, so nothing on screen waits for the network. Writes go out one at a time, oldest first.
 */
export class TrainingController {
  readonly steps: readonly WorkoutStep[];
  private readonly options: TrainingOptions & { now: () => Date };
  private view: SessionView;
  private local: LocalTraining;
  private snapshot: TrainingSnapshot;
  private sessionRevision: number;
  private readonly listeners = new Set<() => void>();
  private stored: Promise<void> = Promise.resolve();
  private running = false;
  private flushing = false;
  /** The API confirmed the end, though the view may still be on its way. */
  private closed = false;
  /** Set after a cursor conflict, until the newer server state arrives. */
  private awaiting = 0;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: TrainingOptions) {
    this.options = { now: () => new Date(), ...options };
    this.view = options.view;
    this.sessionRevision = options.view.session.revision;
    this.steps = flattenWorkout(options.view.session.prescription);
    const server = trainingStateOf(options.view, this.steps);
    this.local = options.local ?? {
      version: 1,
      sessionId: options.view.session.id,
      sequence: 0,
      at: options.view.execution?.updatedAt ?? options.view.session.startedAt,
      execution: server.execution,
      executionRevision: options.view.execution?.revision ?? 0,
      // A first save, so that the API knows when the first block began.
      executionDirty: !options.view.execution && options.view.session.status === 'active',
      sets: {},
      queue: [],
    };
    this.snapshot = { state: server, at: this.options.now().getTime(), sync: 'idle' };
    this.reconcile();
    this.publish({ sync: isSent(this.local) ? 'idle' : 'sending' });
  }

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Starts sending, including what an earlier visit left behind. Returns the stop function. */
  start(): () => void {
    this.running = true;
    void this.flush();
    return () => {
      this.running = false;
      clearTimeout(this.timer);
    };
  }

  private get ended() {
    return this.closed || this.view.session.status !== 'active';
  }

  dispatch(event: TrainingEvent): void {
    const before = this.snapshot.state;
    const now = this.options.now();
    let state = reduceTraining(before, event, { steps: this.steps, sessionId: this.local.sessionId, now });
    if (state === before) return;
    // An ended session has no cursor left to move, but its sets can still be put right.
    if (this.ended || this.snapshot.ending) state = { ...state, execution: before.execution };

    const at = now.toISOString();
    const queue: QueuedWrite[] = [...this.local.queue];
    const add = (write: SetWrite | SessionWrite) => queue.push(write);
    const base = { operationId: this.options.newId(), at };
    const sets = { ...this.local.sets };
    const targetId = targetOf(event, before);
    if (targetId) {
      const change = { ...base, targetId, revision: before.revisions[targetId] ?? 0 };
      if (event.type === 'log') add({ ...change, kind: 'log', ...(event.actual && { actual: event.actual }) });
      if (event.type === 'correct') add({ ...change, kind: 'correct', actual: event.actual });
      if (event.type === 'skip-set') add({ ...change, kind: 'skip' });
      if (event.type === 'undo') add({ ...change, kind: 'undo' });
      sets[targetId] = { revision: state.revisions[targetId]!, result: state.results[targetId] };
    }
    if (event.type === 'pause') add({ ...base, kind: 'pause' });
    if (event.type === 'resume') add({ ...base, kind: 'resume' });
    if (state.execution.stage === 'finished' && before.execution.stage !== 'finished') {
      add({ ...base, operationId: this.options.newId(), kind: 'complete' });
    }

    const moved = state.execution !== before.execution;
    this.local = {
      ...this.local,
      queue,
      sets,
      lastTargetId: state.lastTargetId,
      ...(moved && { execution: state.execution, executionDirty: true, sequence: this.local.sequence + 1, at }),
    };
    this.changed(state);
  }

  /** Finish again after a failed end, or leave without finishing. What was logged is kept. */
  end(kind: 'complete' | 'abandon'): void {
    if (this.ended || this.snapshot.ending) return;
    const write: SessionWrite = { operationId: this.options.newId(), at: this.options.now().toISOString(), kind };
    this.local = { ...this.local, queue: [...this.local.queue, write] };
    this.changed(this.snapshot.state);
  }

  /** The latest answer from the API. Work done here since then stays. */
  refresh(view: SessionView): void {
    if (view === this.view) return;
    this.view = view;
    this.sessionRevision = Math.max(this.sessionRevision, view.session.revision);
    const moved = this.reconcile();
    if (view.execution && view.execution.revision >= this.awaiting) this.awaiting = 0;
    this.persist();
    this.publish(moved ? { problem: { kind: 'moved' } } : {});
    void this.flush();
  }

  /** `mine` sends the athlete's version again, on top of the one that won. */
  resolve(choice: 'mine' | 'theirs'): void {
    const { problem } = this.snapshot;
    if (problem?.kind === 'conflict' && choice === 'mine') {
      const { targetId, writes, mine } = problem;
      const revision = Math.max(problem.currentRevision, this.view.setRevisions[targetId] ?? 0);
      const again = writes.map((write, i) => ({ ...write, operationId: this.options.newId(), revision: revision + i }));
      const head = revision + writes.length;
      this.local = {
        ...this.local,
        queue: [...this.local.queue, ...again],
        sets: { ...this.local.sets, [targetId]: { revision: head, result: mine && { ...mine, revision: head } } },
      };
    }
    this.snapshot = { ...this.snapshot, problem: undefined };
    this.changed(this.merged());
  }

  retry(): void {
    clearTimeout(this.timer);
    void this.flush();
  }

  // --- State -----------------------------------------------------------------------------------

  private changed(state: TrainingState) {
    this.persist();
    this.publish({ state });
    void this.flush();
  }

  private persist() {
    // After leaving, another visit may own the stored copy. An unrecorded answer is only asked for again.
    if (!this.running) return;
    this.stored = this.options.store.save(this.options.subject, this.local);
  }

  private publish(changes: Partial<TrainingSnapshot>) {
    const kinds = this.local.queue.map(({ kind }) => kind);
    const ending = kinds.find((kind) => kind === 'complete' || kind === 'abandon');
    this.snapshot = { ...this.snapshot, ...changes, at: this.options.now().getTime(), ending };
    this.listeners.forEach((listener) => listener());
  }

  /** The API's answer with newer local work on top. The higher revision of each set wins. */
  private merged(): TrainingState {
    const server = trainingStateOf(this.view, this.steps);
    const results = { ...server.results };
    const revisions = { ...server.revisions };
    for (const [targetId, { revision, result }] of Object.entries(this.local.sets)) {
      if (revision <= (revisions[targetId] ?? 0)) continue;
      revisions[targetId] = revision;
      if (result) results[targetId] = result;
      else delete results[targetId];
    }
    const { execution, lastTargetId } = this.local;
    return settleTraining({ execution, results, revisions, lastTargetId }, this.steps);
  }

  /** The later cursor wins. Returns true when that was another device's. */
  private reconcile(): boolean {
    const { execution } = this.view;
    const { executionRevision, executionDirty, executionSave, at } = this.local;
    let moved = false;
    if (execution && execution.revision > executionRevision && !executionSave) {
      const theirs = !executionDirty || execution.updatedAt > at;
      this.local = { ...this.local, executionRevision: execution.revision };
      if (theirs) {
        this.local = { ...this.local, execution: executionInput(execution), executionDirty: false, at: execution.updatedAt };
        moved = executionDirty;
      }
    }
    this.snapshot = { ...this.snapshot, state: this.merged() };
    return moved;
  }

  // --- Sending ---------------------------------------------------------------------------------

  private async flush(): Promise<void> {
    if (this.flushing || !this.running) return;
    this.flushing = true;
    clearTimeout(this.timer);
    try {
      while (this.running) {
        await this.stored;
        const job = this.nextJob();
        if (!job) {
          if (!isSent(this.local)) return;
          if (this.snapshot.sync !== 'idle') this.publish({ sync: 'idle' });
          if (this.ended) await this.options.store.remove(this.options.subject, this.local.sessionId);
          return;
        }
        if (this.snapshot.sync === 'idle') this.publish({ sync: 'sending' });
        if ((await job()) === 'wait') {
          this.publish({ sync: 'waiting' });
          const delay = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)];
          if (this.running) this.timer = setTimeout(() => void this.flush(), delay);
          return;
        }
        this.failures = 0;
      }
    } finally {
      this.flushing = false;
    }
  }

  private nextJob(): (() => Promise<'done' | 'wait'>) | undefined {
    const [write] = this.local.queue;
    const ends = write?.kind === 'complete' || write?.kind === 'abandon';
    if (write) return () => (isSetWrite(write) ? this.sendSet(write) : this.sendSession(write, ends));
    const { executionSave, executionDirty, execution, executionRevision: revision, at } = this.local;
    if (this.ended) {
      // The API refuses a cursor after the end, and nobody needs it.
      if (executionSave || executionDirty) this.local = { ...this.local, executionSave: undefined, executionDirty: false };
      return undefined;
    }
    if (executionSave) return () => this.sendExecution(executionSave);
    if (!executionDirty || this.awaiting > 0) return undefined;
    return () => {
      const save = { operationId: this.options.newId(), at, revision, state: execution };
      this.local = { ...this.local, executionSave: save, executionDirty: false };
      this.persist();
      return this.sendExecution(save);
    };
  }

  private async sendSet(write: SetWrite): Promise<'done' | 'wait'> {
    const { operationId, targetId, revision, at, kind } = write;
    const ref = { sessionId: this.local.sessionId, targetId, revision };
    const outcome = await this.options.send(
      `${kind}:${operationId}`,
      (source, operation) => {
        if (write.kind === 'log') return source.logSet(ref, write.actual, operation, at);
        if (write.kind === 'correct') return source.correctSet(ref, write.actual, operation);
        return write.kind === 'skip' ? source.skipSet(ref, operation) : source.undoSet(ref, operation);
      },
      { operation: { operationId, sessionId: operationId }, reread: 'later' },
    );
    if (!outcome.ok && isUnsettled(outcome.error)) return 'wait';

    const queue = this.local.queue.filter((other) => other !== write);
    if (outcome.ok) {
      const { value } = outcome;
      const superseded = queue.some((other) => isSetWrite(other) && other.targetId === targetId);
      const result = value.status === 'voided' ? undefined : value;
      const sets = superseded ? this.local.sets : { ...this.local.sets, [targetId]: { revision: value.revision, result } };
      this.local = { ...this.local, queue, sets };
      this.persist();
      this.publish({ state: this.merged() });
      return 'done';
    }

    // Later changes to this set were made on top of the refused one, so they go with it.
    const writes = [write, ...queue.filter((other): other is SetWrite => isSetWrite(other) && other.targetId === targetId)];
    const { [targetId]: head, ...sets } = this.local.sets;
    this.local = { ...this.local, queue: queue.filter((other) => !writes.includes(other as SetWrite)), sets };
    this.persist();
    const currentRevision = conflictRevision(outcome.error);
    this.publish({
      state: this.merged(),
      problem:
        currentRevision === undefined
          ? { kind: 'refused', targetId, error: outcome.error }
          : { kind: 'conflict', targetId, mine: head?.result, writes, currentRevision },
    });
    return 'done';
  }

  private async sendExecution(save: QueuedExecution): Promise<'done' | 'wait'> {
    const { operationId, revision, state, at } = save;
    await this.stored;
    const outcome = await this.options.send(
      `execution:${operationId}`,
      (source, operation) => source.saveExecution(this.local.sessionId, revision, state, operation, at),
      { operation: { operationId, sessionId: operationId }, reread: false },
    );
    if (!outcome.ok && isUnsettled(outcome.error)) return 'wait';
    this.local = { ...this.local, executionSave: undefined };
    if (outcome.ok) {
      this.local = { ...this.local, executionRevision: outcome.value.revision };
      this.reconcile();
    } else {
      const currentRevision = conflictRevision(outcome.error);
      if (currentRevision !== undefined) {
        // Compare times once the newer state is here. The reread may already have delivered it.
        this.local = { ...this.local, executionDirty: true };
        if ((this.view.execution?.revision ?? 0) < currentRevision) this.awaiting = currentRevision;
        if (this.reconcile()) this.publish({ problem: { kind: 'moved' } });
        else this.publish({});
      }
    }
    this.persist();
    return 'done';
  }

  private async sendSession(write: SessionWrite, ends: boolean): Promise<'done' | 'wait'> {
    const revision = write.revision ?? this.sessionRevision;
    const sent = { ...write, revision };
    this.local = { ...this.local, queue: this.local.queue.map((other) => (other === write ? sent : other)) };
    this.persist();
    await this.stored;
    const { operationId, at, kind } = sent;
    const { sessionId } = this.local;
    const outcome = await this.options.send(
      `${kind}:${operationId}`,
      (source, operation) => {
        if (kind === 'pause') return source.pauseSession(sessionId, revision, operation, at);
        if (kind === 'resume') return source.resumeSession(sessionId, revision, operation, at);
        if (kind === 'complete') return source.finishSession(sessionId, revision, operation, at);
        return source.leaveSession(sessionId, revision, operation, at);
      },
      { operation: { operationId, sessionId: operationId }, reread: ends },
    );
    if (!outcome.ok && isUnsettled(outcome.error)) return 'wait';
    const currentRevision = outcome.ok ? undefined : conflictRevision(outcome.error);
    if (currentRevision !== undefined) {
      // The wish to pause or end does not depend on what else changed, so ask again.
      this.sessionRevision = currentRevision;
      const again = { ...write, operationId: this.options.newId(), revision: currentRevision };
      this.local = { ...this.local, queue: this.local.queue.map((other) => (other === sent ? again : other)) };
      this.persist();
      return 'done';
    }
    this.local = { ...this.local, queue: this.local.queue.filter((other) => other !== sent) };
    if (outcome.ok) this.sessionRevision = Math.max(this.sessionRevision, revision + 1);
    if (outcome.ok && ends) this.closed = true;
    this.persist();
    this.publish(outcome.ok || !ends ? {} : { problem: { kind: 'refused', error: outcome.error } });
    return 'done';
  }
}

function targetOf(event: TrainingEvent, { execution }: TrainingState): Id | undefined {
  const current = execution.stage === 'finished' ? undefined : execution.position.targetId;
  if (event.type === 'log' || event.type === 'skip-set') return event.targetId ?? current;
  return event.type === 'correct' || event.type === 'undo' ? event.targetId : undefined;
}

/** An expired sign-in is not an answer either: the write waits for the athlete to come back. */
const isUnsettled = (error: unknown) =>
  isRetryable(error) || (error instanceof ApiError && error.failure.kind === 'unauthenticated');

const conflictRevision = (error: unknown) =>
  error instanceof ApiError && error.failure.kind === 'revision-conflict' ? error.failure.currentRevision : undefined;
