import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { build, preview, type PreviewServer } from 'vite';

// A production build with its service worker, on one origin with the API, as deployed. The build goes
// to a folder of its own: it can sign in fictional athletes, so it must never be the one to deploy.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1008}`;
const APP_URL = `http://127.0.0.1:${base + 2008}`;
// An earlier spec's dev server leaves NODE_ENV at `development` in this process.
const ENV = { NODE_ENV: 'production', VITE_API_URL: '/api', VITE_AUTH_MODE: 'local', VITE_E2E_AUTH: 'dev' };
const NOW = '2030-03-13T15:00:00.000Z';

let api: ChildProcess;
let app: PreviewServer;
/** Cuts the app off from the API, whatever the browser thinks of its connection. */
let apiDown = false;

test.describe.configure({ mode: 'default' });

test.beforeAll(async () => {
  test.setTimeout(60_000);
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1008), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  const outDir = '../test-results/issue-8-dist';
  const shared = { root: 'app', configFile: 'app/vite.config.ts', logLevel: 'error' } as const;
  await build({ ...shared, build: { outDir, emptyOutDir: true } });
  app = await preview({
    ...shared,
    build: { outDir },
    plugins: [
      {
        name: 'cut-the-api',
        configurePreviewServer: ({ middlewares }) =>
          void middlewares.use((request, _response, next) => {
            if (apiDown && request.url?.startsWith('/api')) request.socket.destroy();
            else next();
          }),
      },
    ],
    preview: {
      host: '127.0.0.1',
      port: base + 2008,
      strictPort: true,
      proxy: { '/api': { target: API_URL, rewrite: (path) => path.replace(/^\/api/, '') } },
    },
  });
  await expect.poll(() => fetch(`${API_URL}/health`).then((r) => r.status, () => 0), { timeout: 15_000 }).toBe(200);
});

test.afterAll(async () => {
  api.kill();
  await app.close();
  for (const name of Object.keys(ENV)) delete process.env[name];
});

const dev = (path: string, body: object = {}) => fetch(`${API_URL}${path}`, { method: 'POST', body: JSON.stringify(body) });

test.beforeEach(async ({ context }) => {
  apiDown = false;
  await dev('/__dev/clock', { now: NOW });
  await dev('/__dev/reset');
  await context.clock.install({ time: new Date(NOW) });
  await context.clock.pauseAt(new Date(NOW));
});

async function advance(page: Page, seconds: number) {
  await dev('/__dev/clock', { advanceSeconds: seconds });
  await page.clock.runFor(seconds * 1000);
}
async function disconnect(context: BrowserContext) {
  apiDown = true;
  await context.setOffline(true);
}
async function connect(context: BrowserContext) {
  apiDown = false;
  await context.setOffline(false);
}

/** Exact, so that it cannot match a longer name on the screen being left. */
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const h1 = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name, exact: typeof name === 'string' });
const restTimer = (page: Page) => page.getByRole('timer', { name: 'Rest left' });
const sessionId = (page: Page) => new URL(page.url()).pathname.split('/')[2]!;

async function shot(page: Page, name: string) {
  await expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending').catch(() => undefined);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `docs/evidence/issue-8/${name}.png`, animations: 'disabled' });
}

async function request<T>(path: string, init: { method?: string; body?: object } = {}): Promise<T> {
  const { token } = (await (await dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  const response = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(init.body && { body: JSON.stringify(init.body) }),
  });
  expect(response.ok, `${path}: ${response.status}`).toBe(true);
  return (await response.json()) as T;
}
interface View {
  results: { targetId: string; status: string; reps?: number; revision: number }[];
  setRevisions: Record<string, number>;
}

