import { SessionViewSchema, type Id } from '@spark/domain';
import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { isWork, type CachedRead, type Entry, type SessionRecord } from './types';

export interface Commit {
  sessions?: readonly SessionRecord[];
  removeSessions?: readonly Id[];
  add?: readonly Entry[];
  /** Ignored for an entry that is gone, so that a second tab cannot bring back what the first one sent. */
  update?: readonly Entry[];
  /** Operation IDs. */
  remove?: readonly Id[];
  read?: CachedRead;
}

/** One athlete's private data on this device. No method takes an athlete, so none can reach another one's. */
export interface OfflineStore {
  load(): Promise<{ sessions: SessionRecord[]; queue: Entry[] }>;
  /** Whether the queue on disk holds anything the athlete did, whichever tab put it there. */
  hasWork(): Promise<boolean>;
  read(key: string): Promise<CachedRead | undefined>;
  /** All or nothing. */
  commit(changes: Commit): Promise<void>;
  /** Deletes everything. The store cannot be used afterwards. */
  destroy(): Promise<void>;
  close(): void;
}

interface Schema extends DBSchema {
  reads: { key: string; value: CachedRead; indexes: { fetchedAt: string } };
  sessions: { key: string; value: SessionRecord };
  queue: { key: string; value: Entry };
}

/** Enough for a month of previews and calendars. */
const MAX_READS = 40;

/** One database per athlete: clearing an account is one deletion, and no query can cross accounts. */
export const databaseName = (subject: string) => `spark:${subject}`;
export const deleteDatabase = async (subject: string) => {
  if (typeof indexedDB !== 'undefined') await deleteDB(databaseName(subject));
};

export function createIdbStore(subject: string): OfflineStore {
  let opening: Promise<IDBPDatabase<Schema>> | undefined;
  let destroyed = false;
  const open = () => {
    if (destroyed) return Promise.reject(new Error('This store was deleted'));
    const attempt = (opening ??= openDB<Schema>(databaseName(subject), 1, {
      upgrade(db) {
        db.createObjectStore('reads', { keyPath: 'key' }).createIndex('fetchedAt', 'fetchedAt');
        db.createObjectStore('sessions', { keyPath: 'id' });
        db.createObjectStore('queue', { keyPath: 'operationId' });
      },
      // Another tab is signing this athlete out. Holding on would block it.
      blocking: () => close(),
      terminated: () => (opening = undefined),
    }));
    attempt.catch(() => (opening = undefined));
    return attempt;
  };
  const close = () => {
    void opening?.then((db) => db.close()).catch(() => {});
    opening = undefined;
  };

  return {
    async load() {
      const db = await open();
      const [sessions, queue] = await Promise.all([db.getAll('sessions'), db.getAll('queue')]);
      return { sessions: sessions.filter(({ view }) => SessionViewSchema.safeParse(view).success), queue: queue.sort(byOrder) };
    },
    hasWork: async () => (await (await open()).getAll('queue')).some(isWork),
    read: async (key) => (await open()).get('reads', key),
    async commit({ sessions = [], removeSessions = [], add = [], update = [], remove = [], read }) {
      const tx = (await open()).transaction(['reads', 'sessions', 'queue'], 'readwrite');
      const queue = tx.objectStore('queue');
      const work: Promise<unknown>[] = [tx.done];
      for (const session of sessions) work.push(tx.objectStore('sessions').put(session));
      for (const id of removeSessions) work.push(tx.objectStore('sessions').delete(id));
      for (const entry of add) work.push(queue.put(entry));
      for (const entry of update) work.push(queue.getKey(entry.operationId).then((key) => key && queue.put(entry)));
      for (const id of remove) work.push(queue.delete(id));
      if (read) {
        const reads = tx.objectStore('reads');
        work.push(
          reads.put(read).then(async () => {
            const extra = (await reads.count()) - MAX_READS;
            if (extra > 0) for (const key of await reads.index('fetchedAt').getAllKeys(null, extra)) await reads.delete(key);
          }),
        );
      }
      await Promise.all(work);
    },
    async destroy() {
      destroyed = true;
      close();
      await deleteDatabase(subject);
    },
    close,
  };
}

/** Stands in where the browser has no database, as in some private modes. Lasts as long as the page. */
export function createMemoryStore(): OfflineStore {
  const reads = new Map<string, CachedRead>();
  const clear = () => reads.clear();
  return {
    // The engine holds sessions and the queue in memory anyway.
    load: () => Promise.resolve({ sessions: [], queue: [] }),
    hasWork: () => Promise.resolve(false),
    read: (key) => Promise.resolve(reads.get(key)),
    commit({ read }) {
      if (read) reads.set(read.key, read);
      return Promise.resolve();
    },
    destroy: () => Promise.resolve(clear()),
    close: clear,
  };
}

export const createStore = (subject: string): OfflineStore =>
  typeof indexedDB === 'undefined' ? createMemoryStore() : createIdbStore(subject);

export const byOrder = (a: Entry, b: Entry) => a.order - b.order;
