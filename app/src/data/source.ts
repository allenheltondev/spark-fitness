import type {
  ActualSet,
  BlockStart,
  Calendar,
  ExecutionInput,
  ExecutionState,
  Id,
  Instant,
  LocalDate,
  Mood,
  PlannedWorkout,
  Session,
  SessionView,
  SetResult,
  StartSession,
  TodayView,
  WorkoutExceptions,
} from '@spark/domain';
import type { ApiClient, ComparableSets, OccurrenceRef, SessionGhosts, SessionRecords } from '../api';

/** One user action. Keep both IDs for every retry of it, so that a retry cannot apply twice. */
export interface Operation {
  operationId: Id;
  /** Used by `startWorkout` only. */
  sessionId: Id;
}

/** One set, and the revision of it that the change builds on. */
export interface SetRef {
  sessionId: Id;
  targetId: Id;
  revision: number;
}

/**
 * Everything the screens read and write. Screens never call the API directly. `createOfflineSource`
 * puts the cache and the write queue underneath by implementing this around the API's `RemoteSource`.
 */
export interface DataSource {
  getToday(): Promise<TodayView>;
  getCalendar(from: LocalDate, to: LocalDate): Promise<Calendar>;
  getWorkout(ref: OccurrenceRef): Promise<PlannedWorkout>;
  getSession(sessionId: Id): Promise<SessionView>;
  /** Returns the session to train: an existing one when the workout was already under way. */
  startWorkout(workout: PlannedWorkout, operation: Operation): Promise<{ sessionId: Id }>;
  finishSession(sessionId: Id, revision: number, operation: Operation): Promise<unknown>;
  leaveSession(sessionId: Id, revision: number, operation: Operation): Promise<unknown>;
  /** Null clears it. */
  setMood(sessionId: Id, revision: number, mood: Mood | null, operation: Operation): Promise<unknown>;
  /** The last comparable performance of every set in the session. */
  getComparables(sessionId: Id): Promise<ComparableSets>;
  /** The athlete's earlier best run of each block, to race. */
  getGhosts(sessionId: Id): Promise<SessionGhosts>;
  getExceptions(sessionId: Id): Promise<WorkoutExceptions>;
  getRecords(sessionId: Id): Promise<SessionRecords>;
  moveWorkout(workout: PlannedWorkout, toDate: LocalDate, operation: Operation): Promise<void>;
  setSkipped(workout: PlannedWorkout, skipped: boolean, operation: Operation): Promise<void>;
}

/** What only the offline layer calls, because each of these has to go through its queue. `at` is when it happened. */
export interface RemoteSource extends DataSource {
  getWorkoutComparables(ref: OccurrenceRef): Promise<ComparableSets>;
  getWorkoutGhosts(ref: OccurrenceRef): Promise<SessionGhosts>;
  startSession(ref: OccurrenceRef, operation: Operation, start: Pick<StartSession['payload'], 'at' | 'snapshot'>): Promise<Session>;
  finishSession(sessionId: Id, revision: number, operation: Operation, at?: Instant, blockStarts?: BlockStart[]): Promise<Session>;
  leaveSession(sessionId: Id, revision: number, operation: Operation, at?: Instant, blockStarts?: BlockStart[]): Promise<Session>;
  pauseSession(sessionId: Id, revision: number, operation: Operation, at: Instant): Promise<Session>;
  resumeSession(sessionId: Id, revision: number, operation: Operation, at: Instant): Promise<Session>;
  setMood(sessionId: Id, revision: number, mood: Mood | null, operation: Operation): Promise<Session>;
  saveExecution(
    sessionId: Id,
    revision: number,
    state: ExecutionInput,
    operation: Operation,
    at: Instant,
    blockStarts?: BlockStart[],
  ): Promise<ExecutionState>;
  /** The target as performed, unless `actual` says otherwise. */
  logSet(set: SetRef, actual: ActualSet | undefined, operation: Operation, at: Instant): Promise<SetResult>;
  correctSet(set: SetRef, actual: ActualSet, operation: Operation): Promise<SetResult>;
  skipSet(set: SetRef, operation: Operation): Promise<SetResult>;
  undoSet(set: SetRef, operation: Operation): Promise<SetResult>;
}

const refOf = ({ phaseId, occurrenceId }: OccurrenceRef): OccurrenceRef => ({ phaseId, occurrenceId });

export function createApiDataSource(api: ApiClient): RemoteSource {
  const startSession: RemoteSource['startSession'] = async (ref, { operationId, sessionId }, start) =>
    (await api.startSession({ operationId, expectedRevision: 0, payload: { sessionId, ...refOf(ref), ...start } })).session;
  return {
    startSession,
    getToday: () => api.getToday(),
    getCalendar: (from, to) => api.getCalendar(from, to),
    getWorkout: (ref) => api.getWorkout(ref),
    getSession: (sessionId) => api.getSession(sessionId),
    startWorkout: async (workout, operation) => ({ sessionId: (await startSession(workout, operation, {})).id }),
    finishSession: (sessionId, expectedRevision, { operationId }, at, blockStarts) =>
      api.completeSession(sessionId, { operationId, expectedRevision, payload: { ...(at && { at }), ...(blockStarts && { blockStarts }) } }),
    leaveSession: (sessionId, expectedRevision, { operationId }, at, blockStarts) =>
      api.abandonSession(sessionId, { operationId, expectedRevision, payload: { ...(at && { at }), ...(blockStarts && { blockStarts }) } }),
    pauseSession: (sessionId, expectedRevision, { operationId }, at) =>
      api.pauseSession(sessionId, { operationId, expectedRevision, payload: { at } }),
    resumeSession: (sessionId, expectedRevision, { operationId }, at) =>
      api.resumeSession(sessionId, { operationId, expectedRevision, payload: { at } }),
    setMood: (sessionId, expectedRevision, mood, { operationId }) =>
      api.annotateSession(sessionId, { operationId, expectedRevision, payload: { mood } }),
    saveExecution: (sessionId, expectedRevision, state, { operationId }, at, blockStarts) =>
      api.saveExecution(sessionId, { operationId, expectedRevision, payload: { state, at, ...(blockStarts && { blockStarts }) } }),
    logSet: ({ sessionId, targetId, revision }, actual, { operationId }, at) =>
      api.logSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: { ...(actual && { actual }), at } }),
    correctSet: ({ sessionId, targetId, revision }, actual, { operationId }) =>
      api.correctSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: { actual } }),
    skipSet: ({ sessionId, targetId, revision }, { operationId }) =>
      api.skipSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: {} }),
    undoSet: ({ sessionId, targetId, revision }, { operationId }) =>
      api.undoSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: {} }),
    getWorkoutComparables: (ref) => api.getWorkoutComparables(refOf(ref)),
    getWorkoutGhosts: (ref) => api.getWorkoutGhosts(refOf(ref)),
    getGhosts: (sessionId) => api.getSessionGhosts(sessionId),
    getComparables: (sessionId) => api.getSessionComparables(sessionId),
    getExceptions: (sessionId) => api.getWorkoutExceptions(sessionId),
    getRecords: (sessionId) => api.getSessionRecords(sessionId),
    async moveWorkout(workout, toDate, { operationId }) {
      await api.rescheduleWorkout(refOf(workout), { operationId, expectedRevision: workout.phaseRevision, payload: { toDate } });
    },
    async setSkipped(workout, skipped, { operationId }) {
      await api.skipWorkout(refOf(workout), { operationId, expectedRevision: workout.phaseRevision, payload: { skipped } });
    },
  };
}
