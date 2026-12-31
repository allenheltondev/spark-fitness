import { isDeepStrictEqual } from 'node:util';
import {
  applyActual,
  compareInstants,
  correctResult,
  ExecutionStateSchema,
  findStep,
  flattenWorkout,
  hasErrors,
  isPerformed,
  mergeBlockStarts,
  SCHEMA_VERSION,
  SessionSchema,
  SetResultSchema,
  startSession as snapshotSession,
  validateSessionRecord,
  validateWorkout,
} from '@spark/domain';
import type {
  AnnotateSession,
  BlockStart,
  CorrectSet,
  EndSession,
  ExecutionState,
  LogSet,
  PauseSession,
  SaveExecution,
  Session,
  SetResult,
  SetTarget,
  SkipSet,
  StartedSession,
  StartSession,
  UndoSet,
} from '@spark/domain';
import { z } from 'zod';
import { invalid, NotFoundError, ValidationFailedError } from '../errors';
import { keys } from '../store/keys';
import type { NewRecord, TenantStore, TenantTransaction } from '../store/tenantStore';
import {
  checked,
  occurredAt,
  operate,
  prefixed,
  requireId,
  requireProfile,
  requireRevision,
  type Mutation,
  type ServiceContext,
} from './operations';
import { findDay, putDay, toPlannedWorkout } from './planState';
import { requireSession } from './sessionReads';

export const ActiveSessionSchema = z.strictObject({ schemaVersion: z.literal(SCHEMA_VERSION), sessionId: z.string() });

export function sessionRecord(session: Session): NewRecord {
  const timeline = { at: session.startedAt, sessionId: session.id };
  return { key: keys.session(session.id), type: 'session', data: session, timeline };
}

/**
 * The current result of a set. Only this record is in exercise history, and only while it holds
 * performed work, so a superseded or undone set drops out at once.
 */
export function currentResultRecord(result: SetResult): NewRecord {
  const { sessionId, id: resultId, revision, exercise } = result;
  const position = { exercise, at: result.completedAt ?? result.recordedAt, sessionId, resultId, revision };
  return {
    key: keys.currentResult(sessionId, resultId),
    type: 'result',
    data: result,
    ...(isPerformed(result) && { history: position }),
  };
}

/** The observation itself. Written once per revision and never changed. */
export function observationRecord(result: SetResult): NewRecord {
  return { key: keys.setResult(result.sessionId, result.id, result.revision), type: 'set', data: result };
}

/**
 * Starts a planned workout from a snapshot of its prescription. If the occurrence already has an
 * unfinished session, returns that one instead of creating another.
 */
export function startSession(store: TenantStore, input: StartSession, ctx: ServiceContext): Promise<StartedSession> {
  const { sessionId, phaseId, occurrenceId, snapshot, readiness, mood } = input.payload;
  return operate(store, 'session.start', {}, input, async (tx) => {
    const { timeZone } = await requireProfile(store);
    const existing = await store.getItem(keys.session(sessionId), SessionSchema);
    requireRevision(existing?.revision ?? 0, input.expectedRevision);
    if (existing) throw invalid('payload.sessionId', 'duplicate_id', 'This session already exists', 'Choose a new ID');

    const found = await findDay(store, phaseId, occurrenceId);
    // The coach may have removed the day while the athlete trained offline. The training still counts.
    if (!found && !snapshot) throw new NotFoundError('Unknown workout');
    const linked = found?.day.session;
    if (linked?.status === 'active') return { session: await requireSession(store, linked.id), created: false };
    if (linked?.status === 'completed') {
      throw invalid('payload.occurrenceId', 'already_finished', 'This workout is already finished', 'Correct its session instead');
    }
    if (snapshot) {
      const { issues } = validateWorkout(snapshot.prescription);
      if (hasErrors(issues)) throw new ValidationFailedError(prefixed('payload.snapshot.prescription', issues));
    }

    const planned = found && toPlannedWorkout(found.header, found.day, found.day.date);
    const planChanges = planned?.exceptions.filter(({ type }) => type !== 'skipped') ?? [];
    const session = SessionSchema.parse({
      ...snapshotSession({
        id: sessionId,
        workout: snapshot?.prescription ?? planned!.workout,
        startedAt: occurredAt(input.payload.at, ctx.now),
        timeZone,
        source: { phaseId, occurrenceId, phaseRevision: snapshot?.phaseRevision ?? planned!.phaseRevision },
      }),
      ...(planChanges.length > 0 && { planChanges }),
      ...(readiness && { readiness }),
      ...(mood && { mood }),
    });
    tx.append(sessionRecord(session));
    tx.append({ key: keys.active(sessionId), type: 'active', data: { schemaVersion: SCHEMA_VERSION, sessionId } });
    if (found) {
      const { revision: _, trained: __, ...day } = found.day;
      putDay(tx, found.day, {
        ...day,
        session: { id: sessionId, status: 'active', localDate: session.localDate },
        ...(!isDeepStrictEqual(session.prescription, planned!.workout) && { trained: session.prescription }),
      });
    }
    return { session, created: true };
  });
}

