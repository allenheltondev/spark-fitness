import { createHash } from 'node:crypto';
import { SCHEMA_VERSION } from '@spark/domain';
import type { ExerciseId, Id, Instant } from '@spark/domain';
import { z } from 'zod';
import { actorOf, type Principal } from '../auth/principal';
import { invalid, OperationConflictError, RevisionConflictError } from '../errors';
import {
  EXPORT_RANGES,
  historyPartition,
  historyRange,
  historySort,
  timelinePartition,
  timelineSort,
  keys,
  partitionOf,
  lookupKey,
  type HistoryPosition,
  type KeyLookup,
  type TimelinePosition,
  type KeyRange,
  type SortKey,
} from './keys';
import { parseStored } from './stored';
import {
  ConditionFailedError,
  MAX_TRANSACTION_WRITES,
  type Table,
  type TableItem,
  type TableQuery,
  type TableWrite,
} from './table';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
const SCAN_PAGE_SIZE = 500;
/** Long enough for a phone to come back online. After it, stale revisions still stop a double write. */
export const OPERATION_TTL_DAYS = 90;

export interface StoredRecord<T = unknown> {
  key: SortKey;
  type: string;
  revision: number;
  data: T;
}

export interface NewRecord<T = unknown> {
  key: SortKey;
  /** Such as `profile` or `set`. Appears in exports. */
  type: string;
  data: T;
  /** Adds the record to exercise history. */
  history?: HistoryPosition;
  /** Adds the record to the session timeline. A record can be in one index only. */
  timeline?: TimelinePosition;
  /** DynamoDB removes the record some time after this, in epoch seconds. Readers must check the date themselves. */
  expiresAt?: number;
}

export interface PageOptions {
  /** 1-100. Defaults to 25. */
  limit?: number;
  cursor?: string;
  descending?: boolean;
}

export interface Page<T> {
  items: StoredRecord<T>[];
  /** Absent on the last page. Works only for the same athlete and query. */
  nextCursor?: string;
}

/** Writes queued here commit together, or not at all. */
export interface TenantTransaction {
  /**
   * Replace a record last read at `expectedRevision`, or create it with 0. It is stored at
   * `expectedRevision + 1`, which must match `data.revision` when the payload has one.
   */
  put(record: NewRecord, expectedRevision: number): void;
  /** Add a record that never changes, such as one revision of a set result. Uses `data.revision`. */
  append(record: NewRecord): void;
  delete(key: SortKey, expectedRevision: number): void;
  /** Lets the authenticator find an MCP key by its ID alone. The owner is always this athlete. */
  addKeyLookup(keyId: Id, secretHash: string, expiresAt: number): void;
  /** Fails the transaction if it is absent. Check `hasKeyLookup` first, which also says whose it is. */
  deleteKeyLookup(keyId: Id): void;
}

export interface AthleteExport {
  schemaVersion: typeof SCHEMA_VERSION;
  exportedAt: Instant;
  records: StoredRecord[];
}

/** One athlete's records. The partition comes from the principal and no method accepts another. */
export interface TenantStore {
  getItem<S extends z.ZodType>(key: SortKey, schema: S): Promise<StoredRecord<z.output<S>> | undefined>;
  /** Write one record outside an operation. Mutations a client may retry belong in `withIdempotency`. */
  putItem(record: NewRecord, expectedRevision: number): Promise<void>;
  /** Pages through `ranges.*`. */
  queryByPrefix<S extends z.ZodType>(range: KeyRange, schema: S, options?: PageOptions): Promise<Page<z.output<S>>>;
  /** Every record in a range, read page by page. For ranges bounded by one athlete's training. */
  readAll<S extends z.ZodType>(range: KeyRange, schema: S): Promise<StoredRecord<z.output<S>>[]>;
  /** Records with a `history` position for one exercise variant, by performance time. Eventually consistent. */
  queryHistory<S extends z.ZodType>(
    exercise: ExerciseId,
    schema: S,
    options?: PageOptions & { from?: Instant; to?: Instant },
  ): Promise<Page<z.output<S>>>;
  /** Records with a `timeline` position. Eventually consistent. */
  queryTimeline<S extends z.ZodType>(
    schema: S,
    options?: PageOptions & { from?: Instant; to?: Instant },
  ): Promise<Page<z.output<S>>>;
  /**
   * Run a mutation once per `operationId` of this client. The queued writes and the returned result commit
   * together, so a retry returns that result. Reusing the ID for another payload is a conflict.
   * `payload` must identify the whole request, including the action name and expected revision.
   * `run` can execute more than once and must have no other side effects. Its result must be JSON.
   */
  withIdempotency<T>(operationId: Id, payload: unknown, run: (tx: TenantTransaction) => T | Promise<T>): Promise<T>;
  /**
   * Commit a change that the server makes by itself and that is harmless to repeat. It has no operation
   * ID, so nothing a client wrote can stand in its way. Never invent an ID for `withIdempotency` instead.
   */
  transact(run: (tx: TenantTransaction) => void): Promise<void>;
  /** Whether an MCP key's lookup exists and leads to this athlete. */
  hasKeyLookup(keyId: Id): Promise<boolean>;
  /** Every record, all pages. Not a snapshot: concurrent writes may or may not appear. */
  exportAll(): Promise<AthleteExport>;
}

