export interface Snapshot<T> {
  data?: T;
  /** The latest read failed. `data` may still hold an earlier answer. */
  error?: unknown;
}

interface Entry {
  snapshot: Snapshot<unknown>;
  listeners: Set<() => void>;
  load?: () => Promise<unknown>;
  /** Only the newest request may write its answer. */
  latest: number;
  /** The answer cannot change while the app is open. */
  fixed?: boolean;
}

const EMPTY: Snapshot<never> = {};

/** Stale-while-revalidate reads by key, for one athlete. */
export function createQueryCache() {
  const entries = new Map<string, Entry>();
  const entry = (key: string) => {
    let found = entries.get(key);
    if (!found) entries.set(key, (found = { snapshot: EMPTY, listeners: new Set(), latest: 0 }));
    return found;
  };
  const publish = (target: Entry, snapshot: Snapshot<unknown>) => {
    target.snapshot = snapshot;
    target.listeners.forEach((listener) => listener());
  };

  async function fetch(key: string, load: () => Promise<unknown>, fixed = false): Promise<void> {
    const target = entry(key);
    if (fixed && target.snapshot.data !== undefined) return;
    target.load = load;
    target.fixed = fixed;
    const request = ++target.latest;
    if (target.snapshot.error !== undefined) {
      publish(target, target.snapshot.data === undefined ? EMPTY : { data: target.snapshot.data });
    }
    try {
      const data = await load();
      if (request === target.latest) publish(target, { data });
    } catch (error) {
      const { data } = target.snapshot;
      if (request === target.latest) publish(target, data === undefined ? { error } : { data, error });
    }
  }

  return {
    fetch,
    read: <T>(key: string) => (entries.get(key)?.snapshot ?? EMPTY) as Snapshot<T>,
    subscribe(key: string, listener: () => void) {
      const target = entry(key);
      target.listeners.add(listener);
      return () => {
        target.listeners.delete(listener);
      };
    },
    /** After a change that is only here yet: views not on screen are read again when they open. */
    forget() {
      for (const [key, { fixed, listeners }] of entries) if (!fixed && listeners.size === 0) entries.delete(key);
    },
    /** After a write: rereads what is on screen, except what is current already, and forgets the rest. */
    async invalidate(isCurrent: (key: string) => boolean = () => false): Promise<void> {
      const reads: Promise<void>[] = [];
      for (const [key, target] of entries) {
        if (target.fixed && target.snapshot.data !== undefined) continue;
        if (target.listeners.size > 0 && target.load) {
          if (!isCurrent(key)) reads.push(fetch(key, target.load, target.fixed));
        } else entries.delete(key);
      }
      await Promise.all(reads);
    },
  };
}
export type QueryCache = ReturnType<typeof createQueryCache>;
