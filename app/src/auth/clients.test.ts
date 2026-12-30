import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthClient } from './createAuthClient';
import { createDevAuthClient } from './devClient';

const CLIENT_ID = 'synthetic-app-client';
const idToken = (claims: object) => `h.${btoa(JSON.stringify(claims))}.s`;
const session = (claims: object, expiresIn = 3600) =>
  localStorage.setItem('rsc:auth', JSON.stringify({ idToken: idToken(claims), expiresAt: Date.now() / 1000 + expiresIn }));

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const answer = (body: object, status = 200) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

describe('Cognito client (mocked endpoint)', () => {
  const create = () => createAuthClient({ VITE_AUTH_REGION: 'us-east-1', VITE_AUTH_CLIENT_ID: CLIENT_ID });
  const claims = { sub: 'synthetic-sub-aurora', aud: CLIENT_ID, email: 'aurora@example.com' };

  it('signs in with Spark’s client and exposes the ID token and subject', async () => {
    const client = create();
    const listener = vi.fn();
    client.subscribe(listener);
    expect(client.getSnapshot().status).toBe('signed-out');
    answer({ AuthenticationResult: { IdToken: idToken(claims), RefreshToken: 'refresh', ExpiresIn: 3600 } });
    expect(await client.signIn({ type: 'password', email: 'aurora@example.com', password: 'pw' })).toEqual({ status: 'signed-in' });
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toMatchObject({
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: CLIENT_ID,
    });
    expect(client.getSnapshot()).toEqual({ status: 'signed-in', subject: claims.sub, label: claims.email });
    expect(client.getSnapshot()).toBe(client.getSnapshot());
    expect(await client.getAccessToken()).toBe(idToken(claims));
    expect(listener).toHaveBeenCalled();

    answer({});
    await client.signOut();
    expect(client.getSnapshot().status).toBe('signed-out');
    expect(await client.getAccessToken()).toBeNull();
    expect(localStorage.getItem('rsc:auth')).toBeNull();
  });

  it('passes on a new-password challenge and a readable failure', async () => {
    const client = create();
    answer({ ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 's-1' });
    expect(await client.signIn({ type: 'password', email: 'a@example.com', password: 'pw' })).toEqual({
      status: 'new-password-required',
      session: 's-1',
    });
    answer({ __type: 'NotAuthorizedException' }, 400);
    await expect(client.signIn({ type: 'password', email: 'a@example.com', password: 'no' })).rejects.toThrow('Incorrect email or password.');
  });

  it('ignores a session issued to another application', () => {
    session({ ...claims, aud: 'another-client' });
    expect(create().getSnapshot().status).toBe('signed-out');
  });

  it('keeps the session when a refresh fails offline', async () => {
    localStorage.setItem('rsc:auth', JSON.stringify({ idToken: idToken(claims), refreshToken: 'r', expiresAt: 1 }));
    const client = create();
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect(await client.getAccessToken()).toBeNull();
    expect(client.getSnapshot().status).toBe('signed-in');
  });
});

describe('development client', () => {
  it('mints a token for the chosen athlete, reuses it, and renews it near expiry', async () => {
    let now = 0;
    const client = createDevAuthClient({ apiUrl: 'http://api.test', now: () => now });
    const minted = (token: string) => answer({ token, subject: 'synthetic-sub-aurora', expiresInSeconds: 3600 });
    minted('t-1');
    await client.signIn({ type: 'synthetic', athlete: 'aurora' });
    expect(client.getSnapshot()).toMatchObject({ subject: 'synthetic-sub-aurora', label: 'Aurora' });
    expect(await client.getAccessToken()).toBe('t-1');
    now = 3_550_000;
    minted('t-2');
    expect(await client.getAccessToken()).toBe('t-2');
    // A reload keeps the athlete and asks for a new token.
    minted('t-3');
    expect(await createDevAuthClient({ apiUrl: 'http://api.test' }).getAccessToken()).toBe('t-3');
  });

  it('says how to start a missing local API and stays signed out', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('refused'));
    const client = createDevAuthClient({ apiUrl: 'http://api.test' });
    await expect(client.signIn({ type: 'synthetic', athlete: 'aurora' })).rejects.toThrow('npm run dev -w @spark/api');
    expect(client.getSnapshot().status).toBe('signed-out');
  });
});

describe('client selection', () => {
  it('uses synthetic identities only in development and fails closed otherwise', async () => {
    expect(createAuthClient({}).getSnapshot()).toMatchObject({ status: 'signed-in', label: 'Aurora' });
    localStorage.clear();
    vi.stubEnv('DEV', false);
    for (const env of [{}, { VITE_AUTH_MODE: 'local', VITE_API_URL: 'http://api.test' }]) {
      const client = createAuthClient(env);
      expect(client.method).toBe('unconfigured');
      expect(client.getSnapshot().status).toBe('signed-out');
      await expect(client.signIn({ type: 'synthetic', athlete: 'aurora' })).rejects.toThrow('not set up');
    }
  });

  it('keeps synthetic sign-in in a production build only for the explicit end-to-end flag, with a local API', () => {
    vi.stubEnv('DEV', false);
    const local = { VITE_AUTH_MODE: 'local', VITE_API_URL: '/api' };
    for (const flag of ['', 'true', '1', 'local']) {
      vi.stubEnv('VITE_E2E_AUTH', flag);
      expect(createAuthClient(local).method).toBe('unconfigured');
    }
    vi.stubEnv('VITE_E2E_AUTH', 'dev');
    expect(createAuthClient(local)).toMatchObject({ method: 'synthetic' });
    expect(createAuthClient(local).getSnapshot().status).toBe('signed-out');
    expect(createAuthClient({}).method).toBe('unconfigured');
  });
});