const OperationSchema = z.object({ payloadHash: z.string(), result: z.unknown() });
const CursorSchema = z.strictObject({ v: z.literal(1), q: z.string(), sk: z.string(), h: z.string().optional() });

export function createTenantStore(
  table: Table,
  principal: Principal,
  options: { now?: () => Date } = {},
): TenantStore {
  const pk = partitionOf(principal.subject);
  const now = options.now ?? (() => new Date());
  const delegate = actorOf(principal) === 'athlete' ? undefined : principal.clientId;

  const revisionOf = async (sk: string) => (await table.get({ pk, sk }))?.revision ?? 0;

  /** Turns a failed condition into the revision the caller should reread. */
  async function commit(writes: readonly TableWrite[]): Promise<void> {
    try {
      await table.write(writes);
    } catch (error) {
      if (!(error instanceof ConditionFailedError)) throw error;
      const failed = writes[error.failed[0] ?? 0]!;
      throw new RevisionConflictError(await revisionOf(failed.type === 'put' ? failed.item.sk : failed.key.sk));
    }
  }

  function transaction(): { tx: TenantTransaction; writes: TableWrite[] } {
    const writes: TableWrite[] = [];
    const tx: TenantTransaction = {
      put: (record, expectedRevision) => void writes.push(putWrite(pk, record, expectedRevision)),
      append: (record) => void writes.push(appendWrite(pk, record)),
      delete: (sk, revision) => void writes.push({ type: 'delete', key: { pk, sk }, condition: { state: 'revision', revision } }),
      addKeyLookup: (keyId, secretHash, expiresAt) => {
        const data: KeyLookup = { subject: principal.subject, secretHash };
        writes.push({ type: 'put', item: { ...lookupKey(keyId), type: 'mcp-key-lookup', revision: 1, data, expiresAt }, condition: { state: 'absent' } });
      },
      deleteKeyLookup: (keyId) => void writes.push({ type: 'delete', key: lookupKey(keyId), condition: { state: 'revision', revision: 1 } }),
    };
    return { tx, writes };
  }

  async function page<S extends z.ZodType>(
    query: Pick<TableQuery, 'index' | 'pk' | 'from' | 'to'>,
    schema: S,
    { limit = DEFAULT_PAGE_SIZE, cursor, descending = false }: PageOptions,
  ): Promise<Page<z.output<S>>> {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
      throw invalid('limit', 'page_size', 'The page size is out of range', `Use a whole number from 1 to ${MAX_PAGE_SIZE}`);
    }
    const scope = digest([query.index ?? '', query.pk, query.from, query.to, descending]);
    const after = cursor === undefined ? undefined : readCursor(cursor, scope, query);
    // One extra item shows whether another page exists without returning an empty one.
    const { items, more } = await table.query({ ...query, limit: limit + 1, descending, ...(after && { after }) });
    const shown = items.slice(0, limit);
    const last = shown.at(-1);
    return {
      items: shown.map((item) => toRecord(item, schema)),
      ...(last && (more || items.length > limit) && { nextCursor: writeCursor(scope, last, query.index) }),
    };
  }

  async function scan<S extends z.ZodType>(range: KeyRange, schema: S): Promise<StoredRecord<z.output<S>>[]> {
    const records: StoredRecord<z.output<S>>[] = [];
    let after: TableQuery['after'];
    for (;;) {
      const { items, more } = await table.query({ pk, ...range, limit: SCAN_PAGE_SIZE, ...(after && { after }) });
      records.push(...items.map((item) => toRecord(item, schema)));
      const last = items.at(-1);
      if (!more || !last) return records;
      after = { sk: last.sk };
    }
  }

  const store: TenantStore = {
    async getItem(key, schema) {
      const item = await table.get({ pk, sk: key });
      return item && toRecord(item, schema);
    },

    async putItem(record, expectedRevision) {
      await commit([putWrite(pk, record, expectedRevision)]);
    },

    queryByPrefix: (range, schema, options = {}) => page({ pk, ...range }, schema, options),

    queryHistory: (exercise, schema, { from, to, ...options } = {}) =>
      page({ index: 'gsi1', pk: historyPartition(pk, exercise), ...historyRange(from, to) }, schema, options),

    readAll: scan,

    queryTimeline: (schema, { from, to, ...options } = {}) =>
      page({ index: 'gsi1', pk: timelinePartition(pk), ...historyRange(from, to) }, schema, options),

    async withIdempotency<T>(operationId: Id, payload: unknown, run: (tx: TenantTransaction) => T | Promise<T>) {
      const key = keys.operation(operationId, delegate);
      const payloadHash = digest(payload);
      const replay = async (): Promise<{ result: T } | undefined> => {
        const stored = await store.getItem(key, OperationSchema);
        if (!stored) return undefined;
        if (stored.data.payloadHash !== payloadHash) throw new OperationConflictError();
        return { result: stored.data.result as T };
      };

      const earlier = await replay();
      if (earlier) return earlier.result;
      try {
        const { tx, writes } = transaction();
        const result = await run(tx);
        if (writes.length >= MAX_TRANSACTION_WRITES) {
          throw new Error(`One operation can write at most ${MAX_TRANSACTION_WRITES - 1} records`);
        }
        const operation: TableItem = {
          pk,
          sk: key,
          type: 'operation',
          revision: 1,
          data: { payloadHash, result },
          expiresAt: Math.floor(now().getTime() / 1000) + OPERATION_TTL_DAYS * 86_400,
        };
        await commit([{ type: 'put', item: operation, condition: { state: 'absent' } }, ...writes]);
        return result;
      } catch (error) {
        // A concurrent delivery of the same operation may have won. Then its result is the answer.
        const winner = error instanceof RevisionConflictError ? await replay() : undefined;
        if (winner) return winner.result;
        throw error;
      }
    },

    async transact(run) {
      const { tx, writes } = transaction();
      run(tx);
      if (writes.length > 0) await commit(writes);
    },

    async hasKeyLookup(keyId) {
      // Only the owner matters here: a lookup that is damaged otherwise must still be deletable.
      const data = (await table.get(lookupKey(keyId)))?.data as Partial<KeyLookup> | null | undefined;
      return data?.subject === principal.subject;
    },

    async exportAll() {
      const records: StoredRecord[] = [];
      for (const range of EXPORT_RANGES) records.push(...(await scan(range, z.unknown())));
      return { schemaVersion: SCHEMA_VERSION, exportedAt: now().toISOString(), records };
    },
  };
  return store;
}