/** Everything that the page's origin holds: databases, caches and web storage. */
const stored = (page: Page) =>
  page.evaluate(async () => {
    const databases: Record<string, Record<string, unknown[]>> = {};
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(name!);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(new Error('open failed'));
      });
      const stores: Record<string, unknown[]> = {};
      for (const store of db.objectStoreNames) {
        stores[store] = await new Promise((resolve) => {
          const all = db.transaction(store).objectStore(store).getAll();
          all.onsuccess = () => resolve(all.result as unknown[]);
        });
      }
      db.close();
      databases[name!] = stores;
    }
    const cached: string[] = [];
    for (const name of await caches.keys()) {
      for (const { url } of await (await caches.open(name)).keys()) cached.push(new URL(url).pathname);
    }
    return { databases, cached, web: JSON.stringify(localStorage) };
  });
const queue = async (page: Page) => Object.values((await stored(page)).databases).flatMap(({ queue }) => queue as { status: string }[]);
const queued = (page: Page) => expect.poll(() => queue(page).then((entries) => entries.length));

async function signIn(page: Page, athlete: 'Aurora' | 'Borealis') {
  await page.goto(APP_URL);
  await button(page, `Continue as ${athlete}`).tap();
  await expect(h1(page, 'Today')).toBeVisible();
}
/** The worker controls the page and today's workout is on the device. */
async function ready(page: Page) {
  await expect(button(page, 'Start workout')).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
  });
  await expect.poll(async () => JSON.stringify((await stored(page)).databases)).toContain('"today"');
  await advance(page, 5);
}
async function openSet(page: Page, name: string) {
  await button(page, 'Plan').tap();
  await button(page, 'Expand all').tap();
  await button(page, name).tap();
}
const BENCH = 'Go to this set: Bench press, round 1';

test('a superset survives a lost connection, a correction, a closed app and two replays', async ({ page, context }) => {
  test.setTimeout(45_000);
  await signIn(page, 'Aurora');
  await ready(page);

  // Everything from here to the reconnection happens without a connection.
  await disconnect(context);
  await page.reload();
  await expect(h1(page, 'Today')).toBeVisible();
  await expect(page.getByText('Offline — saved on this phone')).toBeVisible();
  await expect(button(page, 'Start workout')).toBeVisible();
  await shot(page, 'offline-today');

  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
  await openSet(page, BENCH);
  await expect(h1(page, 'Bench and row')).toBeVisible();
  await shot(page, 'offline-logging');
  await button(page, 'Nailed it').tap();
  await expect(restTimer(page)).toBeVisible();
  await button(page, 'Plan').tap();
  await button(page, /^Correct Bench press, round 1\. Logged 5 reps/).tap();
  await button(page, 'Reps: 1 less').tap();
  await button(page, 'Save correction').tap();
  await expect(button(page, /^Correct Bench press, round 1\. Logged 4 reps/)).toBeVisible();
  await button(page, 'Back to workout').tap();
  await advance(page, 5);
  await expect(restTimer(page)).toHaveText('0:15');
  await expect(page.getByText('3 changes are not sent yet.')).toBeVisible();
  await shot(page, 'unsynced-count');
  const url = page.url();
  await queued(page).toBeGreaterThanOrEqual(3);

  // The app is closed and opened again.
  await page.close();
  page = await context.newPage();
  await advance(page, 4);
  await page.goto(url);
  await expect(h1(page, 'Switch moves')).toBeVisible();
  await expect(restTimer(page)).toHaveText('0:11');
  await shot(page, 'restored-rest');
  expect((await request<{ kind: string }>('/today')).kind).toBe('workout');

  const operations = await stored(page);
  await connect(context);
  await queued(page).toBe(0);
  await expect(page.getByText(/not sent yet|Offline/)).toHaveCount(0);

  // Second replay: the same queue once more, as after a crash between the answer and its removal.
  await page.goto(`${APP_URL}/icons/icon-192.png`);
  await page.evaluate(async (databases) => {
    for (const [name, { queue }] of Object.entries(databases)) {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const open = indexedDB.open(name);
        open.onsuccess = () => resolve(open.result);
      });
      const write = db.transaction('queue', 'readwrite');
      for (const entry of queue!) write.objectStore('queue').put(entry);
      await new Promise((resolve) => (write.oncomplete = resolve));
      db.close();
    }
  }, operations.databases);
  await queued(page).toBeGreaterThanOrEqual(3);
  await page.goto(url);
  await queued(page).toBe(0);

  const id = sessionId(page);
  const view = await request<View>(`/sessions/${id}`);
  expect(view.results).toHaveLength(1);
  expect(view.results[0]).toMatchObject({ targetId: 'bench-1', reps: 4, revision: 2 });
  const { exceptions } = await request<{ exceptions: { target: { reps: number }; result: { reps: number } }[] }>(`/sessions/${id}/exceptions`);
  expect(exceptions).toHaveLength(1);
  expect(exceptions[0]).toMatchObject({ target: { reps: 5 }, result: { reps: 4 } });
});

