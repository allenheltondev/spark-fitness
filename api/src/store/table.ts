export interface ItemKey {
  pk: string;
  sk: string;
}

/** Attribute names are the physical DynamoDB ones. */
export interface TableItem extends ItemKey {
  type: string;
  revision: number;
  data: unknown;
  /** Exercise history index. */
  gsi1pk?: string;
  gsi1sk?: string;
  /** DynamoDB TTL, in epoch seconds. Deletion is lazy, so never rely on it for correctness. */
  expiresAt?: number;
}

/** `absent` also guards immutable records. */
export type WriteCondition = { state: 'absent' } | { state: 'revision'; revision: number };

export type TableWrite =
  | { type: 'put'; item: TableItem; condition: WriteCondition }
  | { type: 'delete'; key: ItemKey; condition: WriteCondition };

export interface TableQuery {
  index?: 'gsi1';
  pk: string;
  /** Inclusive sort-key bounds. Keys are ASCII, so string order equals DynamoDB byte order. */
  from: string;
  to: string;
  limit: number;
  descending?: boolean;
  /** Resume after this item. `gsi1sk` is needed for index queries. */
  after?: { sk: string; gsi1sk?: string };
}

export interface TablePage {
  items: TableItem[];
  /** False only when nothing is left. As in DynamoDB, true may still lead to an empty page. */
  more: boolean;
}

export const MAX_TRANSACTION_WRITES = 100;

/** One or more conditions failed and nothing was written. `failed` holds indexes into the writes. */
export class ConditionFailedError extends Error {
  override readonly name = 'ConditionFailedError';
  constructor(readonly failed: readonly number[]) {
    super('A write condition failed');
  }
}

/** Storage primitives. Only TenantStore should call these: nothing here knows who is asking. */
export interface Table {
  /** Strongly consistent. */
  get(key: ItemKey): Promise<TableItem | undefined>;
  /** All or nothing. */
  write(writes: readonly TableWrite[]): Promise<void>;
  /** Strongly consistent except on the index. */
  query(query: TableQuery): Promise<TablePage>;
}
