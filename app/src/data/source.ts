import type {
  ActualSet,
  Calendar,
  ExecutionInput,
  ExecutionState,
  Id,
  Instant,
  LocalDate,
  Mood,
  PlannedWorkout,
  SessionView,
  SetResult,
  TodayView,
  WorkoutExceptions,
} from '@spark/domain';
import type { ApiClient, ComparableSets, OccurrenceRef, SessionRecords } from '../api';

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
 * Everything the screens read and write. Screens never call the API directly, so a local cache or
 * write queue can be put underneath by implementing this interface around the API one.
 */
export interface DataSource {
  getToday(): Promise<TodayView>;
  getCalendar(from: LocalDate, to: LocalDate): Promise<Calendar>;
  getWorkout(ref: OccurrenceRef): Promise<PlannedWorkout>;
  getSession(sessionId: Id): Promise<SessionView>;
  /** Returns the session to train: an existing one when the workout was already under way. */
  startWorkout(ref: OccurrenceRef, operation: Operation): Promise<{ sessionId: Id }>;
  /** `at` is when it happened. Pass it for work that may be sent late. */
  finishSession(sessionId: Id, revision: number, operation: Operation, at?: Instant): Promise<void>;
  leaveSession(sessionId: Id, revision: number, operation: Operation, at?: Instant): Promise<void>;
  pauseSession(sessionId: Id, revision: number, operation: Operation, at: Instant): Promise<void>;
  resumeSession(sessionId: Id, revision: number, operation: Operation, at: Instant): Promise<void>;
  /** Null clears it. */
  setMood(sessionId: Id, revision: number, mood: Mood | null, operation: Operation): Promise<void>;
  saveExecution(sessionId: Id, revision: number, state: ExecutionInput, operation: Operation, at: Instant): Promise<ExecutionState>;
  /** The target as performed, unless `actual` says otherwise. */
  logSet(set: SetRef, actual: ActualSet | undefined, operation: Operation, at: Instant): Promise<SetResult>;
  correctSet(set: SetRef, actual: ActualSet, operation: Operation): Promise<SetResult>;
  skipSet(set: SetRef, operation: Operation): Promise<SetResult>;
  undoSet(set: SetRef, operation: Operation): Promise<SetResult>;
  /** The last comparable performance of every set in the session. */
  getComparables(sessionId: Id): Promise<ComparableSets>;
  getExceptions(sessionId: Id): Promise<WorkoutExceptions>;
  getRecords(sessionId: Id): Promise<SessionRecords>;
  moveWorkout(workout: PlannedWorkout, toDate: LocalDate, operation: Operation): Promise<void>;
  setSkipped(workout: PlannedWorkout, skipped: boolean, operation: Operation): Promise<void>;
}

const refOf = ({ phaseId, occurrenceId }: OccurrenceRef): OccurrenceRef => ({ phaseId, occurrenceId });

export function createApiDataSource(api: ApiClient): DataSource {
  return {
    getToday: () => api.getToday(),
    getCalendar: (from, to) => api.getCalendar(from, to),
    getWorkout: (ref) => api.getWorkout(ref),
    getSession: (sessionId) => api.getSession(sessionId),
    async startWorkout(ref, { operationId, sessionId }) {
      const started = await api.startSession({ operationId, expectedRevision: 0, payload: { sessionId, ...refOf(ref) } });
      return { sessionId: started.session.id };
    },
    async finishSession(sessionId, expectedRevision, { operationId }, at) {
      await api.completeSession(sessionId, { operationId, expectedRevision, payload: at ? { at } : {} });
    },
    async leaveSession(sessionId, expectedRevision, { operationId }, at) {
      await api.abandonSession(sessionId, { operationId, expectedRevision, payload: at ? { at } : {} });
    },
    async pauseSession(sessionId, expectedRevision, { operationId }, at) {
      await api.pauseSession(sessionId, { operationId, expectedRevision, payload: { at } });
    },
    async resumeSession(sessionId, expectedRevision, { operationId }, at) {
      await api.resumeSession(sessionId, { operationId, expectedRevision, payload: { at } });
    },
    async setMood(sessionId, expectedRevision, mood, { operationId }) {
      await api.annotateSession(sessionId, { operationId, expectedRevision, payload: { mood } });
    },
    saveExecution: (sessionId, expectedRevision, state, { operationId }, at) =>
      api.saveExecution(sessionId, { operationId, expectedRevision, payload: { state, at } }),
    logSet: ({ sessionId, targetId, revision }, actual, { operationId }, at) =>
      api.logSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: { ...(actual && { actual }), at } }),
    correctSet: ({ sessionId, targetId, revision }, actual, { operationId }) =>
      api.correctSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: { actual } }),
    skipSet: ({ sessionId, targetId, revision }, { operationId }) =>
      api.skipSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: {} }),
    undoSet: ({ sessionId, targetId, revision }, { operationId }) =>
      api.undoSet(sessionId, targetId, { operationId, expectedRevision: revision, payload: {} }),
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
