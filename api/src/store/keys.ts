import { ExerciseIdSchema, IdSchema, InstantSchema, LocalDateSchema, RevisionSchema } from '@spark/domain';
import type { ExerciseId, Id, Instant, LocalDate } from '@spark/domain';
import { z } from 'zod';
import type { ItemKey } from './table';

declare const sortKey: unique symbol;
/** A sort key within the caller's own partition. Built only here, so no caller can pass a partition. */
export type SortKey = string & { readonly [sortKey]: true };

export interface KeyRange {
  readonly from: SortKey;
  readonly to: SortKey;
}

/** Sorts after every character an ID, date or instant may contain. */
const END = '~';
const key = (...parts: string[]) => parts.join('#') as SortKey;
const prefix = (...parts: string[]): KeyRange => ({ from: key(...parts, ''), to: key(...parts, END) });

const id = (value: Id) => IdSchema.parse(value);
const date = (value: LocalDate) => LocalDateSchema.parse(value);
const instant = (value: Instant) => InstantSchema.parse(value);
/** Zero-padded so that revision 10 sorts after 9. */
const revision = (value: number) => String(RevisionSchema.max(999_999).parse(value)).padStart(6, '0');

export const keys = {
  profile: () => key('PROFILE'),
  phase: (phaseId: Id) => key('PHASE', id(phaseId)),
  /** By effective date. The phase is part of the key because occurrence IDs are unique only within one. */
  day: (localDate: LocalDate, phaseId: Id, occurrenceId: Id) => key('DAY', date(localDate), id(phaseId), id(occurrenceId)),
  session: (sessionId: Id) => key('SESSION', id(sessionId)),
  /** Marks an unfinished session. Deleted when the session ends. */
  active: (sessionId: Id) => key('ACTIVE', id(sessionId)),
  execution: (sessionId: Id) => key('EXEC', id(sessionId)),
  /** The latest revision of one set. `setResult` keeps every revision. */
  currentResult: (sessionId: Id, resultId: Id) => key('RESULT', id(sessionId), id(resultId)),
  setResult: (sessionId: Id, resultId: Id, resultRevision: number) =>
    key('SET', id(sessionId), id(resultId), revision(resultRevision)),
  metric: (kind: Id, time: Instant) => key('METRIC', id(kind), instant(time)),
  /**
   * Clients choose operation IDs, so each MCP key or delegated client has a namespace of its own and can
   * never take an ID that the athlete's app uses. An ID contains no `#`, so neither reaches the other.
   */
  operation: (operationId: Id, delegate?: Id) => (delegate === undefined ? key('OP', id(operationId)) : key('OP', id(delegate), id(operationId))),
  /** One MCP key's label, scopes and dates. Its hash is in the lookup item. */
  mcpKey: (keyId: Id) => key('MCPKEY', id(keyId)),
  /** Rewritten by every new MCP key, so that the limit holds when two are made at once. */
  mcpKeyGuard: () => key('MCPKEYS'),
};

export const ranges = {
  profile: (): KeyRange => ({ from: keys.profile(), to: keys.profile() }),
  phases: () => prefix('PHASE'),
  days: () => prefix('DAY'),
  /** Both dates inclusive. */
  daysBetween: (from: LocalDate, to: LocalDate): KeyRange => ({
    from: key('DAY', date(from), ''),
    to: key('DAY', date(to), END),
  }),
  sessions: () => prefix('SESSION'),
  active: () => prefix('ACTIVE'),
  /** The latest revision of every set in one session. */
  sessionResults: (sessionId: Id) => prefix('RESULT', id(sessionId)),
  sets: () => prefix('SET'),
  /** Every revision of every set in one session. */
  sessionSets: (sessionId: Id) => prefix('SET', id(sessionId)),
  metrics: () => prefix('METRIC'),
  metricsOf: (kind: Id) => prefix('METRIC', id(kind)),
  mcpKeys: () => prefix('MCPKEY'),
};

/** Everything except idempotency records and MCP keys. New record types are exported without being listed here. */
export const EXPORT_RANGES: readonly KeyRange[] = [
  { from: ' ' as SortKey, to: 'MCPKEY' as SortKey },
  { from: 'MCPKEY~' as SortKey, to: 'OP' as SortKey },
  { from: 'OP$' as SortKey, to: END as SortKey },
];

/** Where a set revision appears in its exercise's history. */
export interface HistoryPosition {
  exercise: ExerciseId;
  /** When the set was performed. */
  at: Instant;
  sessionId: Id;
  resultId: Id;
  revision: number;
}

/** Where a session appears in the timeline. */
export interface TimelinePosition {
  at: Instant;
  sessionId: Id;
}

export const partitionOf = (subject: Id) => `USER#${id(subject)}`;

/** The only item outside an athlete's partition. It leads from a presented MCP key to its owner. */
export const lookupKey = (keyId: Id): ItemKey => ({ pk: `MCPKEY#${id(keyId)}`, sk: 'LOOKUP' });
export const KeyLookupSchema = z.strictObject({ subject: IdSchema, secretHash: z.string().regex(/^[0-9a-f]{64}$/) });
export type KeyLookup = z.infer<typeof KeyLookupSchema>;

export const historyPartition = (partition: string, exercise: ExerciseId) =>
  `${partition}#EX#${ExerciseIdSchema.parse(exercise)}`;

/** Set IDs repeat across sessions, so the session and revision keep each entry distinct. */
export const historySort = (position: HistoryPosition) =>
  key(instant(position.at), id(position.sessionId), id(position.resultId), revision(position.revision));

export const timelinePartition = (partition: string) => `${partition}#SESSIONS`;
export const timelineSort = (position: TimelinePosition) => key(instant(position.at), id(position.sessionId));

/** Bounds for both indexes. */
export const historyRange = (from?: Instant, to?: Instant): KeyRange => ({
  from: (from ? instant(from) : ' ') as SortKey,
  to: `${to ? instant(to) : ''}${END}` as SortKey,
});