// --- Sets ------------------------------------------------------------------------------------

interface SetContext {
  session: Session;
  target: SetTarget;
  current: SetResult | undefined;
}

/**
 * Sets are independent: each has its own revision, and none touches the session's. Allowed after the
 * session ends, because offline logs and corrections arrive late.
 */
function changeSet(
  store: TenantStore,
  action: string,
  sessionId: string,
  targetId: string,
  input: Mutation<unknown>,
  change: (context: SetContext) => SetResult,
): Promise<SetResult> {
  const ref = { sessionId: requireId(sessionId, 'session'), targetId: requireId(targetId, 'set') };
  return operate(store, action, ref, input, async (tx) => {
    const session = await requireSession(store, sessionId);
    const step = flattenWorkout(session.prescription).find((candidate) => candidate.targetId === targetId);
    if (!step) throw new NotFoundError('The session prescribes no such set');
    const current = (await store.getItem(keys.currentResult(session.id, targetId), SetResultSchema))?.data;
    requireRevision(current?.revision ?? 0, input.expectedRevision);
    const result = checked('payload.actual', () => change({ session, target: step.target, current }));
    if (result === current) return result;
    const { issues } = validateSessionRecord({ session, results: [result] });
    const errors = issues.flatMap(({ path, ...issue }) => {
      const field = /^results\[0\]\.(.*)$/.exec(path)?.[1];
      return field && issue.severity === 'error' ? [{ ...issue, path: `payload.actual.${field}` }] : [];
    });
    if (errors.length > 0) throw new ValidationFailedError(errors);
    tx.append(observationRecord(result));
    tx.put(currentResultRecord(result), result.revision - 1);
    return result;
  });
}

/** "Nailed it" without `actual`, or adjusted numbers starting at the target. Effort stays unknown unless given. */
export function logSetResult(
  store: TenantStore,
  sessionId: string,
  targetId: string,
  input: LogSet,
  ctx: ServiceContext,
): Promise<SetResult> {
  const { actual, at } = input.payload;
  return changeSet(store, 'set.log', sessionId, targetId, input, ({ session, target, current }) =>
    applyActual({
      target,
      sessionId: session.id,
      actual,
      // A repeat log starts over from the target, on top of whatever revision was undone or replaced.
      previous: current && { ...current, status: 'voided' },
      completedAt: occurredAt(at, ctx.now),
      recordedAt: ctx.now.toISOString(),
    }),
  );
}

/** Supersedes a result. Fields not named keep their last value; the earlier revision is kept too. */
export function correctSetResult(
  store: TenantStore,
  sessionId: string,
  targetId: string,
  input: CorrectSet,
  ctx: ServiceContext,
): Promise<SetResult> {
  return changeSet(store, 'set.correct', sessionId, targetId, input, ({ session, target, current }) => {
    if (!current) throw new NotFoundError('This set is not logged yet');
    const recordedAt = ctx.now.toISOString();
    const { actual } = input.payload;
    return applyActual({ target, sessionId: session.id, actual, previous: current, completedAt: recordedAt, recordedAt });
  });
}

