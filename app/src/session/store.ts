import { ExecutionInputSchema, SetResultSchema, type ActualSet, type ExecutionInput, type Id, type Instant, type SetResult } from '@spark/domain';

/** One change waiting for the API. Its operation ID never changes, so sending it twice applies it once. */
export type QueuedWrite = { operationId: Id; at: Instant } & (
  | { kind: 'log'; targetId: Id; revision: number; actual?: ActualSet | undefined }
  | { kind: 'correct'; targetId: Id; revision: number; actual: ActualSet }
  | { kind: 'skip' | 'undo'; targetId: Id; revision: number }
  /** `revision` is the session's, filled in when it is first sent. */
  | { kind: 'pause' | 'resume' | 'complete' | 'abandon'; revision?: number }
);

export interface QueuedExecution {
  operationId: Id;
  at: Instant;
  revision: number;
  state: ExecutionInput;
}

/** What this device knows about a session that the API may not know yet. */
export interface LocalTraining {
  version: 1;
  sessionId: Id;
  /** Counts transitions made here. */
  sequence: number;
  /** When the last one happened. */
  at: Instant;
  execution: ExecutionInput;
  /** The server revision `execution` builds on. */
  executionRevision: number;
  /** `execution` still has to be saved. */
  executionDirty: boolean;
  /** A save without an answer yet. It is repeated as it is before anything newer is sent. */
  executionSave?: QueuedExecution | undefined;
  /** Sets changed here: revision and result, with no result once undone. */
  sets: Record<Id, { revision: number; result?: SetResult | undefined }>;
  lastTargetId?: Id | undefined;
  queue: QueuedWrite[];
}

/**
 * Where training state lives between visits. Asynchronous so that a database can replace it
 * (issue #8). Every key includes the signed-in subject.
 */
export interface TrainingStore {
  load(subject: string, sessionId: Id): Promise<LocalTraining | undefined>;
  save(subject: string, training: LocalTraining): Promise<void>;
  remove(subject: string, sessionId: Id): Promise<void>;
  /** Forgets this athlete's sessions that have nothing left to send. Resolves to how many still do. */
  clearSent(subject: string): Promise<number>;
}

export const isSent = ({ queue, executionSave, executionDirty }: LocalTraining) =>
  queue.length === 0 && !executionSave && !executionDirty;

const prefixOf = (subject: string) => `spark.training.${encodeURIComponent(subject)}/`;

/** `storage` writes finish before the call returns, so a reload right after a tap loses nothing. */
export function createWebTrainingStore(storage: Storage): TrainingStore {
  const read = (key: string): LocalTraining | undefined => {
    try {
      const value = JSON.parse(storage.getItem(key) ?? 'null') as LocalTraining | null;
      if (value?.version !== 1 || !Array.isArray(value.queue)) return undefined;
      ExecutionInputSchema.parse(value.execution);
      for (const { result } of Object.values(value.sets)) if (result) SetResultSchema.parse(result);
      return value;
    } catch {
      return undefined;
    }
  };
  // Storage may be full or blocked. Training goes on from memory and the API still gets every write.
  const attempt = (action: () => void) => {
    try {
      action();
    } catch (error) {
      console.warn('Training state is not stored on this device', error instanceof Error ? error.name : '');
    }
    return Promise.resolve();
  };
  return {
    load: (subject, sessionId) => Promise.resolve(read(prefixOf(subject) + sessionId)),
    save: (subject, training) =>
      attempt(() => storage.setItem(prefixOf(subject) + training.sessionId, JSON.stringify(training))),
    remove: (subject, sessionId) => attempt(() => storage.removeItem(prefixOf(subject) + sessionId)),
    async clearSent(subject) {
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((key) => key.startsWith(prefixOf(subject)));
      const unsent = keys.filter((key) => {
        const training = read(key);
        return training && !isSent(training);
      });
      await attempt(() => keys.filter((key) => !unsent.includes(key)).forEach((key) => storage.removeItem(key)));
      return unsent.length;
    },
  };
}