test('a rest that ended while the app was closed shows as done, and credits nothing', async ({ page, context }) => {
  await signIn(page, 'Aurora');
  await ready(page);
  await button(page, 'Start workout').tap();
  await button(page, 'Nailed it').tap();
  await queued(page).toBe(0);
  const url = page.url();
  await disconnect(context);
  await page.close();
  page = await context.newPage();
  await advance(page, 600);
  await page.goto(url);
  await expect(page.getByText('Set 2 of 4').or(page.getByText('Then set 2 of 4')).first()).toBeVisible();
  await expect(restTimer(page).filter({ hasText: /-/ })).toHaveCount(0);
  await connect(context);
  expect(Object.keys((await request<View>(`/sessions/${sessionId(page)}`)).setRevisions)).toEqual(['squat-1']);
});

test('a change from another device is put to the athlete', async ({ page, context }) => {
  await signIn(page, 'Aurora');
  await ready(page);
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
  await queued(page).toBe(0);
  const id = sessionId(page);
  await disconnect(context);
  await button(page, 'Nailed it').tap();
  await request(`/sessions/${id}/sets/squat-1`, {
    method: 'PUT',
    body: { operationId: 'other-device-1', expectedRevision: 0, payload: { actual: { reps: 6 } } },
  });
  await connect(context);
  await expect(page.getByText(/changed on another device/)).toBeVisible();
  await shot(page, 'conflict');
  // At 200% text it still fits, and logging stays within reach.
  const large = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await button(page, 'Use mine').boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await large.evaluate((node) => (node as Element).remove());
  expect((await request<View>(`/sessions/${id}`)).results).toMatchObject([{ reps: 6, revision: 1 }]);
  // Other sets go on meanwhile.
  await button(page, 'Skip rest').tap();
  await button(page, 'Nailed it').tap();
  await expect.poll(async () => (await request<View>(`/sessions/${id}`)).results.length).toBe(2);
  await button(page, 'Use mine').tap();
  await queued(page).toBe(0);
  expect((await request<View>(`/sessions/${id}`)).results.find(({ targetId }) => targetId === 'squat-1')).toMatchObject({ reps: 8, revision: 2 });
});

test('signing out offline warns, and the next athlete finds nothing', async ({ page, context }) => {
  await signIn(page, 'Aurora');
  await ready(page);
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
  await queued(page).toBe(0);
  await disconnect(context);
  await button(page, 'Nailed it').tap();
  await button(page, 'Menu').tap();
  await page.getByRole('link', { name: 'Back to Today' }).tap();
  await page.getByRole('link', { name: 'Settings', exact: true }).tap();
  await button(page, 'Sign out').tap();
  const dialog = page.getByRole('dialog', { name: 'Not everything is sent' });
  await expect(dialog).toContainText('Back squat, set 1: 8 reps · 95 lb');
  await shot(page, 'sign-out-warning');
  await dialog.getByRole('button', { name: 'Stay signed in', exact: true }).tap();
  await queued(page).toBeGreaterThanOrEqual(1);

  await button(page, 'Sign out').tap();
  await dialog.getByRole('button', { name: 'Sign out and delete', exact: true }).tap();
  await expect(button(page, 'Continue as Borealis')).toBeVisible();
  await expect.poll(async () => Object.keys((await stored(page)).databases)).toEqual([]);

  await connect(context);
  await button(page, 'Continue as Borealis').tap();
  await page.getByRole('link', { name: 'Today', exact: true }).tap();
  await expect(h1(page, 'Today')).toBeVisible();
  await expect(page.getByText(/Resume|not sent yet|on this phone/)).toHaveCount(0);
  await expect.poll(async () => Object.keys((await stored(page)).databases).length).toBe(1);
  await shot(page, 'other-account-today');
  const { databases, cached, web } = await stored(page);
  expect(Object.keys(databases)[0]).toContain('borealis');
  expect(databases[Object.keys(databases)[0]!]!.queue).toEqual([]);
  expect(JSON.stringify(databases) + web).not.toContain('aurora');
  expect(cached.filter((path) => !/^\/(index\.html|manifest\.webmanifest|(assets|icons|sprites)\/)/.test(path))).toEqual([]);
});

