import { clearPending, savePending, takeReturn } from './authorization';
import { MusicError, SPOTIFY_HOME, type Command, type MusicPort, type Playback, type Track } from './types';

const ACCOUNTS = 'https://accounts.spotify.com';
const PLAYER = 'https://api.spotify.com/v1/me/player';
const SCOPES = 'user-read-playback-state user-modify-playback-state';
const TIMEOUT_MS = 10_000;
/** Renews this long before the hour is over, so that a tap does not meet an expired token. */
const EARLY_MS = 60_000;
const DEFAULT_RETRY_MS = 60_000;

const REQUESTS: Record<Command, readonly [method: 'PUT' | 'POST', path: string]> = {
  play: ['PUT', '/play'],
  pause: ['PUT', '/pause'],
  next: ['POST', '/next'],
};

export interface SpotifyOptions {
  clientId: string;
  redirectUri: string;
  /** Leaves for Spotify's consent screen. */
  navigate: (url: string) => void;
  fetch?: typeof fetch;
  now?: () => number;
}

interface Tokens {
  access: string;
  refresh: string;
  expiresAt: number;
}

/** Remote control of the athlete's own Spotify player: PKCE, no secret, tokens in this closure only. */
export function createSpotifyMusic({ clientId, redirectUri, navigate, now = Date.now, ...options }: SpotifyOptions): MusicPort {
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  let tokens: Tokens | undefined;
  let refreshing: Promise<void> | undefined;
  /** Replaced on every disconnect. Work begun under an earlier one may not change anything. */
  let connection = new AbortController();

  function forget() {
    connection.abort();
    connection = new AbortController();
    tokens = undefined;
    refreshing = undefined;
    clearPending();
  }

  async function call(url: string, init: RequestInit): Promise<Response> {
    const { signal } = connection;
    let response: Response;
    try {
      response = await request(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]), cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch {
      throw new MusicError('unavailable');
    }
    if (signal.aborted) throw new MusicError('unavailable');
    if (response.status === 429) throw new MusicError('limited', retryAfter(response, now()));
    if (response.status >= 500) throw new MusicError('unavailable');
    return response;
  }

  async function requestTokens(fields: Record<string, string>): Promise<void> {
    const { signal } = connection;
    const response = await call(`${ACCOUNTS}/api/token`, { method: 'POST', body: new URLSearchParams({ client_id: clientId, ...fields }) });
    const body = await json(response);
    if (signal.aborted) throw new MusicError('unavailable');
    if (!response.ok) {
      // Anything else is about this build's setup, and the tokens may still be good.
      if (body.error !== 'invalid_grant') throw new MusicError('unavailable');
      forget();
      throw new MusicError('expired');
    }
    const { access_token: access, refresh_token: refresh = tokens?.refresh, expires_in: seconds } = body;
    if (typeof access !== 'string' || typeof refresh !== 'string' || typeof seconds !== 'number') throw new MusicError('unavailable');
    tokens = { access, refresh, expiresAt: now() + seconds * 1000 };
  }

  /** One at a time: with rotation, a second refresh would use a token that no longer works. */
  function renew(): Promise<void> {
    if (!tokens) return Promise.reject(new MusicError('expired'));
    const current = (refreshing ??= requestTokens({ grant_type: 'refresh_token', refresh_token: tokens.refresh }).finally(() => {
      if (refreshing === current) refreshing = undefined;
    }));
    return current;
  }

  async function attempt(url: string, method: string) {
    if (tokens && tokens.expiresAt - EARLY_MS <= now()) await renew();
    if (!tokens) throw new MusicError('expired');
    const { access } = tokens;
    return { access, response: await call(url, { method, headers: { authorization: `Bearer ${access}` } }) };
  }

  /** A refused token is renewed once. Only a read then asks again: a command waits for another tap. */
  async function authorized(url: string, method: 'GET' | 'PUT' | 'POST'): Promise<Response> {
    const { access, response } = await attempt(url, method);
    if (response.status !== 401) return response;
    // Another request may have renewed it in the meantime.
    if (tokens?.access === access) await renew();
    return method === 'GET' ? (await attempt(url, method)).response : response;
  }

  return {
    async connect(subject) {
      forget();
      const { signal } = connection;
      const [state, verifier] = [random(), random()];
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
      if (signal.aborted) return false;
      savePending({ subject, state, verifier });
      const query = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: SCOPES,
        state,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        // On a shared phone, Spotify would otherwise approve whoever is still signed in there without asking.
        show_dialog: 'true',
      });
      navigate(`${ACCOUNTS}/authorize?${query.toString()}`);
      return false;
    },

    async resume(subject) {
      const answer = takeReturn(subject);
      if (typeof answer === 'string') return answer;
      try {
        await requestTokens({ grant_type: 'authorization_code', code: answer.code, redirect_uri: redirectUri, code_verifier: answer.verifier });
        return 'connected';
      } catch {
        return 'failed';
      }
    },

    disconnect: forget,

    async read() {
      const response = await authorized(PLAYER, 'GET');
      if (response.status === 204) return null;
      if (response.ok) return toPlayback(await json(response));
      if (response.status === 404) return null;
      if (response.status === 401) {
        forget();
        throw new MusicError('expired');
      }
      if (response.status !== 403) throw new MusicError('unavailable');
      if ((await reason(response)) === 'PREMIUM_REQUIRED') throw new MusicError('premium');
      forget();
      throw new MusicError('no-access');
    },

    async send(command) {
      const [method, path] = REQUESTS[command];
      const response = await authorized(`${PLAYER}${path}`, method);
      if (response.ok) return;
      if (response.status === 401) throw new MusicError('retry');
      if (response.status === 404) throw new MusicError('no-device');
      if (response.status !== 403) throw new MusicError('unavailable');
      throw new MusicError((await reason(response)) === 'PREMIUM_REQUIRED' ? 'premium' : 'restricted');
    },
  };
}

