import { ConditionFailedError, MAX_TRANSACTION_WRITES, type ItemKey, type Table, type TableItem, type TableQuery } from './table';

const address = ({ pk, sk }: ItemKey) => JSON.stringify([pk, sk]);
/** Round-trips as DynamoDB would: copies in and out, and drops undefined. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type MemoryTable = Table & { clear(): void };

export function createMemoryTable(): MemoryTable {
  const items = new Map<string, TableItem>();
  return {
    clear: () => items.clear(),

    get(key) {
      const item = items.get(address(key));
      return Promise.resolve(item && copy(item));
    },

    write(writes) {
      const keys = writes.map((write) => address(write.type === 'put' ? write.item : write.key));
      if (writes.length === 0 || writes.length > MAX_TRANSACTION_WRITES || new Set(keys).size !== keys.length) {
        return Promise.reject(new Error('A transaction needs 1-100 writes to distinct keys'));
      }
      const failed = writes.flatMap(({ condition }, i) => {
        const current = items.get(keys[i]!);
        const holds = condition.state === 'absent' ? !current : current?.revision === condition.revision;
        return holds ? [] : [i];
      });
      if (failed.length > 0) return Promise.reject(new ConditionFailedError(failed));
      writes.forEach((write, i) => {
        if (write.type === 'put') items.set(keys[i]!, copy(write.item));
        else items.delete(keys[i]!);
      });
      return Promise.resolve();
    },

    query({ index, pk, from, to, limit, descending = false, after }: TableQuery) {
      const sortKey = (item: { sk: string; gsi1sk?: string }) => (index ? (item.gsi1sk ?? '') : item.sk);
      // The index sort key need not be unique, so ties fall back to the table key.
      const order = (a: { sk: string; gsi1sk?: string }, b: { sk: string; gsi1sk?: string }) =>
        (compare(sortKey(a), sortKey(b)) || compare(a.sk, b.sk)) * (descending ? -1 : 1);
      const matches = [...items.values()]
        .filter((item) => (index ? item.gsi1pk : item.pk) === pk && sortKey(item) >= from && sortKey(item) <= to)
        .sort(order)
        .filter((item) => !after || order(item, after) > 0);
      const page = matches.slice(0, limit);
      return Promise.resolve({ items: page.map(copy), more: page.length === limit });
    },
  };
}
