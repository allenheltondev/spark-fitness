import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureReturn } from './authorization';
import { createSpotifyMusic } from './spotify';

// Every identifier, token and track here is invented, and `fetch` never leaves this file.
const REDIRECT = 'https://spark.test/settings';
const PLAYER = 'https://api.spotify.com/v1/me/player';
const TOKENS = 'https://accounts.spotify.com/api/token';
const granted = (n: number, extra: object = {}) => ({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600, token_type: 'Bearer', ...extra });
const PLAYING = {
  is_playing: true,
  currently_playing_type: 'track',
  device: { is_restricted: false },
  actions: { disallows: { skipping_next: true } },
  item: {
    type: 'track',
    name: 'Paper Lantern Sprint',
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
  navigate.mockClear();
  request.mockClear();
  answers = [];
  now = 1_000_000;
});

describe('authorization', () => {
  it('uses PKCE with two scopes, asks which account, and keeps nothing after the exchange', async () => {
    const music = create();
    expect(await music.connect('sub-a')).toBe(false);
    const query = asked();
    expect(Object.fromEntries(query)).toMatchObject({
      client_id: 'invented-client',
      response_type: 'code',
      redirect_uri: REDIRECT,
      scope: 'user-read-playback-state user-modify-playback-state',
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
    expect(await music.resume('sub-a')).toBe('none');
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
    answers = [{ body: { ...PLAYING, device: { is_restricted: true }, item: null } }];
    expect(await music.read()).toEqual({ playing: true, track: null, can: { play: false, pause: false, next: false } });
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
