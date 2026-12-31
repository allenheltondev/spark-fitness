import {
  executionInput,
  flattenWorkout,
  mergeBlockStarts,
  trainingStateOf,
  type ExecutionState,
  type Id,
  type Instant,
  type Session,
  type SessionView,
  type SetResult,
} from '@spark/domain';
import { ApiError } from '../api';
import { isRetryable, type RemoteSource } from '../data';
import { actualOf, newerView, presentSession, sameResult, withResult } from './present';
import { byOrder, type Commit, type OfflineStore } from './store';
import { isSetChange, isWork, targetOf, type CachedRead, type Change, type Entry, type LocalTraining, type SessionRecord } from './types';

export interface SyncStatus {
  /** `waiting`: saved here, to be sent when the API answers again. `sign-in`: the API refused this sign-in. */
  phase: 'idle' | 'sending' | 'waiting' | 'sign-in';
  /** Changes the athlete made that the API has not confirmed. */
  unsent: number;
  /** One per change that needs a decision. */
  problems: readonly Entry[];
  /** Sessions whose cursor another device moved on after the last tap here. */
  moved: readonly Id[];
  /** When the data on screen was fetched, if the API could not be reached since. */
  staleSince?: Instant | undefined;
  /** False when the browser refuses to store anything. */
  stored: boolean;
  /** What earlier visits left here could not be read, so unsent changes may wait that nobody can see. */
  unread: boolean;
}

export type Settled = { status: 'applied' } | { status: 'waiting' } | { status: 'refused'; error: unknown };

export interface EngineOptions {
  remote: RemoteSource;
  store: OfflineStore;
  newId: () => Id;
  now?: () => Date;
  /** False only when a request is sure to fail. */
  isOnline?: () => boolean;
  /** This athlete's token, or null. Tells a refused sign-in from one that cannot be renewed offline. */
  getToken?: () => Promise<string | null>;
  /** Before the first unsent change is stored, and after the last one is gone. Undefined when the store cannot tell. */
  onUnsent?: (unsent: boolean | undefined) => void;
}

const RETRY_MS = [3_000, 10_000, 30_000, 60_000];
/** A phone with one bar may never answer. The operation is then repeated under the same ID. */
const SEND_TIMEOUT_MS = 20_000;
/** Sessions kept for offline use, besides those with unsent work. */
const MAX_SESSIONS = 6;

type Verdict =
  | 'done'
  /** No answer. Nothing else will get one either. */
  | 'offline'
  /** This one failed for now. Others may pass. */
  | 'stalled'
  | 'sign-in'
  | 'stopped';

/**
 * One athlete's sessions and unsent changes on this device. A change updates the screen, then the
 * store, then the API, in that order, so nothing waits for the network. Changes are replayed oldest
 * first from anywhere in the app. See README.md for the reconciliation rules.
 */
