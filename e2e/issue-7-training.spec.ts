import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// The shared Playwright server runs the app without an API, so this spec starts its own pair,
// on ports of its own because specs may run side by side.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1007}`;
const APP_URL = `http://127.0.0.1:${base + 2007}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };
// A Wednesday morning. The API and the browser share this clock, and it moves only when told to.
const NOW = '2030-03-13T15:00:00.000Z';

let api: ChildProcess;
let app: ViteDevServer;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1007), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    cacheDir: '../test-results/vite-issue-7',
    server: { host: '127.0.0.1', port: base + 2007, strictPort: true },
    logLevel: 'warn',
  });
  await app.listen();
  await expect.poll(() => fetch(`${API_URL}/health`).then((r) => r.status, () => 0), { timeout: 15_000 }).toBe(200);
});

test.afterAll(async () => {
  api.kill();
  await app.close();
  for (const name of Object.keys(ENV)) delete process.env[name];
});

const dev = (path: string, body: object = {}) => fetch(`${API_URL}${path}`, { method: 'POST', body: JSON.stringify(body) });

test.beforeEach(async ({ page }) => {
  await dev('/__dev/clock', { now: NOW });
  await dev('/__dev/reset');
  await page.clock.install({ time: new Date(NOW) });
  await page.clock.pauseAt(new Date(NOW));
});

/** Moves both clocks. `runFor` fires every tick on the way; nothing really waits. */
async function advance(page: Page, seconds: number) {
  await dev('/__dev/clock', { advanceSeconds: seconds });
  await page.clock.runFor(seconds * 1000);
}

/** Exact, so that it cannot match a longer name on the screen being left. */
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const h1 = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name, exact: typeof name === 'string' });
const restTimer = (page: Page) => page.getByRole('timer', { name: 'Rest left' });
const figures = (page: Page) => page.getByTestId('figures');
const sparkDrawn = (page: Page) => expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending');
/** Every change has reached the API, so a direct read of it sees the same thing. */
const synced = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        for (const { name } of await indexedDB.databases()) {
          const waiting = await new Promise<number>((resolve) => {
            const open = indexedDB.open(name!);
            open.onsuccess = () => {
              const count = open.result.transaction('queue').objectStore('queue').count();
              count.onsuccess = () => (open.result.close(), resolve(count.result));
            };
          });
          if (waiting > 0) return false;
        }
        return true;
      }),
    )
    .toBe(true);

async function shot(page: Page, name: string, fullPage = false) {
  await sparkDrawn(page).catch(() => undefined);
  // The dock would be captured across the middle of a full-page image.
  const style = fullPage ? await page.addStyleTag({ content: '.dock { position: static !important; }' }) : undefined;
  await page.screenshot({ path: `docs/evidence/issue-7/${name}.png`, animations: 'disabled', fullPage });
  await style?.evaluate((node) => (node as Element).remove());
}

async function start(page: Page) {
  await page.goto(APP_URL);
  await button(page, 'Continue as Aurora').tap();
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
}

const sessionId = (page: Page) => new URL(page.url()).pathname.split('/')[2]!;

async function read<T>(path: string): Promise<T> {
  const { token } = (await (await dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  return (await (await fetch(`${API_URL}${path}`, { headers: { authorization: `Bearer ${token}` } })).json()) as T;
}
interface Result {
  targetId: string;
  status: string;
  reps?: number;
  durationSeconds?: number;
  effort?: string;
  load?: { value: number };
  revision: number;
}
const resultsOf = async (page: Page) => {
  await synced(page);
  const { results } = await read<{ results: Result[] }>(`/sessions/${sessionId(page)}`);
  return Object.fromEntries(results.map((result) => [result.targetId, result]));
};

async function overlap(a: Locator, b: Locator): Promise<boolean> {
  const [p, q] = [(await a.boundingBox())!, (await b.boundingBox())!];
  return p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
}

/** Spark stays off the figures and every control. Nothing scrolls sideways. */
async function clear(page: Page) {
  // Longer views pass under the opaque dock on the way. At the end, everything has its own place.
  const from = await page.evaluate(() => {
    const { scrollY } = window;
    window.scrollTo(0, document.body.scrollHeight);
    return scrollY;
  });
  const spark = page.getByTestId('spark').first();
  const others = [...(await figures(page).all()), ...(await page.getByRole('timer').all()), ...(await page.getByRole('button').all())];
  for (const other of others) {
    if ((await other.isVisible()) && (await overlap(spark, other))) {
      throw new Error(`Spark covers ${await other.innerText()}`);
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate((y) => window.scrollTo(0, y), from);
}
const tall = async (locator: Locator) => expect((await locator.boundingBox())!.height).toBeGreaterThanOrEqual(48);

const nail = (page: Page) => button(page, 'Nailed it').tap();
const skipRest = (page: Page) => button(page, 'Skip rest').tap();

test('Aurora trains a whole workout', async ({ page }) => {
  test.setTimeout(90_000);
  await start(page);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.getByText('Set 1 of 4')).toBeVisible();

  // One tap logs the target and starts the rest.
  await nail(page);
  await expect(h1(page, 'Rest')).toBeVisible();
  await expect(restTimer(page)).toHaveText('1:00');
  await expect(page.locator('.last')).toContainText('8 reps · 95 lb');
  await expect(button(page, 'Undo')).toBeVisible();
  await clear(page);
  await shot(page, 'undo');
  expect((await resultsOf(page))['squat-1']).toMatchObject({ status: 'completed', reps: 8, load: { value: 95 } });

  // Extend, then reload in the middle.
  await advance(page, 20);
  await expect(restTimer(page)).toHaveText('0:40');
  await button(page, '+30 s').tap();
  await expect(restTimer(page)).toHaveText('1:10');
  await synced(page);
  await advance(page, 10);
  await page.reload();
  await expect(restTimer(page)).toHaveText('1:00');
  await expect(page.getByText('Then set 2 of 4')).toBeVisible();

  // Effort belongs to the set just done. The first one goes without.
  await skipRest(page);
  await expect(figures(page)).toHaveText('155 lb× 5');
  await expect(page.getByText(/Last time/)).toContainText('155 lb × 5 · Fri, Mar 8');
  await tall(button(page, 'Nailed it'));
  await tall(button(page, 'Adjust'));
  await tall(button(page, 'Skip set'));
  await clear(page);
  await shot(page, 'solo');
  await nail(page);
  await button(page, 'Hard').tap();
  await expect(button(page, 'Hard')).toHaveAttribute('aria-pressed', 'true');
  await clear(page);
  await shot(page, 'rest');
  let results = await resultsOf(page);
  expect(results['squat-1']).not.toHaveProperty('effort');
  expect(results['squat-2']).toMatchObject({ effort: 'hard', reps: 5 });

  // The last 15 seconds preview the next intensity. More rest takes it back.
  const spark = page.getByTestId('spark').first();
  await expect(spark).toHaveAttribute('data-energy', 'chill');
  await advance(page, 106);
  await expect(restTimer(page)).toHaveText('0:14');
  await expect(spark).toHaveAttribute('data-energy', 'ember');
  await expect(page.getByText('Next: Ember')).toBeVisible();
  await clear(page);
  await shot(page, 'rest-preview');
  await button(page, '+15 s').tap();
  await expect(spark).toHaveAttribute('data-energy', 'chill');

  // Rest runs out while the app is closed: nothing is logged, and nothing is negative.
  await synced(page);
  await page.goto('about:blank');
  await dev('/__dev/clock', { advanceSeconds: 600 });
  await page.clock.fastForward(600_000);
  await page.goBack();
  await expect(page.getByText('Rest is done. Start when you are ready.')).toBeVisible();
  await expect(figures(page)).toHaveText('175 lb× 5');
  expect(Object.keys(await resultsOf(page))).toHaveLength(2);

  // Pause and resume keep the remaining time.
  await nail(page);
  await advance(page, 30);
  await expect(restTimer(page)).toHaveText('2:00');
  await button(page, 'Pause').tap();
  await expect(h1(page, 'Paused')).toBeVisible();
  await advance(page, 300);
  await expect(figures(page)).toHaveText('2:00');
  await shot(page, 'paused');
  await button(page, 'Resume').tap();
  await expect(restTimer(page)).toHaveText('2:00');
  await advance(page, 5);
  await expect(restTimer(page)).toHaveText('1:55');
  await skipRest(page);

  // A heavier single set than ever: one record, celebrated once.
  await button(page, 'Adjust').tap();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('textbox', { name: /^Weight/ })).toHaveValue('195');
  await expect(drawer.getByRole('textbox', { name: /^Reps/ })).toHaveValue('3');
  await drawer.getByRole('button', { name: 'Weight: 5 more', exact: true }).tap();
  await tall(drawer.getByRole('button', { name: 'Weight: 5 more', exact: true }));
  await shot(page, 'adjust');
  await button(page, 'Save set').tap();
  await expect(page.locator('.record')).toContainText('200 lb');
  await expect(spark).toHaveAttribute('data-clip', 'record-sneeze');
  await clear(page);
  await shot(page, 'record');
  await advance(page, 4);
  await expect(spark).not.toHaveAttribute('data-clip', 'record-sneeze');
  await page.reload();
  await expect(page.locator('.record')).toBeVisible();
  await expect(spark).not.toHaveAttribute('data-clip', 'record-sneeze');
  await skipRest(page);

  // Both moves stay on screen through a round, with a short switch and then the round rest.
  await expect(h1(page, 'Bench and row')).toBeVisible();
  const moves = page.getByRole('list', { name: 'Moves in round 1' }).getByRole('listitem');
  await expect(moves).toHaveCount(2);
  await expect(moves.nth(0)).toHaveAttribute('aria-current', 'step');
  await clear(page);
  await shot(page, 'superset');
  await nail(page);
  await expect(h1(page, 'Switch moves')).toBeVisible();
  await expect(restTimer(page)).toHaveText('0:20');
  await expect(moves).toHaveCount(2);
  await expect(moves.nth(0)).toContainText('Done');
  await expect(moves.nth(1)).toHaveAttribute('aria-current', 'step');
  await clear(page);
  await shot(page, 'superset-switch');
  await skipRest(page);
  await nail(page);
  await expect(h1(page, 'Round rest')).toBeVisible();
  await expect(restTimer(page)).toHaveText('2:00');

  // Correct the bench set from 5 to 4 in the plan. The timer keeps going and the target stays.
  await button(page, 'Plan').tap();
  await advance(page, 10);
  await button(page, /^Correct Bench press, round 1\. Logged 5 reps/).tap();
  await expect(drawer.getByRole('textbox', { name: /^Reps/ })).toHaveValue('5');
  await drawer.getByRole('button', { name: 'Reps: 1 less', exact: true }).tap();
  await button(page, 'Save correction').tap();
  const corrected = button(page, /^Correct Bench press, round 1\. Logged 4 reps/);
  await expect(corrected).toBeVisible();
  await expect(corrected.locator('xpath=..')).toContainText('5 reps · 100 lb');
  await corrected.scrollIntoViewIfNeeded();
  await shot(page, 'plan-corrected');
  await button(page, 'Back to workout').tap();
  await expect(restTimer(page)).toHaveText('1:50');
  await skipRest(page);

  // Zero reps is a real result. Undo returns to the set.
  await button(page, 'Adjust').tap();
  await drawer.getByRole('textbox', { name: /^Reps/ }).fill('0');
  await button(page, 'Save set').tap();
  await expect(page.locator('.last')).toContainText('0 reps · 100 lb');
  expect((await resultsOf(page))['bench-2']).toMatchObject({ status: 'completed', reps: 0 });
  await button(page, 'Undo').tap();
  await expect(page.getByText('Round 2 of 3')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Moves in round 2' }).getByRole('listitem').nth(0)).toHaveAttribute('aria-current', 'step');
  expect(await resultsOf(page)).not.toHaveProperty('bench-2');
  for (let set = 0; set < 4; set += 1) {
    await nail(page);
    await skipRest(page);
  }

  // The circuit's interval counts down, stops at zero and waits to be confirmed.
  await expect(h1(page, 'Plank')).toBeVisible();
  await expect(page.getByText('Round 1 of 2 · Move 1 of 2')).toBeVisible();
  await expect(page.getByText('Up next')).toBeVisible();
  await button(page, 'Start timer').tap();
  await advance(page, 21);
  const interval = page.getByRole('timer', { name: 'Time left, Plank' });
  await expect(interval).toHaveText('0:24');
  await clear(page);
  await shot(page, 'circuit');
  await advance(page, 40);
  await expect(interval).toHaveText('0:00');
  await expect(page.getByText('Time. Log what you did.')).toBeVisible();
  expect(await resultsOf(page)).not.toHaveProperty('plank-1');
  await nail(page);
  await expect(restTimer(page)).toHaveText('0:10');
  await skipRest(page);
  await expect(h1(page, 'Farmer carry')).toBeVisible();
  await clear(page);
  await nail(page);
  await expect(h1(page, 'Round rest')).toBeVisible();
  await skipRest(page);
  await nail(page);
  await skipRest(page);
  await nail(page);

  await expect(page.getByText('Workout done')).toBeVisible();
  await expect(page.getByText('of 14')).toBeVisible();
  const different = page.getByRole('region', { name: 'Different from plan' });
  await expect(different).toContainText('Bench press, round 1');
  await expect(different).toContainText('4 reps, planned 5');
  await expect(page.getByRole('region', { name: 'New records' })).toContainText('200 lb');
  await button(page, 'Better').tap();
  await expect(button(page, 'Better')).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'recap', true);

  results = await resultsOf(page);
  expect(Object.keys(results)).toHaveLength(14);
  expect(results['bench-1']).toMatchObject({ reps: 4, revision: 2 });
  expect(results['plank-1']).toMatchObject({ durationSeconds: 45 });
  for (const id of ['squat-1', 'bench-1', 'plank-1']) expect(results[id]).not.toHaveProperty('effort');
  const { exceptions } = await read<{ exceptions: { targetId: string; target: { reps: number }; result: Result; differences: object[] }[] }>(
    `/sessions/${sessionId(page)}/exceptions`,
  );
  const bench = exceptions.filter(({ targetId }) => targetId === 'bench-1');
  expect(bench).toHaveLength(1);
  expect(bench[0]).toMatchObject({ target: { reps: 5 }, result: { reps: 4 }, differences: [{ kind: 'reps', delta: -1 }] });

  await button(page, 'Done').tap();
  await expect(page.getByRole('heading', { name: 'Done: Strength builder' })).toBeVisible();
  await expect(page.getByRole('navigation')).toBeVisible();
});

test('finishing early and leaving both ask first', async ({ page }) => {
  await start(page);
  await nail(page);
  await button(page, 'Menu').tap();
  await shot(page, 'menu');
  await button(page, 'Leave it').tap();
  await button(page, 'Keep going').tap();
  await expect(restTimer(page)).toBeVisible();
  await button(page, 'Menu').tap();
  await button(page, 'Finish workout').tap();
  await button(page, 'Yes, finish').tap();
  await expect(page.getByText('13 not logged')).toBeVisible();

  await dev('/__dev/reset');
  await page.goto(APP_URL);
  await button(page, 'Start workout').tap();
  await button(page, 'Menu').tap();
  await button(page, 'Leave it').tap();
  await button(page, 'Yes, leave it').tap();
  await expect(h1(page, 'Today')).toBeVisible();
  await expect(page.getByText(/Left: Strength builder/)).toBeVisible();
});

test('a set logged without a connection is kept and sent later', async ({ page }) => {
  await start(page);
  await synced(page);
  await page.route(`${API_URL}/**`, (route) => route.abort());
  await nail(page);
  await expect(restTimer(page)).toHaveText('1:00');
  await expect(page.getByText('Saved on this phone. Waiting for a connection.')).toBeVisible();
  await clear(page);
  await shot(page, 'offline');
  await page.unroute(`${API_URL}/**`);
  // Reloading keeps the unsent set, and sends it once.
  await page.reload();
  await expect(restTimer(page)).toHaveText('1:00');
  expect((await resultsOf(page))['squat-1']).toMatchObject({ reps: 8, revision: 1 });
});

test('a set changed on another device is a conflict, not an overwrite', async ({ page }) => {
  await start(page);
  await synced(page);
  const { token } = (await (await dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  // The other device gets there while this phone's own log is on its way. Any earlier, and a background
  // reread may show its set first, so that the next tap rightly logs set 2.
  const others: number[] = [];
  await page.route(
    `${API_URL}/sessions/*/sets/squat-1`,
    async (route) => {
      const other = await fetch(route.request().url(), {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify({ operationId: 'other-device', expectedRevision: 0, payload: { actual: { reps: 6 } } }),
      });
      others.push(other.status);
      await route.continue();
    },
    { times: 1 },
  );
  await nail(page);
  await expect(page.getByRole('alert')).toContainText('There: 6 reps · 95 lb. Yours: 8 reps · 95 lb.');
  expect(others).toEqual([200]);
  expect((await read<{ results: Result[] }>(`/sessions/${sessionId(page)}`)).results).toMatchObject([{ reps: 6, revision: 1 }]);
  await expect(restTimer(page)).toBeVisible();
  await shot(page, 'conflict');
  await button(page, 'Use mine').tap();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect((await resultsOf(page))['squat-1']).toMatchObject({ reps: 8, revision: 2 });
});

test('a set that another device logged first shows as done, and the next one is up', async ({ page }) => {
  await start(page);
  await synced(page);
  const { token } = (await (await dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  const other = await fetch(`${API_URL}/sessions/${sessionId(page)}/sets/squat-1`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ operationId: 'other-device', expectedRevision: 0, payload: { actual: { reps: 6 } } }),
  });
  expect(other.status).toBe(200);
  await page.reload();
  await expect(page.getByText('Set 2 of 4')).toBeVisible();
  await nail(page);
  await expect(restTimer(page)).toBeVisible();
  const results = await resultsOf(page);
  expect(results['squat-1']).toMatchObject({ reps: 6, revision: 1 });
  expect(results['squat-2']).toMatchObject({ reps: 5, revision: 1 });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('works by keyboard at 200% text with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page);
  await shot(page, 'reduced-motion');
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await shot(page, 'large-text');
  await clear(page);
  await button(page, 'Nailed it').focus();
  await page.keyboard.press('Enter');
  await expect(h1(page, 'Rest')).toBeFocused();
  await shot(page, 'large-text-rest');
  await clear(page);
  await button(page, 'Skip rest').focus();
  await page.keyboard.press('Enter');
  await button(page, 'Adjust').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'large-text-adjust');
  await page.keyboard.press('Escape');
  await expect(button(page, 'Adjust')).toBeFocused();
});
