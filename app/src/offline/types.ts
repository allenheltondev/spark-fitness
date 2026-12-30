import type { ActualSet, BlockStart, ExecutionInput, Id, Instant, Mood, SessionView, SetResult, Workout } from '@spark/domain';

/** What the athlete did, in the terms of the API operation that records it. */
export type Change =
  | { kind: 'start'; phaseId: Id; occurrenceId: Id; snapshot: { phaseRevision: number; prescription: Workout } }
  | { kind: 'log'; targetId: Id; actual?: ActualSet | undefined }
  | { kind: 'correct'; targetId: Id; actual: ActualSet }
  | { kind: 'skip' | 'undo'; targetId: Id }
  /** `milestone`: the first position in a block, which tells the API when the block began. Never merged into a later one. */
  | { kind: 'execution'; state: ExecutionInput; milestone: boolean; blockStarts?: BlockStart[] | undefined }
  | { kind: 'pause' | 'resume' }
  /** Fixed when queued, so that every attempt sends the same. */
  | { kind: 'complete' | 'abandon'; blockStarts?: BlockStart[] | undefined }
  /** `before` is the mood the choice was made on. */
  | { kind: 'mood'; mood: Mood | null; before: Mood | null };

export type SetChange = Extract<Change, { targetId: Id }>;

/** One change waiting for the API. The operation ID never changes between attempts, so sending it twice applies it once. */
export interface Entry {
  operationId: Id;
  /** Replay order for this athlete. */
  order: number;
  sessionId: Id;
  /** When it happened. */
  at: Instant;
  change: Change;
  /** The revision it builds on. Cursor and session changes get theirs when they are first sent. */
  revision?: number | undefined;
  /** Counted before sending. Above zero, the API may already have applied it. */
  attempts: number;
  /** `conflict` and `failed` wait for the athlete, and hold back only what depends on them. */
  status: 'pending' | 'conflict' | 'failed';
  /** For people, such as `Bench press, round 1: 4 reps · 100 lb`. */
  label: string;
  /** Set changes that did not go through: both versions, null when not logged. */
  mine?: SetResult | null | undefined;
  theirs?: SetResult | null | undefined;
  /** Why a failed change was refused. */
  reason?: string | undefined;
}

/** What this device knows about a session that the API may not know yet. */
export interface LocalTraining {
  execution: ExecutionInput;
  /** When the cursor last moved here. */
  at: Instant;
  /** Sets with unsent changes: revision and result, with no result once undone. */
  sets: Record<Id, { revision: number; result?: SetResult | undefined }>;
  lastTargetId?: Id | undefined;
  /** When each block was first reached, as seen here. */
  blockStarts?: readonly BlockStart[] | undefined;
}

export interface SessionRecord {
  id: Id;
  /** The newest answer of the API, set by set. For a session begun offline, the local start. */
  view: SessionView;
  /** When the API last confirmed any of it, or when it began here. */
  knownAt: Instant;
  training?: LocalTraining | undefined;
  /** Each set's revision in the API's last answer to a write from this device. */
  own: Record<Id, number>;
  /** Local IDs of a start that turned out to be this session. */
  formerIds: Id[];
}

export interface CachedRead {
  key: string;
  fetchedAt: Instant;
  data: unknown;
}

export const isSetChange = (change: Change): change is SetChange => 'targetId' in change;
export const targetOf = ({ change }: Entry): Id | undefined => (isSetChange(change) ? change.targetId : undefined);
/** The cursor is a convenience. Everything else is something the athlete did. */
export const isWork = ({ change }: Entry) => change.kind !== 'execution';