export class OfflineEngine {
  private readonly options: Required<EngineOptions>;
  private readonly sessions = new Map<Id, SessionRecord>();
  private queue: Entry[] = [];
  private status: SyncStatus = { phase: 'idle', unsent: 0, problems: [], moved: [], stored: true, unread: false };
  private readonly listeners = new Set<() => void>();
  private readonly appliedListeners = new Set<() => void>();
  private readonly changedListeners = new Set<() => void>();
  private readonly waiters = new Map<Id, (settled: Settled) => void>();
  private loading: Promise<void> | undefined;
  private written: Promise<void> = Promise.resolve();
  private flushing: Promise<void> | undefined;
  private running = false;
  private ended = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: EngineOptions) {
    this.options = {
      now: () => new Date(),
      isOnline: () => typeof navigator === 'undefined' || navigator.onLine,
      getToken: () => Promise.resolve(null),
      onUnsent: () => {},
      ...options,
    };
  }

  readonly getStatus = () => this.status;
  readonly subscribe = (listener: () => void) => subscribeTo(this.listeners, listener);
  /** The API confirmed changes, so its views are worth rereading. */
  readonly onApplied = (listener: () => void) => subscribeTo(this.appliedListeners, listener);
  /** Something changed here, so answers kept from before are out of date. */
  readonly onChanged = (listener: () => void) => subscribeTo(this.changedListeners, listener);

  /** Starts replaying, including what an earlier visit left behind. Returns the stop function. */
  start(): () => void {
    this.running = true;
    void this.flush();
    return () => {
      this.running = false;
      clearTimeout(this.timer);
      void this.written.then(() => !this.running && this.options.store.close());
    };
  }

  /** Resolves once what this device stored has been read. */
  ready(): Promise<void> {
    return (this.loading ??= this.load());
  }

  private async load() {
    let unread = false;
    try {
      const { sessions, queue } = await this.options.store.load();
      for (const session of sessions) this.sessions.set(session.id, session);
      this.queue = [...queue, ...this.queue].sort(byOrder);
    } catch (error) {
      unread = true;
      this.notStored(error);
    }
    // Reading nothing is not the same as finding nothing: the work may still be there.
    this.options.onUnsent(this.queue.some(isWork) || (unread ? undefined : false));
    this.publish({ unread });
  }

  // --- Reading ---------------------------------------------------------------------------------

  /** Follows a session that began here to the one the API already had. */
  resolveId(sessionId: Id): Id {
    if (this.sessions.has(sessionId)) return sessionId;
    return [...this.sessions.values()].find(({ formerIds }) => formerIds.includes(sessionId))?.id ?? sessionId;
  }

  session(sessionId: Id): SessionRecord | undefined {
    return this.sessions.get(this.resolveId(sessionId));
  }

  present(sessionId: Id): SessionView | undefined {
    const record = this.session(sessionId);
    return record && presentSession(record, this.entriesOf(record.id));
  }

  entriesOf(sessionId: Id): readonly Entry[] {
    return this.queue.filter((entry) => entry.sessionId === sessionId);
  }

  /** A session that the API has not heard of. */
  isLocalOnly = (sessionId: Id) => this.entriesOf(this.resolveId(sessionId)).some(({ change }) => change.kind === 'start');

  /** Sessions that an answer asked for at `instant` may not reflect, newest first. It does reflect what the API refused. */
  presentSince(instant: Instant): SessionView[] {
    return [...this.sessions.values()]
      .filter(({ id, knownAt }) => Date.parse(knownAt) > Date.parse(instant) || this.entriesOf(id).some((entry) => isWork(entry) && entry.status === 'pending'))
      .map((record) => presentSession(record, this.entriesOf(record.id)))
      .sort((a, b) => Date.parse(b.session.startedAt) - Date.parse(a.session.startedAt));
  }

  readCached(key: string): Promise<CachedRead | undefined> {
    return this.options.store.read(key).catch(() => undefined);
  }

  /** The API answered a read. */
  keep(read?: CachedRead) {
    if (read) this.write({ read });
    if (this.status.staleSince) this.publish({ staleSince: undefined });
  }

  /** An earlier answer is on screen because the API could not be reached. */
  fellBack(fetchedAt: Instant) {
    if (this.status.staleSince !== fetchedAt) this.publish({ staleSince: fetchedAt });
  }

  /** Takes in an answer of the API that was asked for at `askedAt`. Work done here since then stays. */
  adopt(view: SessionView, askedAt: Instant): SessionRecord {
    const known = this.sessions.get(view.session.id);
    const next: SessionRecord = known
      ? { ...known, view: newerView(known.view, view), knownAt: askedAt > known.knownAt ? askedAt : known.knownAt }
      : { id: view.session.id, view, knownAt: askedAt, own: {}, formerIds: [] };
    return this.put(this.followCursor(next));
  }

  // --- Changing --------------------------------------------------------------------------------

  /** Begins a session here. The API may later answer with the one it already has. */
  begin(session: Session, change: Extract<Change, { kind: 'start' }>, operationId: Id): void {
    const view: SessionView = { session, results: [], setRevisions: {}, execution: null };
    this.sessions.set(session.id, { id: session.id, view, knownAt: session.startedAt, own: {}, formerIds: [] });
    this.add(session.id, [{ change, label: `Start of ${session.prescription.name}`, operationId }], { at: session.startedAt });
  }

  /** Finishes a session, or leaves it unfinished. What was logged is kept either way. */
  end(sessionId: Id, kind: 'complete' | 'abandon', operationId: Id = this.options.newId()): void {
    const session = this.present(sessionId)?.session;
    if (session?.status !== 'active') return;
    const label = `${kind === 'complete' ? 'Finish of' : 'Leaving'} ${session.prescription.name}`;
    const starts = this.session(sessionId)?.training?.blockStarts;
    this.add(sessionId, [{ change: { kind, ...(starts && { blockStarts: [...starts] }) }, label, operationId }]);
  }

  /** Stores changes to a session, with the training state they lead to, and starts sending. */
  add(
    sessionId: Id,
    changes: readonly { change: Change; label: string; revision?: number; operationId?: Id }[],
    { training, at = this.now() }: { training?: LocalTraining; at?: Instant } = {},
  ): void {
    const record = this.session(sessionId);
    if (!record) return;
    const add: Entry[] = [];
    const remove: Entry[] = [];
    let order = Math.max(this.options.now().getTime(), (this.queue.at(-1)?.order ?? 0) + 1);
    for (const { operationId = this.options.newId(), ...rest } of changes) {
      const entry: Entry = { operationId, order: order++, sessionId: record.id, at, attempts: 0, status: 'pending', ...rest };
      remove.push(...this.superseded(entry));
      add.push(entry);
    }
    if (add.some(isWork)) this.options.onUnsent(true);
    this.queue = [...this.queue.filter((entry) => !remove.includes(entry)), ...add];
    const next = training ? { ...record, training } : record;
    this.sessions.set(record.id, next);
    this.write({ sessions: [next], add, remove: remove.map(({ operationId }) => operationId) });
    this.publish();
    this.changedListeners.forEach((listener) => listener());
    void this.flush();
  }

  /** Earlier entries that a new one makes pointless. */
  private superseded({ sessionId, change }: Entry): Entry[] {
    const earlier = this.entriesOf(sessionId);
    if (change.kind === 'execution') {
      // Only the latest position matters. One that was sent may have been applied, so it is repeated as it was.
      return earlier.filter((entry) => entry.change.kind === 'execution' && !entry.change.milestone && entry.attempts === 0);
    }
    // Acting on a set again, with the other version on screen, is a decision about it.
    if (isSetChange(change)) return earlier.filter((entry) => entry.status !== 'pending' && targetOf(entry) === change.targetId);
    return [];
  }

  /** `mine` sends the athlete's version on top of the one that won. `theirs` lets go of it. */
  resolve(operationId: Id, choice: 'mine' | 'theirs'): void {
    const entry = this.queue.find((candidate) => candidate.operationId === operationId);
    const record = entry && this.sessions.get(entry.sessionId);
    if (!entry || !record || entry.status === 'pending') return;
    const { change } = entry;
    if (choice === 'mine' && isSetChange(change) && entry.mine !== undefined) {
      const { targetId } = change;
      const { mine } = entry;
      const revision = record.view.setRevisions[targetId] ?? 0;
      const again: Change =
        mine === null
          ? { kind: 'undo', targetId }
          : mine.status === 'skipped'
            ? { kind: 'skip', targetId }
            : { kind: 'log', targetId, actual: actualOf(mine) };
      const training = record.training ?? localTraining(record.view);
      const head = { revision: revision + 1, ...(mine && { result: { ...mine, revision: revision + 1 } }) };
      this.add(record.id, [{ change: again, label: entry.label, revision }], {
        training: { ...training, sets: { ...training.sets, [targetId]: head } },
        at: mine?.completedAt ?? entry.at,
      });
      return;
    }
    if (choice === 'mine') {
      const again = change.kind === 'mood' ? { ...change, before: record.view.session.mood ?? null } : change;
      this.replace(entry, { ...entry, change: again, status: 'pending', operationId: this.options.newId(), revision: undefined, attempts: 0, reason: undefined });
      void this.flush();
      return;
    }
    // Without its start, the API can never take the rest of the session.
    if (change.kind === 'start') this.drop(record.id);
    else this.finish([entry]);
  }

  dismissMoved(sessionId: Id) {
    this.publish({ moved: this.status.moved.filter((id) => id !== sessionId) });
  }

  private drop(sessionId: Id) {
    const remove = this.entriesOf(sessionId).map(({ operationId }) => operationId);
    this.queue = this.queue.filter((entry) => entry.sessionId !== sessionId);
    this.sessions.delete(sessionId);
    this.write({ removeSessions: [sessionId], remove });
    this.settledQueue();
    this.changedListeners.forEach((listener) => listener());
  }

  // --- Sending ---------------------------------------------------------------------------------

  retry(): void {
    this.failures = 0;
    void this.flush();
  }

  /** Resolves with what became of one change, or `waiting` once it is clear that no answer is coming soon. */
  async settled(operationId: Id, limitMs: number): Promise<Settled> {
    if (!this.queue.some((entry) => entry.operationId === operationId)) return { status: 'applied' };
    const answer = new Promise<Settled>((resolve) => this.waiters.set(operationId, resolve));
    try {
      return await limited(answer, limitMs);
    } catch {
      return { status: 'waiting' };
    } finally {
      this.waiters.delete(operationId);
    }
  }

  /** Tries to send everything, and resolves to the work that is still here. */
  async drain(limitMs: number): Promise<readonly Entry[]> {
    await this.ready();
    this.failures = 0;
    await limited(this.flush(), limitMs).catch(() => {});
    return this.queue.filter(isWork);
  }

  /** Forgets everything about this athlete on this device. */
  async destroy(): Promise<void> {
    this.running = false;
    this.ended = true;
    clearTimeout(this.timer);
    this.queue = [];
    this.sessions.clear();
    this.publish({ moved: [], staleSince: undefined });
    await this.written;
    await this.options.store.destroy();
  }

  flush(): Promise<void> {
    if (!this.running) return Promise.resolve();
    return (this.flushing ??= this.replay().finally(() => {
      this.flushing = undefined;
      // Added after the last look at the queue.
      if (this.status.phase === 'idle' && this.next(new Set())) void this.flush();
    }));
  }

  private async replay(): Promise<void> {
    clearTimeout(this.timer);
    await this.ready();
    const stalled = new Set<string>();
    let applied = false;
    let verdict: Verdict = 'done';
    while (this.running) {
      const entry = this.next(stalled);
      if (!entry) break;
      if (!this.options.isOnline()) {
        verdict = 'offline';
        break;
      }
      // Another try alone is no reason to take a notice away.
      if (this.status.phase === 'idle' || applied) this.publish({ phase: 'sending' });
      verdict = await this.send(entry);
      if (verdict === 'done') {
        applied = true;
        this.failures = 0;
      } else if (verdict === 'stalled') stalled.add(laneOf(entry));
      else break;
    }
    if (!this.running) return;
    const waiting = verdict === 'offline' || stalled.size > 0;
    if (verdict === 'sign-in' || waiting) this.waiters.forEach((resolve) => resolve({ status: 'waiting' }));
    this.publish({ phase: verdict === 'sign-in' ? 'sign-in' : waiting ? 'waiting' : 'idle' });
    if (waiting) {
      const delay = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)];
      this.timer = setTimeout(() => void this.flush(), delay);
    }
    if (applied) this.appliedListeners.forEach((listener) => listener());
  }

  /** The oldest entry that nothing unresolved stands in front of. */
  private next(stalled: ReadonlySet<string>): Entry | undefined {
    const blocked = new Set<string>();
    return this.queue.find((entry) => {
      const lane = laneOf(entry);
      if (blocked.has(lane) || blocked.has(startLane(entry.sessionId))) return false;
      if (entry.status === 'pending' && !stalled.has(lane)) return true;
      blocked.add(lane);
      return false;
    });
  }

  private async send(entry: Entry): Promise<Verdict> {
    const { change } = entry;
    if (change.kind === 'mood' && entry.attempts === 0) {
      // Its revision is the whole session's, which moves for other reasons too. So compare the mood itself.
      const session = this.sessions.get(entry.sessionId)?.view.session;
      if (session && !sameMood(session.mood ?? null, change.before, change.mood)) {
        this.park(entry, 'failed', { reason: 'It was changed on another device, and that choice was kept.' });
        return 'done';
      }
    }
    const sent = { ...entry, revision: entry.revision ?? this.revisionFor(entry), attempts: entry.attempts + 1 };
    this.replace(entry, sent);
    // An attempt that is not on record could later be merged away or changed.
    await this.written;
    let answer: unknown;
    try {
      answer = await limited(this.deliver(sent), SEND_TIMEOUT_MS);
    } catch (error) {
      return this.running ? this.refused(sent, error) : 'stopped';
    }
    if (!this.running) return 'stopped';
    await this.accept(sent, answer);
    return 'done';
  }

  private revisionFor({ sessionId, change }: Entry): number {
    const view = this.sessions.get(sessionId)?.view;
    if (change.kind === 'start' || !view) return 0;
    return change.kind === 'execution' ? (view.execution?.revision ?? 0) : view.session.revision;
  }

  private deliver({ operationId, sessionId, change, at, revision = 0 }: Entry): Promise<unknown> {
    const { remote } = this.options;
    const operation = { operationId, sessionId };
    const set = (targetId: Id) => ({ sessionId, targetId, revision });
    switch (change.kind) {
      case 'start':
        return remote.startSession({ phaseId: change.phaseId, occurrenceId: change.occurrenceId }, operation, { at, snapshot: change.snapshot });
      case 'log':
        return remote.logSet(set(change.targetId), change.actual, operation, at);
      case 'correct':
        return remote.correctSet(set(change.targetId), change.actual, operation);
      case 'skip':
        return remote.skipSet(set(change.targetId), operation);
      case 'undo':
        return remote.undoSet(set(change.targetId), operation);
      case 'execution':
        return remote.saveExecution(sessionId, revision, change.state, operation, at, change.blockStarts);
      case 'pause':
        return remote.pauseSession(sessionId, revision, operation, at);
      case 'resume':
        return remote.resumeSession(sessionId, revision, operation, at);
      case 'complete':
        return remote.finishSession(sessionId, revision, operation, at, change.blockStarts);
      case 'abandon':
        return remote.leaveSession(sessionId, revision, operation, at, change.blockStarts);
      case 'mood':
        return remote.setMood(sessionId, revision, change.mood, operation);
    }
  }

  /** The API applied it, now or on an earlier attempt. */
  private async accept(entry: Entry, answer: unknown): Promise<void> {
    const { change, sessionId } = entry;
    const record = this.sessions.get(sessionId);
    if (!record) {
      this.finish([entry]);
    } else if (change.kind === 'start') {
      const session = answer as Session;
      if (session.id === sessionId) this.finish([entry], { ...record, view: { ...record.view, session } });
      else await this.moveTo(session, entry, record);
    } else if (isSetChange(change)) {
      const result = answer as SetResult;
      this.settleSet(record, change.targetId, result.revision, [entry], withResult(record.view, result));
    } else if (change.kind === 'execution') {
      const execution = answer as ExecutionState;
      const newest = (record.view.execution?.revision ?? 0) > execution.revision ? record.view.execution : execution;
      this.finish([entry], this.followCursor({ ...record, view: { ...record.view, execution: newest } }, entry));
    } else {
      this.finish([entry], { ...record, view: { ...record.view, session: answer as Session } });
    }
    this.waiters.get(entry.operationId)?.({ status: 'applied' });
  }

  /** Points later changes to a set at the revision that the API just gave or named. */
  private settleSet(record: SessionRecord, targetId: Id, revision: number, done: readonly Entry[], view: SessionView) {
    const later = this.entriesOf(record.id).filter((entry) => targetOf(entry) === targetId && !done.includes(entry) && entry.status === 'pending');
    later.forEach((entry, i) => this.replace(entry, { ...entry, revision: revision + i }));
    this.finish(done, {
      ...record,
      view,
      own: { ...record.own, [targetId]: revision },
      training: record.training && { ...record.training, sets: setOverlay(record.training.sets, targetId, later.length, revision) },
    });
  }

  /** The workout was already under way as another session, so everything recorded here belongs to that one. */
  private async moveTo(session: Session, start: Entry, from: SessionRecord): Promise<void> {
    const known = this.sessions.get(session.id);
    const own = ({ revision, result }: { revision: number; result?: SetResult | undefined }) => ({
      revision,
      ...(result && { result: { ...result, sessionId: session.id } }),
    });
    const blockStarts = mergeBlockStarts(known?.training?.blockStarts, from.training?.blockStarts);
    const training = from.training && {
      ...from.training,
      ...(blockStarts.length > 0 && { blockStarts }),
      sets: {
        ...known?.training?.sets,
        ...Object.fromEntries(Object.entries(from.training.sets).map(([targetId, set]) => [targetId, own(set)])),
      },
    };
    const to: SessionRecord = {
      id: session.id,
      view: known ? newerView(known.view, { ...known.view, session }) : { session, results: [], setRevisions: {}, execution: null },
      knownAt: this.now(),
      own: known?.own ?? {},
      training: training ?? known?.training,
      formerIds: [...(known?.formerIds ?? []), ...from.formerIds, from.id],
    };
    const moved = this.entriesOf(from.id).filter((entry) => entry !== start).map((entry) => ({ ...entry, sessionId: session.id }));
    this.queue = [...this.queue.filter((entry) => entry.sessionId !== from.id), ...moved].sort(byOrder);
    this.sessions.delete(from.id);
    this.sessions.set(to.id, to);
    this.write({ sessions: [to], removeSessions: [from.id], update: moved, remove: [start.operationId] });
    this.settledQueue();
    await this.reread(to.id).catch(() => undefined);
  }

  private async refused(entry: Entry, error: unknown): Promise<Verdict> {
    const failure = error instanceof ApiError ? error.failure : undefined;
    if (error instanceof TimeoutError || failure?.kind === 'network') return 'offline';
    if (isRetryable(error)) return 'stalled';
    if (failure?.kind === 'unauthenticated') {
      // No token also means unauthenticated, and offline an expired one cannot be renewed.
      return (await this.options.getToken()) ? 'sign-in' : 'offline';
    }
    if (failure?.kind === 'revision-conflict') return this.conflict(entry, failure.currentRevision);

    const ended = failure?.kind === 'invalid' && failure.issues.some(({ code }) => code === 'session_ended');
    const { kind } = entry.change;
    if (kind === 'execution' || (ended && (kind === 'pause' || kind === 'resume'))) {
      // Bookkeeping for a session that is over. Nobody needs it, so nobody is asked.
      this.finish([entry]);
    } else {
      this.park(entry, 'failed', { theirs: null, reason: reasonOf(error) });
    }
    if (ended) await this.reread(entry.sessionId).catch(() => undefined);
    this.waiters.get(entry.operationId)?.({ status: 'refused', error });
    return 'done';
  }

  /** Nothing was written, because the revision that this change builds on is not the latest. */
  private async conflict(entry: Entry, currentRevision: number): Promise<Verdict> {
    const { change, sessionId } = entry;
    const targetId = targetOf(entry);
    const before = this.sessions.get(sessionId);
    if (targetId && before?.own[targetId] === currentRevision && entry.revision !== currentRevision) {
      // The newest version is this device's own earlier write, so this change was made on top of it.
      const lane = this.entriesOf(sessionId).filter((other) => targetOf(other) === targetId && other.status === 'pending');
      lane.forEach((other, i) => this.replace(other, { ...other, revision: currentRevision + i }));
      return 'done';
    }

    // The save never happened, so it does not stand in the way of a newer cursor.
    if (change.kind === 'execution') this.replace(entry, { ...entry, revision: undefined, attempts: 0 });
    let record: SessionRecord;
    try {
      record = await this.reread(sessionId);
    } catch (error) {
      return error instanceof ApiError && !isRetryable(error) ? this.refused(entry, error) : 'offline';
    }
    if (!this.running) return 'stopped';
    if (change.kind === 'start') {
      this.finish([entry]);
    } else if (targetId) {
      const theirs = record.view.results.find((result) => result.targetId === targetId) ?? null;
      const mine = record.training?.sets[targetId]?.result ?? null;
      const revision = record.view.setRevisions[targetId] ?? 0;
      const lane = this.entriesOf(sessionId).filter((other) => targetOf(other) === targetId && other.status === 'pending');
      if (sameResult(mine, theirs)) this.settleSet(record, targetId, revision, lane, record.view);
      else this.park(entry, 'conflict', { theirs });
    } else if (change.kind !== 'execution') {
      // The wish to pause or end does not depend on what else changed, so ask again. `send` checks a mood.
      this.replace(entry, { ...entry, revision: undefined, attempts: 0 });
    }
    return 'done';
  }

  private async reread(sessionId: Id): Promise<SessionRecord> {
    const askedAt = this.now();
    const view = await limited(this.options.remote.getSession(sessionId), SEND_TIMEOUT_MS);
    return this.adopt(view, askedAt);
  }

  /** The later cursor wins. */
  private followCursor(record: SessionRecord, except?: Entry): SessionRecord {
    const { training, view } = record;
    if (!training || !view.execution) return record;
    const unsent = this.entriesOf(record.id).filter((entry) => entry.change.kind === 'execution' && entry.operationId !== except?.operationId);
    // An unanswered save may be the very one in this view.
    if (unsent.some(({ attempts }) => attempts > 0)) return record;
    const theirs = executionInput(view.execution);
    if (unsent.length > 0) {
      if (Date.parse(view.execution.updatedAt) <= Date.parse(training.at)) return record;
      this.finish(unsent);
      this.publish({ moved: [...new Set([...this.status.moved, record.id])] });
    } else if (JSON.stringify(theirs) === JSON.stringify(training.execution) || Date.parse(view.execution.updatedAt) < Date.parse(training.at)) {
      return record;
    }
    return { ...record, training: { ...training, execution: theirs, at: view.execution.updatedAt } };
  }

  /** Sets a refused change aside. The screen goes back to the API's version, and the athlete decides. */
  private park(entry: Entry, status: 'conflict' | 'failed', details: Pick<Entry, 'theirs' | 'reason'>) {
    const record = this.sessions.get(entry.sessionId);
    const targetId = targetOf(entry);
    if (!record || !targetId) {
      this.replace(entry, { ...entry, status, reason: details.reason });
      return;
    }
    // Later changes to this set were made on top of the refused one, so `mine` holds them all.
    const lane = this.entriesOf(record.id).filter((other) => targetOf(other) === targetId && other !== entry && other.status === 'pending');
    const { [targetId]: head, ...sets } = record.training?.sets ?? {};
    const label = lane.at(-1)?.label ?? entry.label;
    const theirs = record.view.results.find((result) => result.targetId === targetId) ?? null;
    this.replace(entry, { ...entry, status, label, mine: head?.result ?? null, theirs, reason: details.reason });
    this.finish(lane, { ...record, training: record.training && { ...record.training, sets } });
  }

  // --- State -----------------------------------------------------------------------------------

  private now = (): Instant => this.options.now().toISOString();

  private replace(entry: Entry, next: Entry) {
    this.queue = this.queue.map((other) => (other.operationId === entry.operationId ? next : other));
    if (next.operationId === entry.operationId) this.write({ update: [next] });
    else this.write({ remove: [entry.operationId], add: [next] });
    this.publish();
  }

  /** Removes entries, and stores the record that goes with it in the same transaction. */
  private finish(entries: readonly Entry[], record?: SessionRecord) {
    const remove = entries.map(({ operationId }) => operationId);
    this.queue = this.queue.filter(({ operationId }) => !remove.includes(operationId));
    if (record) this.sessions.set(record.id, { ...record, knownAt: this.now() });
    this.write({ remove, ...(record && { sessions: [this.sessions.get(record.id)!] }) });
    this.settledQueue();
  }

  private put(record: SessionRecord): SessionRecord {
    this.sessions.set(record.id, record);
    const spare = [...this.sessions.values()]
      .filter(({ id, view }) => view.session.status !== 'active' && this.entriesOf(id).length === 0 && id !== record.id)
      .sort((a, b) => Date.parse(b.knownAt) - Date.parse(a.knownAt))
      .slice(MAX_SESSIONS)
      .map(({ id }) => id);
    for (const id of spare) this.sessions.delete(id);
    this.write({ sessions: [record], removeSessions: spare });
    this.publish();
    return record;
  }

  private settledQueue() {
    if (!this.queue.some(isWork)) void this.written.then(() => this.reportUnsent());
    this.publish();
  }

  /** The store decides, not the queue here: another tab, or a visit whose work could not be read, may have left more. */
  private async reportUnsent() {
    const onDisk = await this.options.store.hasWork().catch(() => undefined);
    if (!this.ended) this.options.onUnsent(this.queue.some(isWork) || onDisk);
  }

  private write(changes: Commit) {
    if (this.ended) return;
    this.written = this.written.then(() => this.options.store.commit(changes)).catch((error: unknown) => this.notStored(error));
  }

  /** Storage may be full or blocked. Training goes on from memory, and the API still gets every change. */
  private notStored(error: unknown) {
    if (this.ended || !this.status.stored) return;
    console.warn('Changes are not stored on this device', error instanceof Error ? error.name : '');
    this.publish({ stored: false });
  }

  private publish(changes: Partial<SyncStatus> = {}) {
    const problems = this.queue.filter(({ status }) => status !== 'pending');
    this.status = { ...this.status, ...changes, unsent: this.queue.filter(isWork).length, problems };
    this.listeners.forEach((listener) => listener());
  }
}