/** Deliberately not performed. Different from unlogged, which is unknown. */
export function skipSet(
  store: TenantStore,
  sessionId: string,
  targetId: string,
  input: SkipSet,
  ctx: ServiceContext,
): Promise<SetResult> {
  const { reason } = input.payload;
  return changeSet(store, 'set.skip', sessionId, targetId, input, ({ session, target, current }) =>
    SetResultSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      id: target.id,
      revision: (current?.revision ?? 0) + 1,
      sessionId: session.id,
      targetId: target.id,
      exercise: target.exercise,
      status: 'skipped',
      ...(reason !== undefined && { feedback: reason }),
      recordedAt: ctx.now.toISOString(),
    }),
  );
}

/** Returns the set to unlogged. Undoing twice changes nothing more. */
export function undoSetResult(
  store: TenantStore,
  sessionId: string,
  targetId: string,
  input: UndoSet,
  ctx: ServiceContext,
): Promise<SetResult> {
  return changeSet(store, 'set.undo', sessionId, targetId, input, ({ current }) => {
    if (!current) throw new NotFoundError('This set is not logged yet');
    return current.status === 'voided' ? current : correctResult(current, { status: 'voided' }, ctx.now.toISOString());
  });
}

// --- Execution -------------------------------------------------------------------------------

/**
 * Block starts recorded on the device, kept within the session and the present. One that does not fit
 * is dropped, never refused: timing is bookkeeping and must not hold up a save or a finish.
 */
function reportedStarts(session: Session, starts: readonly BlockStart[] | undefined, now: Date): BlockStart[] {
  const blocks = new Set(session.prescription.blocks.map(({ id }) => id));
  return (starts ?? [])
    .filter(({ blockId }) => blocks.has(blockId))
    .map(({ blockId, startedAt }) => {
      const ms = Math.max(Math.min(Date.parse(startedAt), now.getTime()), Date.parse(session.startedAt));
      return { blockId, startedAt: new Date(ms).toISOString() };
    });
}

/** Saves the cursor and timer for a reload or another device. Credits no work and ends no session. */
export function saveExecutionState(
  store: TenantStore,
  sessionId: string,
  input: SaveExecution,
  ctx: ServiceContext,
): Promise<ExecutionState> {
  return operate(store, 'execution.save', { sessionId: requireId(sessionId, 'session') }, input, async (tx) => {
    const session = await requireSession(store, sessionId);
    const current = (await store.getItem(keys.execution(session.id), ExecutionStateSchema))?.data;
    requireActive(session);
    requireRevision(current?.revision ?? 0, input.expectedRevision);
    const { state } = input.payload;
    const updatedAt = occurredAt(input.payload.at, ctx.now);
    if (state.stage !== 'finished' && !findStep(flattenWorkout(session.prescription), state.position)) {
      throw invalid('payload.state.position', 'unknown_position', 'The session has no such set', 'Use a position from its prescription');
    }
    const starts = mergeBlockStarts(current?.blockStarts, reportedStarts(session, input.payload.blockStarts, ctx.now));
    // The first time the position is worked in a block, if the device did not say when that was.
    const entered = state.stage === 'working' ? [{ blockId: state.position.blockId, startedAt: updatedAt }] : [];
    const next = ExecutionStateSchema.parse({
      ...state,
      schemaVersion: SCHEMA_VERSION,
      sessionId: session.id,
      revision: input.expectedRevision + 1,
      updatedAt,
      blockStarts: mergeBlockStarts(starts, entered),
    });
    tx.put({ key: keys.execution(session.id), type: 'execution', data: next }, input.expectedRevision);
    return next;
  });
}

// --- Session status --------------------------------------------------------------------------

function requireActive(session: Session): void {
  if (session.status !== 'active') {
    throw invalid('sessionId', 'session_ended', `This session is already ${session.status}`, 'Reread the session');
  }
}

/** `settled` recognizes a session already in the wanted state, whatever revision the caller knew. */
function changeSession(
  store: TenantStore,
  action: string,
  sessionId: string,
  input: Mutation<unknown>,
  options: { settled: (session: Session) => boolean; endedToo?: boolean },
  change: (session: Session) => object | Promise<object>,
): Promise<Session> {
  return operate(store, action, { sessionId: requireId(sessionId, 'session') }, input, async (tx) => {
    const session = await requireSession(store, sessionId);
    if (options.settled(session)) return session;
    if (!options.endedToo) requireActive(session);
    requireRevision(session.revision, input.expectedRevision);
    const changes = await change(session);
    const next = checked('payload', () => SessionSchema.parse({ ...session, ...changes, revision: session.revision + 1 }));
    tx.put(sessionRecord(next), session.revision);
    if (session.status === 'active' && next.status !== 'active') await close(store, tx, next);
    return next;
  });
}

