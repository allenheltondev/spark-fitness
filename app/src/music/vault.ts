import { openDB } from 'idb';
import { forgetMusic, MUSIC_DATABASE } from '../musicSlot';
import type { Picks } from './types';

/** All that outlives a page. Never an access token, a name, a cover or anything about what played. */
export interface Kept {
  refresh: string;
  picks: Picks;
  /** Absent in what was kept before this could be chosen. */
  auto?: boolean;
}

/** One athlete's connection on this device. A method that rejects means that nothing can be kept here. */
export interface Vault {
  /** Undefined when there is nothing for this athlete. What another athlete left is deleted. */
  load(subject: string): Promise<Kept | undefined>;
  save(subject: string, kept: Kept): Promise<void>;
  /** Changes what is there, and brings back nothing that another tab has deleted. */
  change(subject: string, edit: (kept: Kept) => Kept): Promise<void>;
  clear(): Promise<void>;
}

const STORE = 'kept';
interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

let chain: Promise<unknown> = Promise.resolve();
/** One storage job at a time, across tabs where the browser can. */
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const turn = chain.then(() => exclusive('spark-music-vault', job));
  chain = turn.catch(() => {});
  return turn;
}

export const exclusive = <T>(name: string, job: () => Promise<T>): Promise<T> =>
  'locks' in navigator ? navigator.locks.request(name, job) : job();

/** Opened for one job only, so that a deletion never waits for a page that holds it. */
async function withDatabase<T>(job: (db: Awaited<ReturnType<typeof openDB>>) => Promise<T>): Promise<T> {
  const db = await openDB(MUSIC_DATABASE, 1, { upgrade: (fresh) => void fresh.createObjectStore(STORE) });
  try {
    return await job(db);
  } finally {
    db.close();
  }
}

/** The subject is authenticated with the data, so one athlete's record does not open for another. */
const cipher = (iv: Uint8Array<ArrayBuffer>, subject: string) => ({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(subject) });

async function load(subject: string): Promise<Kept | undefined> {
  const [key, sealed] = await withDatabase((db) => Promise.all([db.get(STORE, 'key') as Promise<CryptoKey | undefined>, db.get(STORE, 'sealed') as Promise<Sealed | undefined>]));
  if (!key || !sealed) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(cipher(sealed.iv, subject), key, sealed.data))) as Kept;
  } catch {
    await forgetMusic();
    return undefined;
  }
}

async function save(subject: string, kept: Kept): Promise<void> {
  await withDatabase(async (db) => {
    // Not extractable: this browser can use the key, and no script can read it.
    const key = ((await db.get(STORE, 'key')) as CryptoKey | undefined) ?? (await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(cipher(iv, subject), key, new TextEncoder().encode(JSON.stringify(kept)));
    const { store, done } = db.transaction(STORE, 'readwrite');
    await Promise.all([store.put(key, 'key'), store.put({ iv, data } satisfies Sealed, 'sealed'), done]);
  });
}

export const createVault = (): Vault => ({
  load: (subject) => inTurn(() => load(subject)),
  save: (subject, kept) => inTurn(() => save(subject, kept)),
  change: (subject, edit) =>
    inTurn(async () => {
      const kept = await load(subject);
      if (kept) await save(subject, edit(kept));
    }),
  clear: () => inTurn(forgetMusic),
});