const startLane = (sessionId: Id) => `${sessionId}/start`;

/** Changes in one lane depend on each other. Everything in a session depends on its start. */
function laneOf(entry: Entry): string {
  if (entry.change.kind === 'start') return startLane(entry.sessionId);
  const targetId = targetOf(entry);
  return targetId ? `${entry.sessionId}/set/${targetId}` : `${entry.sessionId}/session`;
}

/** Work done here and still unsent stays on top. Once there is none, the API's version says it all. */
function setOverlay(sets: LocalTraining['sets'], targetId: Id, unsent: number, revision: number): LocalTraining['sets'] {
  const { [targetId]: head, ...others } = sets;
  if (unsent === 0 || !head) return others;
  const latest = revision + unsent;
  return { ...others, [targetId]: { revision: latest, ...(head.result && { result: { ...head.result, revision: latest } }) } };
}

export function localTraining(view: SessionView): LocalTraining {
  const { execution } = trainingStateOf(view, flattenWorkout(view.session.prescription));
  return { execution, at: view.execution?.updatedAt ?? view.session.startedAt, sets: {} };
}

const sameMood = (current: object | null, ...allowed: (object | null)[]) =>
  allowed.some((mood) => JSON.stringify(Object.entries(mood ?? {}).sort()) === JSON.stringify(Object.entries(current ?? {}).sort()));

function reasonOf(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Spark could not accept it.';
  const { failure } = error;
  if (failure.kind === 'invalid') return failure.issues[0]?.message ?? error.message;
  if (failure.kind === 'not-found') return 'It is no longer in your plan.';
  return 'Spark could not accept it.';
}

function subscribeTo(listeners: Set<() => void>, listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export class TimeoutError extends Error {}

export async function limited<T>(work: Promise<T>, limitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError('No answer')), limitMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
