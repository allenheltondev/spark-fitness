import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureReturn } from './authorization';
import { createSpotifyMusic } from './spotify';
import { createVault } from './vault';

// Every identifier, token and track here is invented, and `fetch` never leaves this file.
const REDIRECT = 'https://spark.test/settings';
const PLAYER = 'https://api.spotify.com/v1/me/player';
const TOKENS = 'https://accounts.spotify.com/api/token';
const granted = (n: number, extra: object = {}) => ({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600, token_type: 'Bearer', ...extra });
const PLAYING = {
  is_playing: true,
  progress_ms: 170_000,
  context: { uri: 'spotify:playlist:drift' },
  currently_playing_type: 'track',
  device: { is_restricted: false },
  actions: { disallows: { skipping_next: true } },
  item: {
    type: 'track',
    name: 'Paper Lantern Sprint',
    duration_ms: 180_000,
    explicit: true,
    artists: [{ name: 'The Made-Up Meteors' }, { name: 'Fixture Five' }],
    external_urls: { spotify: 'https://open.spotify.com/track/invented' },
    album: { images: [{ url: 'https://art.test/640', width: 640 }, { url: 'https://art.test/300', width: 300 }, { url: 'https://art.test/64', width: 64 }] },
  },
};

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;
let answers: Answer[];
let now: number;
const navigate = vi.fn<(url: string) => void>();
const request = vi.fn((_url: string, _init: RequestInit) => {
  const answer = answers.shift();
  if (!answer) throw new Error('Unexpected request');
  if (answer instanceof Error) return Promise.reject(answer);
  const { status = 200, body, headers } = answer;
  return Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status, ...(headers && { headers }) }));
});
const sent = () => request.mock.calls.map(([url, { method = 'GET', headers }]) => [method, url.replace(PLAYER, ''), (headers as Record<string, string> | undefined)?.authorization]);
const form = (call: number) => Object.fromEntries(request.mock.calls[call]![1].body as URLSearchParams);

const create = () => createSpotifyMusic({ clientId: 'invented-client', redirectUri: REDIRECT, navigate, fetch: request as unknown as typeof fetch, now: () => now });
function comeBack(query: string) {
  window.history.replaceState(null, '', `/settings?${query}`);
  captureReturn();
}
const asked = () => new URL(navigate.mock.lastCall![0]).searchParams;

async function connected() {
  const music = create();
  await music.connect('sub-a');
  comeBack(`code=one-time&state=${asked().get('state')}`);
  answers = [{ body: granted(1) }];
  expect(await music.resume('sub-a')).toBe('connected');
  request.mockClear();
  return music;
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  navigate.mockClear();
  request.mockClear();
  answers = [];
  now = 1_000_000;
});

describe('authorization', () => {
  it('uses PKCE with three scopes, asks which account, and keeps nothing readable after the exchange', async () => {
    const music = create();
    expect(await music.connect('sub-a')).toBe(false);
    const query = asked();
    expect(Object.fromEntries(query)).toMatchObject({
      client_id: 'invented-client',
      response_type: 'code',
      redirect_uri: REDIRECT,
      scope: 'user-read-playback-state user-modify-playback-state playlist-read-private',
      code_challenge_method: 'S256',
      show_dialog: 'true',
    });
    comeBack(`code=one-time&state=${query.get('state')}`);
    expect(window.location.pathname + window.location.search).toBe('/settings/music');

    answers = [{ body: granted(1) }];
    expect(await music.resume('sub-a')).toBe('connected');
    const body = form(0);
    expect(request.mock.calls[0]![0]).toBe(TOKENS);
    expect(body).toEqual({ client_id: 'invented-client', grant_type: 'authorization_code', code: 'one-time', redirect_uri: REDIRECT, code_verifier: expect.stringMatching(/^[\w-]{43}$/) as string });
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.code_verifier));
    expect(query.get('code_challenge')).toBe(Buffer.from(digest).toString('base64url'));
    expect([sessionStorage.length, localStorage.length]).toEqual([0, 0]);
    // The code works once. Coming back again uses what the exchange left on this device.
    expect(await music.resume('sub-a')).toBe('connected');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another state', 'code=one-time&state=wrong', 'sub-a', 'failed'],
    ['denied consent', 'error=access_denied&state=STATE', 'sub-a', 'denied'],
    ['another athlete', 'code=one-time&state=STATE', 'sub-b', 'none'],
  ])('exchanges nothing after %s', async (_, query, subject, outcome) => {
    const music = create();
    await music.connect('sub-a');
    comeBack(query.replace('STATE', asked().get('state')!));
    expect(await music.resume(subject)).toBe(outcome);
    expect(request).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
    expect(await music.resume('sub-a')).toBe('none');
  });

  it('ignores an answer nobody asked for, but still cleans the address', async () => {
    comeBack('code=planted&state=planted');
    expect(window.location.pathname + window.location.search).toBe('/settings/music');
    expect(await create().resume('sub-a')).toBe('none');
  });
});

