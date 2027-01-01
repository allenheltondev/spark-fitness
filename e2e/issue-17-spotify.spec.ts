import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { openMenu, openSection } from './settings-nav';

// One app on the simulated player, and one on the real adapter against answers invented below. No
// request leaves this machine: anything that is not local or answered here is refused.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1017}`;
const APP_URL = `http://127.0.0.1:${base + 2017}`;
const REAL_URL = `http://127.0.0.1:${base + 3017}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };
const NOW = '2030-03-13T15:00:00.000Z';

let api: ChildProcess;
const apps: ViteDevServer[] = [];

test.describe.configure({ mode: 'default' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1017), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  for (const [port, clientId] of [[base + 2017, 'simulated'], [base + 3017, 'invented-client']] as const) {
    process.env.VITE_SPOTIFY_CLIENT_ID = clientId;
    const app = await createServer({
      root: 'app',
      configFile: 'app/vite.config.ts',
      cacheDir: `../test-results/vite-issue-17-${clientId}`,
      server: { host: '127.0.0.1', port, strictPort: true },
      logLevel: 'warn',
    });
    await app.listen();
    apps.push(app);
  }
  await expect.poll(() => fetch(`${API_URL}/health`).then((r) => r.status, () => 0), { timeout: 15_000 }).toBe(200);
});

test.afterAll(async () => {
  api.kill();
  for (const app of apps) await app.close();
  for (const name of [...Object.keys(ENV), 'VITE_SPOTIFY_CLIENT_ID']) delete process.env[name];
});

const dev = (path: string, body: object = {}) => fetch(`${API_URL}${path}`, { method: 'POST', body: JSON.stringify(body) });
let outside: string[];

test.beforeEach(async ({ context, page }) => {
  await dev('/__dev/clock', { now: NOW });
  await dev('/__dev/reset');
  outside = [];
  await context.route(
    (url) => url.hostname !== '127.0.0.1',
    (route) => {
      outside.push(route.request().url());
      return route.abort();
    },
  );
  await page.clock.install({ time: new Date(NOW) });
  await page.clock.pauseAt(new Date(NOW));
});

async function advance(page: Page, seconds: number) {
  await dev('/__dev/clock', { advanceSeconds: seconds });
  await page.clock.runFor(seconds * 1000);
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const card = (page: Page) => page.getByRole('region', { name: 'Music', exact: true }).filter({ has: page.getByRole('heading', { name: 'Music', exact: true }) });
/** The player on the training screen, where there is no card around it. */
const player = (page: Page) => page.locator('.train').getByRole('region', { name: 'Music', exact: true });
const FIRST = 'Paper Lantern Sprint';
const SECOND = 'Cardboard Thunder (Extended Garage Rehearsal)';

interface Simulated {
  simulate(scenario: string): void;
  readonly commands: string[];
  readonly connected: boolean;
}
const simulate = (page: Page, scenario: string) =>
  page.evaluate((name) => (window as unknown as { sparkMusic: Simulated }).sparkMusic.simulate(name), scenario);
const music = (page: Page) =>
  page.evaluate(() => {
    const { commands, connected } = (window as unknown as { sparkMusic: Simulated }).sparkMusic;
    return { commands: [...commands], connected };
  });

async function shot(page: Page, name: string) {
  if ((await page.getByTestId('spark').count()) > 0) await expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending');
  await page.screenshot({ path: `docs/evidence/issue-17/${name}.png`, animations: 'disabled' });
}
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function signIn(page: Page, url: string, athlete = 'Aurora') {
  await page.goto(`${url}/settings`);
  await button(page, `Continue as ${athlete}`).tap();
  await openSection(page, 'Music');
  await expect(card(page)).toBeVisible();
}
const goTo = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', { name, exact: true }).tap();
async function startWorkout(page: Page) {
  await goTo(page, 'Today');
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
}
async function trainWithMusic(page: Page) {
  await signIn(page, APP_URL);
  await button(page, 'Connect Spotify').tap();
  await expect(card(page).getByText(FIRST)).toBeVisible();
  await startWorkout(page);
  await expect(player(page).getByText(FIRST)).toBeVisible();
}

interface Result {
  targetId: string;
  status: string;
}
async function read(page: Page, path: string): Promise<string> {
  const { token } = (await (await dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  return (await fetch(`${API_URL}${path.replace(':id', new URL(page.url()).pathname.split('/')[2]!)}`, { headers: { authorization: `Bearer ${token}` } })).text();
}
const logged = async (page: Page) =>
  (JSON.parse(await read(page, '/sessions/:id')) as { results: Result[] }).results.filter(({ status }) => status === 'completed').map(({ targetId }) => targetId);

/** Everything this origin keeps on the phone. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const kept: unknown[] = [{ ...localStorage }, { ...sessionStorage }];
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const open = indexedDB.open(name!);
        open.onsuccess = () => resolve(open.result);
      });
      for (const store of db.objectStoreNames) {
        kept.push(
          await new Promise((resolve) => {
            const all = db.transaction(store).objectStore(store).getAll();
            all.onsuccess = () => resolve(all.result);
          }),
        );
      }
      db.close();
    }
    // Bytes as text, so that a secret written in the clear cannot hide in a buffer.
    return JSON.stringify(kept, (_, value: unknown) =>
      value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? new TextDecoder('latin1').decode(value) : value,
    );
  });

test('connects, controls music by tap, and keeps logging to one tap', async ({ page }) => {
  await signIn(page, APP_URL);
  await card(page).scrollIntoViewIfNeeded();
  await shot(page, 'settings-connect');
  await button(page, 'Connect Spotify').tap();
  await expect(card(page).getByText(FIRST)).toBeVisible();
  await button(page, 'Disconnect Spotify').scrollIntoViewIfNeeded();
  await shot(page, 'settings-connected');

  await startWorkout(page);
  await expect(player(page).getByText(FIRST)).toBeVisible();
  await shot(page, 'training');
  for (const name of ['Pause music', 'Next track', 'Nailed it']) {
    const box = (await button(page, name).boundingBox())!;
    expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(48);
  }
  expect(await fitsWidth(page)).toBe(true);

  await button(page, 'Pause music').tap();
  await expect(button(page, 'Play music')).toBeVisible();
  await button(page, 'Play music').tap();
  await expect(button(page, 'Pause music')).toBeVisible();
  await button(page, 'Next track').tap();
  await advance(page, 1);
  await expect(player(page).getByText(SECOND)).toBeVisible();
  const taps = ['pause', 'play', 'next'];
  expect((await music(page)).commands).toEqual(taps);

  // Logging, rest, its preview, its end and a pause: music never hears of them.
  await button(page, 'Nailed it').tap();
  await expect(h1(page, 'Rest')).toBeVisible();
  await expect(player(page).getByText(SECOND)).toBeVisible();
  await player(page).scrollIntoViewIfNeeded();
  await shot(page, 'rest');
  await expect.poll(() => logged(page)).toEqual(['squat-1']);
  await advance(page, 61);
  await expect(page.getByText('Rest is done. Start when you are ready.')).toBeVisible();
  await button(page, 'Pause').tap();
  await expect(h1(page, 'Paused')).toBeVisible();
  await expect(player(page).getByText(SECOND)).toBeVisible();
  await shot(page, 'paused');
  await button(page, 'Resume').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
  expect((await music(page)).commands).toEqual(taps);

  // What played is nowhere but on the screen.
  for (const kept of [await stored(page), await read(page, '/sessions/:id'), await read(page, '/export')]) {
    expect(kept).toContain('squat-1');
    expect(kept).not.toMatch(/Cardboard Thunder|Paper Lantern|spotify/i);
  }
  expect(outside).toEqual([]);
});

test('a playlist for how the workout opens starts from Today with one tap', async ({ page }) => {
  await signIn(page, APP_URL);
  await button(page, 'Connect Spotify').tap();
  await expect(card(page).getByText(FIRST)).toBeVisible();
  await goTo(page, 'Today');
  await expect(page.getByRole('link', { name: 'Choose your workout playlists' })).toBeVisible();
  await page.getByRole('link', { name: 'Choose your workout playlists' }).tap();
  for (const [mood, name] of [['Easy', 'Slow Lantern Drift'], ['Working', 'Steady Cardboard Hours'], ['All out', 'Loudest Imaginary Garage']] as const) {
    await card(page).getByRole('combobox', { name: new RegExp(`^${mood}`) }).selectOption(name);
  }
  await page.getByRole('heading', { name: 'Workout playlists' }).scrollIntoViewIfNeeded();
  await shot(page, 'playlists');
  expect(await fitsWidth(page)).toBe(true);
  expect((await music(page)).commands).toEqual([]);

  await goTo(page, 'Today');
  const play = button(page, 'Play Slow Lantern Drift');
  await expect(play).toBeEnabled();
  expect((await play.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await shot(page, 'today-play');
  await play.tap();
  await advance(page, 1);
  await expect(page.getByText(SECOND)).toBeVisible();
  await shot(page, 'today-playing');
  expect((await music(page)).commands).toEqual(['play inventedDrift']);

  await simulate(page, 'no-device');
  await advance(page, 15);
  await expect(page.getByRole('link', { name: 'Open Slow Lantern Drift in Spotify' })).toBeVisible();
  await shot(page, 'today-no-device');

  // Larger text, by keyboard.
  await simulate(page, 'playing');
  await advance(page, 15);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await play.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await music(page)).commands.length).toBe(2);
  expect(await fitsWidth(page)).toBe(true);
  await shot(page, 'today-large-text');

  // Training never touches it, and Spark still starts in one tap.
  await button(page, 'Start workout').tap();
  await button(page, 'Nailed it').tap();
  await expect.poll(() => logged(page)).toEqual(['squat-1']);
  expect((await music(page)).commands).toHaveLength(2);
  expect(await stored(page)).not.toMatch(/Slow Lantern|invented/i);
});

test('rest offers the playlist for the next effort, and only a tap changes music', async ({ page }) => {
  await signIn(page, APP_URL);
  await button(page, 'Connect Spotify').tap();
  for (const [mood, name] of [['Easy', 'Slow Lantern Drift'], ['Working', 'Steady Cardboard Hours'], ['All out', 'Loudest Imaginary Garage']] as const) {
    await card(page).getByRole('combobox', { name: new RegExp(`^${mood}`) }).selectOption(name);
  }
  await startWorkout(page);
  const offers = page.locator('.train').getByRole('button', { name: /^Switch to/ });
  await expect(offers).toHaveCount(0);

  // After the warm-up set come the heavy ones.
  await button(page, 'Nailed it').tap();
  const allOut = button(page, 'Switch to Loudest Imaginary Garage');
  await expect(allOut).toBeVisible();
  await expect(player(page).getByText('All out sets next')).toBeVisible();
  await allOut.scrollIntoViewIfNeeded();
  expect((await allOut.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await shot(page, 'rest-switch');
  await allOut.tap();
  await expect(page.getByText('Switched to Loudest Imaginary Garage.')).toBeFocused();
  await shot(page, 'rest-switched');
  expect((await music(page)).commands).toEqual(['play inventedLoud']);
  await button(page, 'Skip rest').tap();

  // Between heavy sets nothing changes. Before the next block it does, and ignoring that is fine.
  for (let set = 2; set <= 4; set += 1) {
    await expect(button(page, 'Nailed it')).toBeVisible();
    await expect(offers).toHaveCount(0);
    await button(page, 'Nailed it').tap();
    if (set < 4) {
      await expect(button(page, 'Skip rest')).toBeVisible();
      await expect(offers).toHaveCount(0);
      await button(page, 'Skip rest').tap();
    }
  }
  const working = button(page, 'Switch to Steady Cardboard Hours');
  await expect(working).toBeVisible();
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await working.scrollIntoViewIfNeeded();
  expect(await fitsWidth(page)).toBe(true);
  await shot(page, 'rest-switch-large-text');
  await button(page, 'Skip rest').tap();
  await expect(button(page, 'Nailed it')).toBeVisible();
  await expect(offers).toHaveCount(0);
  expect((await music(page)).commands).toEqual(['play inventedLoud']);
  await expect.poll(() => logged(page)).toEqual(['squat-1', 'squat-2', 'squat-3', 'squat-4']);
});

test('with automatic switching on, music follows the effort without a tap', async ({ page }) => {
  await signIn(page, APP_URL);
  await button(page, 'Connect Spotify').tap();
  for (const [mood, name] of [['Working', 'Steady Cardboard Hours'], ['All out', 'Loudest Imaginary Garage']] as const) {
    await card(page).getByRole('combobox', { name: new RegExp(`^${mood}`) }).selectOption(name);
  }
  const box = card(page).getByRole('checkbox', { name: 'Switch automatically' });
  await expect(box).not.toBeChecked();
  await card(page).getByText('Switch automatically').tap();
  await expect(box).toBeChecked();
  expect((await card(page).getByText('Switch automatically').boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await box.scrollIntoViewIfNeeded();
  await shot(page, 'settings-automatic');
  await startWorkout(page);
  expect((await music(page)).commands).toEqual([]);

  await button(page, 'Nailed it').tap();
  await expect(player(page).getByText('Switched to Loudest Imaginary Garage.')).toBeVisible();
  await player(page).scrollIntoViewIfNeeded();
  await shot(page, 'rest-automatic');
  // Pausing draws the same rest again. That is not another change.
  await button(page, 'Pause').tap();
  await button(page, 'Resume').tap();
  await button(page, 'Skip rest').tap();
  for (let set = 2; set <= 4; set += 1) {
    await button(page, 'Nailed it').tap();
    await expect(button(page, 'Skip rest')).toBeVisible();
    if (set < 4) {
      expect((await music(page)).commands).toEqual(['play inventedLoud']);
      await button(page, 'Skip rest').tap();
    }
  }
  await expect(player(page).getByText('Switched to Steady Cardboard Hours.')).toBeVisible();
  expect((await music(page)).commands).toEqual(['play inventedLoud', 'play inventedSteady']);
  await expect.poll(() => logged(page)).toEqual(['squat-1', 'squat-2', 'squat-3', 'squat-4']);
});

test('an expired connection leaves training alone and waits for a tap to reconnect', async ({ page }) => {
  await trainWithMusic(page);
  await simulate(page, 'expired');
  await button(page, 'Next track').tap();
  await expect(player(page).getByText('Spotify is disconnected.', { exact: true })).toBeVisible();
  await expect(player(page).getByText(FIRST)).toHaveCount(0);
  await shot(page, 'expired');
  await button(page, 'Nailed it').tap();
  await expect(h1(page, 'Rest')).toBeVisible();
  await expect.poll(() => logged(page)).toEqual(['squat-1']);

  await simulate(page, 'playing');
  await player(page).getByRole('link', { name: 'Music settings', exact: true }).tap();
  await button(page, 'Connect Spotify').tap();
  await expect(card(page).getByText(FIRST)).toBeVisible();
});

test('Spotify being down, without Premium or without a device never holds up a set', async ({ page }) => {
  await trainWithMusic(page);
  await simulate(page, 'unavailable');
  await advance(page, 15);
  await expect(player(page).getByText('Spotify is not answering.', { exact: true })).toBeVisible();
  await expect(button(page, 'Play music')).toBeDisabled();
  await button(page, 'Nailed it').tap();
  await button(page, 'Skip rest').tap();

  await simulate(page, 'no-device');
  await advance(page, 60);
  await expect(player(page).getByText('Start music in Spotify, then tap again.', { exact: true })).toBeVisible();
  await shot(page, 'no-device');
  await button(page, 'Nailed it').tap();
  await button(page, 'Skip rest').tap();

  await simulate(page, 'premium');
  await advance(page, 15);
  await expect(player(page).getByText('Playback control needs Spotify Premium.', { exact: true })).toBeVisible();
  await expect(player(page).getByRole('button')).toHaveCount(0);
  await shot(page, 'no-premium');
  await button(page, 'Nailed it').tap();
  await expect.poll(() => logged(page)).toEqual(['squat-1', 'squat-2', 'squat-3']);
  expect((await music(page)).commands).toEqual([]);
});

async function setOffline(page: Page, context: BrowserContext, offline: boolean) {
  await context.setOffline(offline);
  await page.waitForFunction((online) => navigator.onLine === online, !offline);
}

test('offline, sets are queued and music commands are not', async ({ page, context }) => {
  await trainWithMusic(page);
  await setOffline(page, context, true);
  await expect(player(page).getByText('Music controls need a connection.', { exact: true })).toBeVisible();
  await expect(player(page).getByText(FIRST)).toHaveCount(0);
  await expect(player(page).getByRole('button')).toHaveCount(0);
  await shot(page, 'offline');
  await button(page, 'Nailed it').tap();
  await expect(h1(page, 'Rest')).toBeVisible();
  expect(await stored(page)).toContain('squat-1');
  expect(await logged(page)).toEqual([]);

  await setOffline(page, context, false);
  await advance(page, 5);
  await expect.poll(() => logged(page)).toEqual(['squat-1']);
  await expect(player(page).getByText(FIRST)).toBeVisible();
  expect((await music(page)).commands).toEqual([]);
});

test('signing out drops Spotify, and the next athlete starts without it', async ({ page }) => {
  await signIn(page, APP_URL);
  await button(page, 'Connect Spotify').tap();
  await expect(card(page).getByText(FIRST)).toBeVisible();
  await page.evaluate(() => {
    const own = window as unknown as { sparkMusic: Simulated; aurora: Simulated };
    own.aurora = own.sparkMusic;
  });
  await openMenu(page);
  await button(page, 'Sign out').tap();
  await button(page, 'Continue as Borealis').tap();
  await openSection(page, 'Music');
  await expect(button(page, 'Connect Spotify')).toBeVisible();
  await expect(page.getByText(FIRST)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { aurora: Simulated }).aurora.connected)).toBe(false);
  expect((await music(page)).connected).toBe(false);
});

test('works by keyboard at 200% text with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await trainWithMusic(page);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await button(page, 'Next track').focus();
  await page.keyboard.press('Enter');
  await advance(page, 1);
  await expect(player(page).getByText(SECOND)).toBeVisible();
  await expect(button(page, 'Next track')).toBeFocused();
  expect(await fitsWidth(page)).toBe(true);
  await shot(page, 'large-text');
  // The set's own figures still fit above the dock.
  const figures = (await page.getByTestId('figures').boundingBox())!;
  const dock = (await page.locator('.dock').boundingBox())!;
  expect(figures.y).toBeGreaterThanOrEqual(0);
  expect(figures.y + figures.height).toBeLessThanOrEqual(dock.y);
  await button(page, 'Nailed it').focus();
  await page.keyboard.press('Enter');
  await expect(h1(page, 'Rest')).toBeFocused();
});

/** Spotify's side of the real adapter, with invented answers. */
async function answerSpotify(context: BrowserContext) {
  const asked: string[] = [];
  let tokens = 0;
  const spotify = { asked, revoked: false, consent: undefined as URLSearchParams | undefined };
  const cors = { 'access-control-allow-origin': REAL_URL, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, PUT, POST' };
  await context.route('https://accounts.spotify.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/authorize') {
      spotify.consent = url.searchParams;
      return route.fulfill({ status: 302, headers: { location: `${REAL_URL}/settings?code=invented-code&state=${spotify.consent.get('state')}` } });
    }
    const form = new URLSearchParams(route.request().postData()!);
    asked.push(form.get('grant_type')!);
    expect(form.has('client_secret')).toBe(false);
    if (spotify.revoked) return route.fulfill({ status: 400, headers: cors, json: { error: 'invalid_grant' } });
    tokens += 1;
    return route.fulfill({ headers: cors, json: { access_token: `invented-access-${tokens}`, refresh_token: 'invented-refresh', expires_in: 3600 } });
  });
  await context.route('https://api.spotify.com/**', (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (request.method() !== 'GET') {
      const body = request.postDataJSON() as { context_uri?: string } | null;
      asked.push([request.method(), new URL(request.url()).pathname, body?.context_uri].filter(Boolean).join(' '));
      return route.fulfill({ status: 204, headers: cors });
    }
    if (spotify.revoked) return route.fulfill({ status: 401, headers: cors, json: {} });
    if (new URL(request.url()).pathname === '/v1/me/playlists') {
      return route.fulfill({ headers: cors, json: { items: [{ id: 'inventedWire', name: 'Invented Wire Warm-up' }], next: null } });
    }
    return route.fulfill({
      headers: cors,
      json: {
        is_playing: true,
        device: { is_restricted: false },
        actions: { disallows: {} },
        item: { type: 'track', name: 'Invented Over The Wire', explicit: false, artists: [{ name: 'Fixture Five' }], external_urls: { spotify: 'https://open.spotify.com/track/invented' }, album: { images: [] } },
      },
    });
  });
  return spotify;
}

test('the real adapter connects with PKCE and controls the active device', async ({ page, context }) => {
  const spotify = await answerSpotify(context);
  await signIn(page, REAL_URL);
  await button(page, 'Connect Spotify').tap();
  await expect(card(page).getByText('Invented Over The Wire')).toBeVisible();
  // Spotify only returns to the registered address. The app shows the section from there.
  expect(page.url()).toBe(`${REAL_URL}/settings/music`);
  expect(spotify.consent!.get('redirect_uri')).toBe(`${REAL_URL}/settings`);
  expect(spotify.consent!.get('code_challenge_method')).toBe('S256');
  expect(await stored(page)).not.toMatch(/invented-|spotify/i);

  await startWorkout(page);
  await button(page, 'Pause music').tap();
  await expect(button(page, 'Play music')).toBeVisible();
  expect(spotify.asked).toEqual(['authorization_code', 'PUT /v1/me/player/pause']);

  spotify.revoked = true;
  // The next poll is due 15 seconds after an answer, which arrives in real time.
  await expect(async () => {
    await advance(page, 5);
    await expect(player(page).getByText('Spotify is disconnected.', { exact: true })).toBeVisible({ timeout: 200 });
  }).toPass();
  await expect(player(page).getByText('Spotify is disconnected.', { exact: true })).toBeVisible();
  await button(page, 'Nailed it').tap();
  await expect.poll(() => logged(page)).toEqual(['squat-1']);

  // Nothing is left to come back to.
  await page.reload();
  await expect(h1(page, 'Rest')).toBeVisible();
  await expect(player(page)).toHaveCount(0);
  expect(outside).toEqual([]);
});

test('a reload mid-workout keeps music and playlists, and signing out deletes them', async ({ page, context }) => {
  const spotify = await answerSpotify(context);
  const kept = () => page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name).includes('spark-music'));
  await signIn(page, REAL_URL);
  await button(page, 'Connect Spotify').tap();
  await expect(card(page).getByText('Invented Over The Wire')).toBeVisible();
  await card(page).getByRole('combobox', { name: /^Easy/ }).selectOption('Invented Wire Warm-up');
  await page.reload();
  await expect(card(page).getByRole('combobox', { name: /^Easy/ })).toHaveValue('inventedWire');
  expect(await stored(page)).not.toMatch(/invented|spotify/i);

  await goTo(page, 'Today');
  await button(page, 'Play Invented Wire Warm-up').tap();
  await expect.poll(() => spotify.asked.at(-1)).toBe('PUT /v1/me/player/play spotify:playlist:inventedWire');
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
  await page.reload();
  await expect(player(page).getByText('Invented Over The Wire')).toBeVisible();
  expect(spotify.asked.filter((what) => what === 'authorization_code')).toHaveLength(1);

  await page.goto(`${REAL_URL}/settings`);
  expect(await kept()).toBe(true);
  await button(page, 'Sign out').tap();
  await expect(button(page, 'Continue as Borealis')).toBeVisible();
  await expect.poll(kept).toBe(false);
  await button(page, 'Continue as Borealis').tap();
  await openSection(page, 'Music');
  await expect(button(page, 'Connect Spotify')).toBeVisible();
  expect(outside).toEqual([]);
});

test('a module that cannot load leaves the app whole', async ({ page, context }) => {
  await context.route(/\/src\/music\/Music\.tsx/, (route) => route.abort());
  await page.goto(APP_URL);
  await button(page, 'Continue as Aurora').tap();
  await button(page, 'Start workout').tap();
  await button(page, 'Nailed it').tap();
  await expect(h1(page, 'Rest')).toBeVisible();
  await expect(player(page)).toHaveCount(0);
  await expect.poll(() => logged(page)).toEqual(['squat-1']);
});

test('the playground shows the player in every simulated state', async ({ page, baseURL }) => {
  // The playground loads on demand, and React shows it on a timer that a stopped clock would hold.
  await page.clock.resume();
  await page.goto(`${baseURL}/playground`);
  const preview = page.getByRole('region', { name: 'Music player', exact: true });
  await expect(preview.getByText(FIRST)).toBeVisible();
  for (const [choice, text] of [
    ['No device', 'Start music in Spotify, then tap again.'],
    ['Podcast', 'Controls work with songs only.'],
    ['No Premium', 'Playback control needs Spotify Premium.'],
    ['Expired', 'Spotify is disconnected.'],
    ['No access', 'This Spotify account has no access to Spark’s music test. It is disconnected.'],
    ['Rate limit', 'Spotify asked for a pause. Controls return soon.'],
    ['Spotify down', 'Spotify is not answering.'],
  ] as const) {
    await button(page, choice).tap();
    await expect(preview.getByText(text, { exact: true })).toBeVisible();
  }
  await button(page, 'Restricted').tap();
  await expect(preview.getByText(FIRST)).toBeVisible();
  await expect(button(page, 'Pause music')).toBeDisabled();
  await button(page, 'Playing').tap();
  await expect(button(page, 'Pause music')).toBeEnabled();
  expect(await fitsWidth(page)).toBe(true);
  await preview.screenshot({ path: 'docs/evidence/issue-17/playground.png', animations: 'disabled' });
  expect(outside).toEqual([]);
});

test('without a client ID there is no music at all', async ({ page, baseURL }) => {
  const loaded: string[] = [];
  page.on('request', (request) => loaded.push(request.url()));
  await page.goto(`${baseURL}/settings`);
  await expect(button(page, 'Sign out')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Music/ })).toHaveCount(0);
  await page.goto(`${baseURL}/settings/music`);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeVisible();
  expect(loaded.filter((url) => /\/src\/music\/Music\.tsx|spotify\.com/.test(url))).toEqual([]);
});
