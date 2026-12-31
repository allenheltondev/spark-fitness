import type { Id } from '@spark/domain';
import { deleteDatabase } from './store';

/** What an earlier athlete left unsent stays this long. The API forgets operation IDs after 90 days. */
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const KEY = 'spark.accounts';

interface Account {
  usedAt: number;
  /** As of the last time the database could be read. */
  unsent: boolean;
  /** The database could not be read since, so it may hold unsent changes whatever `unsent` says. */
  unread?: boolean;
  /** Signed out with unsent changes, without being asked. */
  interrupted?: boolean;
}

export interface AccountsOptions {
  storage?: Storage;
  now?: () => number;
  remove?: (subject: string) => Promise<void>;
}

/**
 * Which athletes have a database on this device. A session can end without the sign-out dialog, for
 * example when it is revoked. Then unsent work stays in that athlete's own database until they return
 * or it expires, and everything else goes.
 */
export function createAccounts({ storage = localStorage, now = Date.now, remove = deleteDatabase }: AccountsOptions = {}) {
  const read = (): Record<string, Account> => {
    try {
      return (JSON.parse(storage.getItem(KEY) ?? '{}') ?? {}) as Record<string, Account>;
    } catch {
      return {};
    }
  };
  const write = (accounts: Record<string, Account>) => {
    try {
      storage.setItem(KEY, JSON.stringify(accounts));
    } catch {
      // Without a list, only signing out clears this athlete's data.
    }
  };
  const forget = (subject: string) => {
    const { [subject]: _, ...others } = read();
    write(others);
    clearWebStorage(storage, subject);
  };

  return {
    /**
     * Call before the first unsent change is stored, and after the last one is sent. `undefined` means that
     * the database could not be read. That is no evidence of anything, so what was known stays.
     */
    use(subject: string, unsent: boolean | undefined) {
      const accounts = read();
      const account = unsent === undefined ? { unsent: false, ...accounts[subject], unread: true } : { unsent };
      write({ ...accounts, [subject]: { ...account, usedAt: now() } });
    },
    /** For the athlete who is back: whether they were signed out with unsent changes. True until the next `use`. */
    wasInterrupted: (subject: string) => read()[subject]?.interrupted === true,
    /** Runs whenever the signed-in athlete changes. Deletes what the others no longer need. */
    async sweep(current: string | null) {
      const others = Object.entries(read()).filter(([subject]) => subject !== current);
      for (const [subject, account] of others) {
        const mayHoldWork = account.unsent || account.unread;
        if (mayHoldWork && now() - account.usedAt <= RETENTION_MS) {
          write({ ...read(), [subject]: { ...account, interrupted: true } });
          continue;
        }
        await remove(subject);
        forget(subject);
      }
    },
    forget,
  };
}
export type Accounts = ReturnType<typeof createAccounts>;

/** Private keys outside the database: celebrated records, and training state from before the database existed. */
function clearWebStorage(storage: Storage, subject: string) {
  storage.removeItem(`spark.celebrated.${subject}`);
  clearOldTraining(storage, subject);
}

export function clearOldTraining(storage: Storage, subject: Id) {
  const prefix = `spark.training.${encodeURIComponent(subject)}/`;
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)!);
  for (const key of keys) if (key.startsWith(prefix)) storage.removeItem(key);
}