type Json = Record<string, unknown>;
const json = (response: Response): Promise<Json> => response.json().then((body) => (body ?? {}) as Json, () => ({}));

async function reason(response: Response): Promise<unknown> {
  const { error } = await json(response);
  return (error as Json | undefined)?.reason;
}

function retryAfter(response: Response, now: number): number {
  const value = response.headers.get('retry-after');
  if (!value) return DEFAULT_RETRY_MS;
  const ms = Number.isNaN(Number(value)) ? Date.parse(value) - now : Number(value) * 1000;
  return ms > 0 ? ms : DEFAULT_RETRY_MS;
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** 43 characters, the shortest that PKCE allows, from 256 random bits. */
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

interface PlayerBody {
  is_playing?: boolean;
  device?: { is_restricted?: boolean };
  actions?: { disallows?: { resuming?: boolean; pausing?: boolean; skipping_next?: boolean } };
  item?: {
    type?: string;
    name?: string;
    explicit?: boolean;
    artists?: { name: string }[];
    external_urls?: { spotify?: string };
    album?: { images?: { url: string; width: number | null }[] };
  } | null;
}

function toPlayback(body: Json): Playback {
  const { is_playing: playing = false, device, actions, item } = body as PlayerBody;
  const { resuming, pausing, skipping_next: skipping } = actions?.disallows ?? {};
  const open = device?.is_restricted !== true;
  return {
    playing,
    track: item?.type === 'track' && item.name ? toTrack(item, item.name) : null,
    can: { play: open && !resuming, pause: open && !pausing, next: open && !skipping },
  };
}

function toTrack(item: NonNullable<PlayerBody['item']>, title: string): Track {
  // Sharp at three device pixels per CSS pixel, and no larger than that needs.
  const images = [...(item.album?.images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  const art = (images.find(({ width }) => (width ?? 0) >= 144) ?? images.at(-1))?.url;
  const url = item.external_urls?.spotify;
  return {
    title,
    artist: (item.artists ?? []).map(({ name }) => name).join(', '),
    explicit: item.explicit === true,
    url: url?.startsWith(`${SPOTIFY_HOME}/`) ? url : SPOTIFY_HOME,
    art: art?.startsWith('https://') ? art : null,
  };
}
