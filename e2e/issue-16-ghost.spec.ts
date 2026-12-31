import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// Its own API and app on ports of its own, like the other training specs.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1016}`;
const APP_URL = `http://127.0.0.1:${base + 2016}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };
const NOW = '2030-03-13T15:00:00.000Z';
const WEEK_AGO = '2030-03-06T15:00:00.000Z';
const SETS = ['bench-1', 'row-1', 'bench-2', 'row-2', 'bench-3', 'row-3'];

let api: ChildProcess;
let app: ViteDevServer;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1016), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    cacheDir: '../test-results/vite-issue-16',
    server: { host: '127.0.0.1', port: base + 2016, strictPort: true },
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

async function advance(page: Page, seconds: number) {
  await dev('/__dev/clock', { advanceSeconds: seconds });
  await page.clock.runFor(seconds * 1000);
}

async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const { token } = (await (await dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  expect(response.ok, `${method} ${path}: ${response.status}`).toBe(true);
  return (await response.json()) as T;
}

/** Last week's bench superset, logged through the API: nine minutes with every rest taken. */
async function trainLastWeek() {
  const { workout } = await request<{ workout: { phaseId: string } }>('/today');
  const after = (seconds: number) => new Date(Date.parse(WEEK_AGO) + seconds * 1000).toISOString();
  const write = (operationId: string, expectedRevision: number, payload: object) => ({ operationId, expectedRevision, payload });
  await dev('/__dev/clock', { now: after(900) });
  const start = { sessionId: 'earlier', phaseId: workout.phaseId, occurrenceId: 'day-6', at: after(0) };
  await request('/sessions', 'POST', write('e-start', 0, start));
  const position = { blockId: 'bench-block', round: 1, movementId: 'bench', targetId: 'bench-1' };
  await request('/sessions/earlier/execution', 'PUT', write('e-cursor', 0, { at: after(0), state: { stage: 'working', position } }));
  for (const [i, seconds] of [60, 120, 270, 330, 480, 540].entries()) {
    await request(`/sessions/earlier/sets/${SETS[i]}`, 'PUT', write(`e-${i}`, 0, { at: after(seconds) }));
  }
  await request('/sessions/earlier/complete', 'POST', write('e-end', 1, { at: after(600) }));
  await dev('/__dev/clock', { now: NOW });
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const lead = (page: Page) => page.getByTestId('ghost-lead');
const ghost = (page: Page) => page.locator('.ghost');
const sessionId = (page: Page) => new URL(page.url()).pathname.split('/')[2]!;

const queued = (page: Page) =>
  page.evaluate(async () => {
    let waiting = 0;
    for (const { name } of await indexedDB.databases()) {
      waiting += await new Promise<number>((resolve) => {
        const open = indexedDB.open(name!);
        open.onsuccess = () => {
          const count = open.result.transaction('queue').objectStore('queue').count();
          count.onsuccess = () => (open.result.close(), resolve(count.result));
        };
      });
    }
    return waiting;
  });
const synced = (page: Page) => expect.poll(() => queued(page)).toBe(0);

async function shot(page: Page, name: string, fullPage = false) {
  await expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending').catch(() => undefined);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const style = fullPage ? await page.addStyleTag({ content: '.dock { position: static !important; }' }) : undefined;
  await page.screenshot({ path: `docs/evidence/issue-16/${name}.png`, animations: 'disabled', fullPage });
  await style?.evaluate((node) => (node as Element).remove());
}

/** The log button is on screen, big enough, and nothing lies over its middle. */
async function oneTapAway(page: Page) {
  const nail = button(page, 'Nailed it');
  const box = (await nail.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(48);
  await expect(nail).toBeInViewport({ ratio: 1 });
  expect(
    await nail.evaluate((node) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
  ).toBe(true);
}

async function startWorkout(page: Page) {
  await page.goto(APP_URL);
  await button(page, 'Continue as Aurora').tap();
  await button(page, 'Start workout').tap();
  await expect(h1(page, 'Back squat')).toBeVisible();
}
async function goToBench(page: Page) {
  await button(page, 'Plan').tap();
  await button(page, 'Expand all').tap();
  await button(page, 'Go to this set: Bench press, round 1').tap();
  await expect(h1(page, 'Bench and row')).toBeVisible();
}
const nail = (page: Page) => button(page, 'Nailed it').tap();
const skipRest = (page: Page) => button(page, 'Skip rest').tap();

test('races last week set by set, holds through a pause and records a new best', async ({ page }) => {
  test.setTimeout(90_000);
  await trainLastWeek();
  await startWorkout(page);
  // Squats reach RPE 9, so they are never raced and say nothing about it.
  await expect(ghost(page)).toHaveCount(0);
  await goToBench(page);
  await expect(lead(page)).toHaveText('Even');
  await expect(ghost(page)).toContainText('Best 9:00 · Wed, Mar 6');
  await oneTapAway(page);
  await shot(page, 'race-start');

  await advance(page, 40);
  await nail(page);
  await expect(lead(page)).toHaveText('0:20 ahead');
  await skipRest(page);
  await oneTapAway(page);
  await shot(page, 'ahead');

  // A pause stops both sides.
  await button(page, 'Pause').tap();
  await advance(page, 600);
  await button(page, 'Resume').tap();
  await expect(lead(page)).toHaveText('0:20 ahead');

  // The ghost's own next set comes due, then passes.
  await advance(page, 90);
  await expect(lead(page)).toHaveText('0:10 behind');
  await oneTapAway(page);
  await shot(page, 'behind');
  await synced(page);
  await page.reload();
  await expect(lead(page)).toHaveText('0:10 behind');

  await nail(page);
  await skipRest(page);
  // Four quick sets. Each rest cut short still counts in full.
  for (let set = 0; set < 4; set += 1) {
    await advance(page, 10);
    await nail(page);
    if (set < 3) await skipRest(page);
  }
  await expect(lead(page)).toHaveText('New best by 2:10');
  await shot(page, 'new-best');

  await button(page, 'Menu').tap();
  await button(page, 'Finish workout').tap();
  await button(page, 'Yes, finish').tap();
  const races = page.getByRole('region', { name: 'Ghost races' });
  await expect(races).toContainText('Bench and row');
  await expect(races).toContainText('6:50 · New best by 2:10');
  await races.scrollIntoViewIfNeeded();
  await shot(page, 'recap', true);

  await synced(page);
  const { session } = await request<{ session: { blockStarts: { blockId: string }[] } }>(`/sessions/${sessionId(page)}`);
  expect(session.blockStarts.map(({ blockId }) => blockId)).toEqual(['squat-block', 'bench-block']);
});

test('an earlier run without block timing gives no ghost, and says why', async ({ page }) => {
  // The seeded sessions were saved without block timing.
  await startWorkout(page);
  await goToBench(page);
  await expect(ghost(page)).toHaveText(
    'No ghost. Earlier runs were saved without block timing, so there is no ghost yet. This run can set the mark.',
  );
  await oneTapAway(page);
  await shot(page, 'no-timing');
});

test('discomfort calls the race off', async ({ page }) => {
  await trainLastWeek();
  await startWorkout(page);
  await goToBench(page);
  await button(page, 'Adjust').tap();
  await button(page, 'Discomfort').tap();
  await button(page, 'Save set').tap();
  await expect(ghost(page)).toHaveText('Ghost race off. You reported discomfort. Stop or ease off as you need.');
  await expect(lead(page)).toHaveCount(0);
  await shot(page, 'called-off');
});

test('keeps racing and timing a workout that starts without a connection', async ({ page }) => {
  await trainLastWeek();
  await page.goto(APP_URL);
  await button(page, 'Continue as Aurora').tap();
  await expect(button(page, 'Start workout')).toBeVisible();
  const kept = () =>
    page.evaluate(async () => {
      for (const { name } of await indexedDB.databases()) {
        const found = await new Promise<boolean>((resolve) => {
          const open = indexedDB.open(name!);
          open.onsuccess = () => {
            const keys = open.result.transaction('reads').objectStore('reads').getAllKeys();
            keys.onsuccess = () => (open.result.close(), resolve(keys.result.some((key) => typeof key === 'string' && key.startsWith('ghosts-for:'))));
          };
        });
        if (found) return true;
      }
      return false;
    });
  await expect.poll(kept).toBe(true);
  await page.route(`${API_URL}/**`, (route) => route.abort());

  await button(page, 'Start workout').tap();
  // A start waits a few seconds for an answer before it goes ahead.
  await advance(page, 5);
  await expect(h1(page, 'Back squat')).toBeVisible();
  await goToBench(page);
  await expect(lead(page)).toHaveText('Even');
  await advance(page, 40);
  await nail(page);
  await expect(lead(page)).toHaveText('0:20 ahead');
  await page.reload();
  await expect(lead(page)).toHaveText('0:20 ahead');
  await shot(page, 'offline');

  await page.unroute(`${API_URL}/**`);
  await page.reload();
  await synced(page);
  const view = await request<{ execution: { blockStarts: { blockId: string; startedAt: string }[] } }>(`/sessions/${sessionId(page)}`);
  expect(view.execution.blockStarts.map(({ blockId }) => blockId)).toEqual(['squat-block', 'bench-block']);
});

test('reads at 200% text with reduced motion and works by keyboard', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await trainLastWeek();
  await startWorkout(page);
  await goToBench(page);
  await advance(page, 40);
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await shot(page, 'reduced-motion');
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await expect(lead(page)).toBeVisible();
  await oneTapAway(page);
  await shot(page, 'large-text');
  // Large text puts the set ahead of the race.
  const bench = (await page.getByRole('list', { name: 'Moves in round 1' }).boundingBox())!;
  expect(bench.y).toBeLessThan((await ghost(page).boundingBox())!.y);
  await ghost(page).scrollIntoViewIfNeeded();
  await shot(page, 'large-text-ghost');
  // The race takes no focus: the log button is reached and used as before.
  await expect(ghost(page).locator('button, a, input, [tabindex]')).toHaveCount(0);
  await button(page, 'Nailed it').focus();
  await page.keyboard.press('Enter');
  await expect(h1(page, 'Switch moves')).toBeFocused();
  await expect(lead(page)).toHaveText('0:20 ahead');
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await shot(page, 'large-text-rest');
});