/** Frees the athlete's day in the same transaction that ends the session. */
async function close(store: TenantStore, tx: TenantTransaction, session: Session): Promise<void> {
  tx.delete(keys.active(session.id), 1);
  const found = session.source && (await findDay(store, session.source.phaseId, session.source.occurrenceId));
  if (found?.day.session?.id !== session.id) return;
  const { revision: _, ...day } = found.day;
  putDay(tx, found.day, { ...day, session: { ...found.day.session, status: session.status } });
}

const isPaused = (session: Session) => {
  const last = session.pauses?.at(-1);
  return last !== undefined && last.endedAt === undefined;
};

export function pauseSession(store: TenantStore, sessionId: string, input: PauseSession, ctx: ServiceContext): Promise<Session> {
  return changeSession(store, 'session.pause', sessionId, input, { settled: (s) => s.status === 'active' && isPaused(s) }, (session) => {
    const startedAt = occurredAt(input.payload.at, ctx.now);
    requireAfter(startedAt, session.pauses?.at(-1)?.endedAt ?? session.startedAt);
    return { pauses: [...(session.pauses ?? []), { startedAt }] };
  });
}

export function resumeSession(store: TenantStore, sessionId: string, input: PauseSession, ctx: ServiceContext): Promise<Session> {
  return changeSession(store, 'session.resume', sessionId, input, { settled: (s) => s.status === 'active' && !isPaused(s) }, (session) => ({
    pauses: endPause(session, occurredAt(input.payload.at, ctx.now)),
  }));
}

function endPause(session: Session, endedAt: string) {
  if (!isPaused(session)) return session.pauses;
  const last = session.pauses!.at(-1)!;
  requireAfter(endedAt, last.startedAt);
  return [...session.pauses!.slice(0, -1), { ...last, endedAt }];
}

function requireAfter(at: string, earliest: string): void {
  if (compareInstants(at, earliest) < 0) {
    throw invalid('payload.at', 'out_of_order', 'This is earlier than what came before it', `Use ${earliest} or later`);
  }
}

/** Finishes a session. Finishing again returns it unchanged. Unlogged sets stay unknown. */
export const completeSession = (store: TenantStore, sessionId: string, input: EndSession, ctx: ServiceContext) =>
  endSession(store, sessionId, input, ctx, 'completed');

/** "Leave it": ends a session without finishing. What was logged still counts. */
export const abandonSession = (store: TenantStore, sessionId: string, input: EndSession, ctx: ServiceContext) =>
  endSession(store, sessionId, input, ctx, 'abandoned');

function endSession(
  store: TenantStore,
  sessionId: string,
  input: EndSession,
  ctx: ServiceContext,
  status: 'completed' | 'abandoned',
): Promise<Session> {
  const { at, mood, notes } = input.payload;
  return changeSession(store, `session.${status}`, sessionId, input, { settled: (s) => s.status === status }, async (session) => {
    const endedAt = occurredAt(at, ctx.now);
    requireAfter(endedAt, session.startedAt);
    const pauses = endPause(session, endedAt);
    const execution = await store.getItem(keys.execution(session.id), ExecutionStateSchema);
    const blockStarts = mergeBlockStarts(
      session.blockStarts,
      execution?.data.blockStarts,
      reportedStarts(session, input.payload.blockStarts, ctx.now),
    );
    return {
      status,
      endedAt,
      ...(pauses && { pauses }),
      ...(blockStarts.length > 0 && { blockStarts }),
      ...(mood && { mood: { ...session.mood, ...mood } }),
      ...(notes !== undefined && { notes }),
    };
  });
}

/** Optional readiness, mood and notes, at any time. Null clears one. */
export function annotateSession(store: TenantStore, sessionId: string, input: AnnotateSession): Promise<Session> {
  return changeSession(store, 'session.annotate', sessionId, input, { settled: () => false, endedToo: true }, () =>
    Object.fromEntries(Object.entries(input.payload).map(([field, value]) => [field, value ?? undefined])),
  );
}