describe('reading', () => {
  it('shows the song, its links and what the device accepts', async () => {
    const music = await connected();
    answers = [{ body: PLAYING }];
    expect(await music.read()).toEqual({
      playing: true,
      endsInMs: 10_000,
      playlist: 'drift',
      track: {
        title: 'Paper Lantern Sprint',
        artist: 'The Made-Up Meteors, Fixture Five',
        explicit: true,
        url: 'https://open.spotify.com/track/invented',
        art: 'https://art.test/300',
      },
      can: { play: true, pause: true, next: false },
    });
  });

  it('accepts no commands for a restricted device, and no song for an ad', async () => {
    const music = await connected();
    answers = [{ body: { ...PLAYING, context: { uri: 'spotify:album:drift' }, device: { is_restricted: true }, item: null } }];
    expect(await music.read()).toEqual({ playing: true, playlist: null, track: null, can: { play: false, pause: false, next: false } });
  });

  it('follows no link and loads no art from an unexpected place', async () => {
    const music = await connected();
    answers = [{ body: { ...PLAYING, item: { ...PLAYING.item, external_urls: { spotify: 'https://open.spotify.com.evil.test/' }, album: { images: [{ url: 'http://art.test/a', width: 300 }] } } } }];
    expect((await music.read())!.track).toMatchObject({ url: 'https://open.spotify.com', art: null });
  });

  it('has no player without an active device', async () => {
    const music = await connected();
    answers = [{ status: 204 }];
    expect(await music.read()).toBeNull();
  });

  it.each([
    ['premium', { status: 403, body: { error: { reason: 'PREMIUM_REQUIRED' } } }],
    ['no-access', { status: 403, body: { error: { status: 403 } } }],
    ['unavailable', { status: 503 }],
    ['unavailable', new TypeError('offline')],
  ])('reports %s', async (problem, answer) => {
    const music = await connected();
    answers = [answer];
    await expect(music.read()).rejects.toMatchObject({ problem });
  });

  it.each([
    [{ 'retry-after': '7' }, 7_000],
    [{}, 60_000],
  ])('honours Retry-After %o', async (headers, retryAfterMs) => {
    const music = await connected();
    answers = [{ status: 429, body: { error: { reason: 'QUOTA_EXCEEDED' } }, headers: headers }];
    await expect(music.read()).rejects.toMatchObject({ problem: 'limited', retryAfterMs });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('commands', () => {
  it('sends one request each, to the active device', async () => {
    const music = await connected();
    answers = [{ status: 204 }, { status: 204 }, { status: 204 }];
    await music.send('play');
    await music.send('pause');
    await music.send('next');
    expect(sent()).toEqual([
      ['PUT', '/play', 'Bearer access-1'],
      ['PUT', '/pause', 'Bearer access-1'],
      ['POST', '/next', 'Bearer access-1'],
    ]);
  });

  it.each([
    ['no-device', { status: 404, body: { error: { reason: 'NO_ACTIVE_DEVICE' } } }],
    ['premium', { status: 403, body: { error: { reason: 'PREMIUM_REQUIRED' } } }],
    ['restricted', { status: 403, body: {} }],
    ['limited', { status: 429 }],
    ['unavailable', { status: 502 }],
  ])('reports %s and does not repeat itself', async (problem, answer) => {
    const music = await connected();
    answers = [answer];
    await expect(music.send('next')).rejects.toMatchObject({ problem });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('expiry', () => {
  it('renews before the hour is over, and uses a rotated refresh token next time', async () => {
    const music = await connected();
    now += 3_590_000;
    answers = [{ body: granted(2) }, { status: 204 }];
    await music.send('pause');
    expect(form(0)).toEqual({ client_id: 'invented-client', grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    now += 3_590_000;
    answers = [{ body: granted(3, { refresh_token: undefined }) }, { status: 204 }];
    await music.read();
    expect(form(2).refresh_token).toBe('refresh-2');
    now += 3_590_000;
    answers = [{ body: granted(4) }, { status: 204 }];
    await music.read();
    expect(form(4).refresh_token).toBe('refresh-2');
  });

  it('refreshes once when refused, and then repeats a read but never a command', async () => {
    const music = await connected();
    answers = [{ status: 401 }, { body: granted(2) }, { status: 204 }];
    await music.read();
    expect(sent().map(([, url]) => url)).toEqual(['', TOKENS, '']);

    request.mockClear();
    answers = [{ status: 401 }, { body: granted(3) }];
    await expect(music.send('play')).rejects.toMatchObject({ problem: 'retry' });
    expect(sent().map(([, url]) => url)).toEqual(['/play', TOKENS]);
  });

  it('shares one refresh between requests', async () => {
    const music = await connected();
    now += 3_600_000;
    answers = [{ body: granted(2) }, { status: 204 }, { status: 204 }];
    await Promise.all([music.read(), music.send('pause')]);
    expect(sent().filter(([, url]) => url === TOKENS)).toHaveLength(1);
  });

  it('lets go when access was revoked', async () => {
    const music = await connected();
    answers = [{ status: 401 }, { status: 400, body: { error: 'invalid_grant' } }];
    await expect(music.read()).rejects.toMatchObject({ problem: 'expired' });
    request.mockClear();
    await expect(music.send('play')).rejects.toMatchObject({ problem: 'expired' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ['unavailable', new TypeError('offline')],
    ['unavailable', { status: 503 }],
    ['unavailable', { status: 400, body: { error: 'invalid_client' } }],
    ['limited', { status: 429, headers: { 'retry-after': '5' } }],
  ])('keeps the tokens when a refresh ends in %s', async (problem, answer) => {
    const music = await connected();
    now += 3_600_000;
    answers = [answer];
    await expect(music.read()).rejects.toMatchObject({ problem });
    answers = [{ body: granted(2) }, { status: 204 }];
    expect(await music.read()).toBeNull();
  });

  it('discards a token that arrives after disconnecting', async () => {
    const music = await connected();
    now += 3_600_000;
    let answer!: (response: Response) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const read = music.read();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    music.disconnect();
    expect(request.mock.calls[0]![1].signal!.aborted).toBe(true);
    answer(Response.json(granted(2)));
    await expect(read).rejects.toMatchObject({ problem: 'unavailable' });
    await expect(music.read()).rejects.toMatchObject({ problem: 'expired' });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('staying connected', () => {
  /** A reload: a new adapter over the same device. */
  async function reload(subject = 'sub-a') {
    const music = create();
    return { music, outcome: await music.resume(subject) };
  }
  const kept = () => createVault().load('sub-a');

  it('comes back after a reload with its playlists, asks nothing until it must, and then renews', async () => {
    await (await connected()).pick('easy', 'drift');
    const { music, outcome } = await reload();
    expect(outcome).toBe('connected');
    expect(music.picks).toEqual({ easy: 'drift' });
    expect(request).not.toHaveBeenCalled();
    answers = [{ body: granted(2) }, { status: 204 }];
    await music.read();
    expect(form(0)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    expect(await kept()).toEqual({ refresh: 'refresh-2', picks: { easy: 'drift' }, auto: false });
  });

  it('keeps automatic switching for this athlete only, until they disconnect', async () => {
    const first = await connected();
    expect(first.auto).toBe(false);
    await first.setAuto(true);
    const { music } = await reload();
    expect(music.auto).toBe(true);
    await music.pick('easy', 'drift');
    expect((await reload()).music.auto).toBe(true);
    music.disconnect();
    expect(music.auto).toBe(false);
    expect((await reload('sub-b')).music.auto).toBe(false);
    expect((await reload()).music.auto).toBe(false);
  });

  it('is off in what was kept before the choice existed', async () => {
    await createVault().save('sub-a', { refresh: 'refresh-1', picks: { easy: 'drift' } });
    const { music, outcome } = await reload();
    expect(outcome).toBe('connected');
    expect(music.auto).toBe(false);
  });

  it('opens nothing for another athlete, and deletes it', async () => {
    await connected();
    const { music, outcome } = await reload('sub-b');
    expect(outcome).toBe('none');
    await expect(music.read()).rejects.toMatchObject({ problem: 'expired' });
    expect((await reload()).outcome).toBe('none');
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps nothing readable, and a key that no script can take out', async () => {
    await (await connected()).pick('easy', 'drift');
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open('spark-music');
      open.onsuccess = () => resolve(open.result);
    });
    const all = await new Promise<unknown[]>((resolve) => {
      const get = db.transaction('kept').objectStore('kept').getAll();
      get.onsuccess = () => resolve(get.result);
    });
    db.close();
    const [key, sealed] = all as [CryptoKey, { iv: Uint8Array; data: ArrayBuffer }];
    expect(key.extractable).toBe(false);
    expect(Buffer.from(sealed.data).toString('latin1')).not.toMatch(/refresh-1|drift|sub-a/);
  });

  it.each([
    ['disconnecting', (music: ReturnType<typeof create>) => Promise.resolve(music.disconnect())],
    [
      'revoked access',
      async (music: ReturnType<typeof create>) => {
        answers = [{ status: 401 }, { status: 400, body: { error: 'invalid_grant' } }];
        await expect(music.read()).rejects.toMatchObject({ problem: 'expired' });
      },
    ],
  ])('deletes everything after %s', async (_, end) => {
    const music = await connected();
    await music.pick('easy', 'drift');
    await end(music);
    expect(music.picks).toEqual({});
    expect(await kept()).toBeUndefined();
    expect((await reload()).outcome).toBe('none');
  });

  it('stays connected when a renewal after a reload fails for lack of a connection', async () => {
    await connected();
    const { music } = await reload();
    answers = [new TypeError('offline')];
    await expect(music.read()).rejects.toMatchObject({ problem: 'unavailable' });
    expect((await reload()).outcome).toBe('connected');
  });

  it('uses the token that another tab rotated', async () => {
    const first = await connected();
    const { music: second } = await reload();
    answers = [{ body: granted(2) }, { status: 204 }];
    await second.read();
    now += 3_600_000;
    request.mockClear();
    answers = [{ body: granted(3) }, { status: 204 }];
    await first.read();
    expect(form(0).refresh_token).toBe('refresh-2');
  });

  it('keeps the token another tab rotated when a renewal answers without a new one', async () => {
    const first = await connected();
    const { music: second } = await reload();
    answers = [{ body: granted(2) }, { status: 204 }];
    await second.read();
    now += 3_600_000;
    answers = [{ body: granted(3, { refresh_token: undefined }) }, { status: 204 }];
    await first.read();
    expect(await kept()).toMatchObject({ refresh: 'refresh-2' });
    now += 3_600_000;
    request.mockClear();
    answers = [{ body: granted(4) }, { status: 204 }];
    await first.read();
    expect(form(0).refresh_token).toBe('refresh-2');
  });

  it('keeps what each of two tabs chose, and cleared', async () => {
    const first = await connected();
    const { music: second } = await reload();
    await first.pick('easy', 'drift');
    await second.pick('working', 'steady');
    expect((await kept())!.picks).toEqual({ easy: 'drift', working: 'steady' });
    await first.pick('easy', undefined);
    expect((await kept())!.picks).toEqual({ working: 'steady' });
  });

  it('ends here once another tab has disconnected, and brings nothing back', async () => {
    const first = await connected();
    const { music: second } = await reload();
    second.disconnect();
    await first.pick('easy', 'drift');
    expect(await kept()).toBeUndefined();
    now += 3_600_000;
    await expect(first.read()).rejects.toMatchObject({ problem: 'expired' });
    expect(request).not.toHaveBeenCalled();
  });

  it('lasts as long as the page where nothing can be stored', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('blocked'); }, deleteDatabase: () => { throw new Error('blocked'); } });
    const music = await connected();
    await music.pick('easy', 'drift');
    expect(music.picks).toEqual({ easy: 'drift' });
    now += 3_600_000;
    answers = [{ body: granted(2) }, { status: 204 }];
    expect(await music.read()).toBeNull();
    expect((await reload()).outcome).toBe('none');
  });
});

describe('playlists', () => {
  const page = (ids: string[], next: string | null = null) => ({ body: { items: ids.map((id) => ({ id, name: `List ${id}` })), next } });

  it('reads every page, and skips what it cannot use', async () => {
    const music = await connected();
    answers = [page(['a'], 'more'), { body: { items: [null, { id: '../evil', name: 'x' }, { id: 'b', name: '' }], next: null } }];
    expect(await music.playlists()).toEqual([{ id: 'a', name: 'List a' }, { id: 'b', name: 'Untitled playlist' }]);
    expect(request.mock.calls.map(([url]) => new URL(url).search)).toEqual(['?limit=50&offset=0', '?limit=50&offset=50']);
  });

  it('stops after four pages', async () => {
    const music = await connected();
    answers = Array.from({ length: 5 }, (_, n) => page([`p${n}`], 'more'));
    expect(await music.playlists()).toHaveLength(4);
  });

  it('does not take a refusal for a lost connection', async () => {
    const music = await connected();
    answers = [{ status: 403, body: {} }, { status: 204 }];
    await expect(music.playlists()).rejects.toMatchObject({ problem: 'restricted' });
    expect(await music.read()).toBeNull();
  });

  it('starts one on the active device', async () => {
    const music = await connected();
    answers = [{ status: 204 }];
    await music.send('play', 'drift');
    const [url, init] = request.mock.calls[0]!;
    expect([init.method, url]).toEqual(['PUT', `${PLAYER}/play`]);
    expect(JSON.parse(init.body as string)).toEqual({ context_uri: 'spotify:playlist:drift' });
    expect(init.headers).toMatchObject({ 'content-type': 'application/json' });
  });
});