function putWrite(pk: string, record: NewRecord, expectedRevision: number): TableWrite {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw new Error('expectedRevision must be 0 or more');
  const revision = expectedRevision + 1;
  if ((payloadRevision(record.data) ?? revision) !== revision) {
    throw new Error('data.revision must be expectedRevision + 1');
  }
  return {
    type: 'put',
    item: toItem(pk, record, revision),
    condition: expectedRevision === 0 ? { state: 'absent' } : { state: 'revision', revision: expectedRevision },
  };
}

function appendWrite(pk: string, record: NewRecord): TableWrite {
  return { type: 'put', item: toItem(pk, record, payloadRevision(record.data) ?? 1), condition: { state: 'absent' } };
}

function payloadRevision(data: unknown): number | undefined {
  const revision = (data as { revision?: unknown } | null | undefined)?.revision;
  return typeof revision === 'number' ? revision : undefined;
}

function toItem(pk: string, { key, type, data, history, timeline, expiresAt }: NewRecord, revision: number): TableItem {
  return {
    pk,
    sk: key,
    type,
    revision,
    data,
    ...(history && { gsi1pk: historyPartition(pk, history.exercise), gsi1sk: historySort(history) }),
    ...(timeline && { gsi1pk: timelinePartition(pk), gsi1sk: timelineSort(timeline) }),
    ...(expiresAt !== undefined && { expiresAt }),
  };
}

function toRecord<S extends z.ZodType>({ sk, type, revision, data }: TableItem, schema: S): StoredRecord<z.output<S>> {
  return { key: sk as SortKey, type, revision, data: parseStored(schema, data) };
}

/**
 * A cursor holds only a position. The partition always comes from the principal, so a forged one
 * can reach nothing new. The digest rejects a cursor from another athlete or another query.
 */
function writeCursor(scope: string, item: TableItem, index: TableQuery['index']): string {
  return Buffer.from(JSON.stringify({ v: 1, q: scope, sk: item.sk, ...(index && { h: item.gsi1sk }) })).toString('base64url');
}

function readCursor(cursor: string, scope: string, query: Pick<TableQuery, 'index' | 'from' | 'to'>) {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString());
  } catch {
    decoded = undefined;
  }
  const parsed = CursorSchema.safeParse(decoded);
  const position = parsed.success ? (query.index ? parsed.data.h : parsed.data.sk) : undefined;
  if (!parsed.success || parsed.data.q !== scope || !position || position < query.from || position > query.to) {
    throw invalid('cursor', 'cursor', 'The cursor does not belong to this query', 'Start again without a cursor');
  }
  return { sk: parsed.data.sk, ...(parsed.data.h && { gsi1sk: parsed.data.h }) };
}

/** Key order does not matter, and an undefined field equals a missing one, as in JSON. */
function digest(value: unknown): string {
  const canonical = JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
  return createHash('sha256').update(canonical).digest('base64url');
}