test('unsent work survives a visit that cannot read it, even if the session then ends', async ({ page, context }) => {
  // A failing disk, for as long as the flag is there.
  await context.addInitScript(() => {
    if (!sessionStorage.getItem('e2e:unreadable')) return;
    IDBObjectStore.prototype.getAll = () => {
      throw new DOMException('Synthetic failure', 'UnknownError');
    };
  });
  const unreadable = (on: boolean) => page.evaluate((value) => sessionStorage.setItem('e2e:unreadable', value), on ? '1' : '');
  await signIn(page, 'Aurora');
  await ready(page);
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
  await queued(page).toBe(0);
  const id = sessionId(page);
  await disconnect(context);
  await button(page, 'Nailed it').tap();
  await queued(page).toBeGreaterThanOrEqual(1);

  await unreadable(true);
  await page.goto(`${APP_URL}/settings`);
  await expect(page.getByText(/could not read what this phone saved earlier/)).toBeVisible();
  await expect(page.getByText('Offline', { exact: true })).toBeVisible();
  await button(page, 'Sign out').tap();
  const dialog = page.getByRole('dialog', { name: 'Earlier changes may be waiting' });
  await expect(dialog).toBeVisible();
  await shot(page, 'unreadable-sign-out');
  await dialog.getByRole('button', { name: 'Stay signed in', exact: true }).tap();
  await shot(page, 'unreadable-notice');
  const large = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await large.evaluate((node) => (node as Element).remove());

  await page.evaluate(() => localStorage.setItem('spark:dev-athlete', ''));
  await page.goto(APP_URL);
  await expect(button(page, 'Continue as Aurora')).toBeVisible();
  await unreadable(false);
  await page.reload();
  await connect(context);
  await button(page, 'Continue as Aurora').tap();
  await expect.poll(async () => (await request<View>(`/sessions/${id}`)).results.length).toBe(1);
});

test('unsent work of a session that ended by itself waits for its owner alone', async ({ page, context }) => {
  await signIn(page, 'Aurora');
  await ready(page);
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
  await queued(page).toBe(0);
  const id = sessionId(page);
  await disconnect(context);
  await button(page, 'Nailed it').tap();
  await queued(page).toBeGreaterThanOrEqual(1);
  // As after a revoked sign-in: nobody was asked.
  await page.evaluate(() => localStorage.setItem('spark:dev-athlete', ''));
  await page.goto(APP_URL);
  await connect(context);
  await button(page, 'Continue as Borealis').tap();
  await expect(h1(page, 'Today')).toBeVisible();
  await expect(page.getByText(/Resume|not sent yet|on this phone/)).toHaveCount(0);
  await advance(page, 60);
  expect((await request<View>(`/sessions/${id}`)).results).toEqual([]);

  await page.evaluate(() => localStorage.setItem('spark:dev-athlete', ''));
  await signIn(page, 'Aurora');
  await expect.poll(async () => (await request<View>(`/sessions/${id}`)).results.length).toBe(1);
});
