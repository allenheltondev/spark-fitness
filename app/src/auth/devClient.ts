import { SIGNED_OUT, type AuthClient, type AuthSnapshot } from './types';

export const DEV_ATHLETES = ['aurora', 'borealis'] as const;
const STORAGE_KEY = 'spark:dev-athlete';
const NOBODY = '';

export interface DevAuthOptions {
  /** Local dev server that mints tokens. Without it there is no API and no token. */
  apiUrl?: string;
  /** Athlete signed in on first load. */
  initial?: string;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  fetch?: typeof fetch;
  now?: () => number;
}

/** Fictional athletes for development and tests. Never touches Cognito. */
export function createDevAuthClient(options: DevAuthOptions = {}): AuthClient {
  const { apiUrl, initial = NOBODY, storage = localStorage, now = Date.now } = options;
  const listeners = new Set<() => void>();
  let current = storage.getItem(STORAGE_KEY) ?? initial;
  let snapshot = toSnapshot(current);
  let cached: { subject: string; token: string; refreshAt: number } | undefined;

  function become(athlete: string) {
    storage.setItem(STORAGE_KEY, athlete);
    current = athlete;
    snapshot = toSnapshot(athlete);
    listeners.forEach((listener) => listener());
  }

  async function mint(athlete: string): Promise<string> {
    const response = await (options.fetch ?? fetch)(`${apiUrl}/__dev/token`, {
      method: 'POST',
      body: JSON.stringify({ athlete }),
    });
    if (!response.ok) throw new Error('The local API did not issue a token.');
    const { token, subject, expiresInSeconds } = (await response.json()) as {
      token: string;
      subject: string;
      expiresInSeconds: number;
    };
    cached = { subject, token, refreshAt: now() + (expiresInSeconds - 60) * 1000 };
    return token;
  }

  return {
    method: 'synthetic',
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async signIn(input) {
      if (input.type !== 'synthetic') throw new Error('Choose a fictional athlete.');
      if (apiUrl) {
        await mint(input.athlete).catch(() => {
          throw new Error(`No local API at ${apiUrl}. Start it with npm run dev -w @spark/api.`);
        });
      }
      become(input.athlete);
      return { status: 'signed-in' };
    },
    signOut() {
      cached = undefined;
      become(NOBODY);
      return Promise.resolve();
    },
    async getAccessToken() {
      if (!apiUrl || !current) return null;
      if (cached?.subject === snapshot.subject && cached.refreshAt > now()) return cached.token;
      return mint(current).catch(() => null);
    },
  };
}

function toSnapshot(athlete: string): AuthSnapshot {
  if (!athlete) return SIGNED_OUT;
  return {
    status: 'signed-in',
    subject: `synthetic-sub-${athlete}`,
    label: athlete.charAt(0).toUpperCase() + athlete.slice(1),
  };
}
