import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import type { Phase } from '@spark/domain';
import { createServer, type ViteDevServer } from 'vite';

/** A coach publishes an EMOM for today, and the athlete trains it. Data and clocks are simulated. */
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1020}`;
const APP_URL = `http://127.0.0.1:${base + 2020}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };
const NOW = '2030-03-13T15:00:00.000Z';
const TODAY = '2030-03-13';

let api: ChildProcess;
let app: ViteDevServer;

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1020), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    cacheDir: '../test-results/vite-interval-blocks',
    server: { host: '127.0.0.1', port: base + 2020, strictPort: true },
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
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const rest = (page: Page) => page.getByRole('timer', { name: 'Rest left' });
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = (page: Page, name: string) => page.screenshot({ path: `docs/evidence/interval-blocks/${name}.png`, animations: 'disabled' });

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

async function advance(page: Page, seconds: number) {
  // A jump of the clock would time out a save that is still on its way.
  await synced(page);
  await dev('/__dev/clock', { advanceSeconds: seconds });
  await page.clock.runFor(seconds * 1000);
}

/** Puts an EMOM in place of today's workout. */
async function publishEmom() {
  const { token } = (await (await dev('/__dev/token', { athlete: 'aurora' })).json()) as { token: string };
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const { items } = (await (await fetch(`${API_URL}/phases`, { headers })).json()) as { items: { id: string }[] };
  const { revision, updatedAt: _, ...draft } = (await (await fetch(`${API_URL}/phases/${items[0]!.id}`, { headers })).json()) as Phase;
  const set = (id: string, exercise: string) => ({ id, exercise, reps: 6, restSeconds: 0, energy: 'determined', targetRpe: 7 });
  const today = draft.schedule.find(({ date }) => date === TODAY)!;
  const workout = {
    schemaVersion: 1,
    id: 'emom-day',
    name: 'Synthetic EMOM',
    equipment: ['kettlebell', 'box'],
    blocks: [
      {
        id: 'emom',
        type: 'circuit',
        name: 'Swing EMOM',
        rounds: 3,
        intervalSeconds: 60,
        transitionSeconds: 0,
        roundRestSeconds: 60,
        movements: [
          {
            id: 'swing',
            exercise: 'swing.two-hand.kettlebell',
            sets: [1, 2, 3].map((n) => ({ ...set(`swing-${n}`, 'swing.two-hand.kettlebell'), load: { value: 35, unit: 'lb', basis: 'total' } })),
          },
          { id: 'push', exercise: 'push-up.plyometric.bodyweight', sets: [1, 2, 3].map((n) => set(`push-${n}`, 'push-up.plyometric.bodyweight')) },
        ],
      },
      {
        id: 'jumps',
        type: 'solo',
        rounds: 1,
        movements: [{ id: 'jump', exercise: 'jump.box.bodyweight', sets: [{ ...set('jump-1', 'jump.box.bodyweight'), boxHeight: { value: 12, unit: 'in' } }] }],
      },
    ],
  };
  const payload = {
    ...draft,
    workouts: [...draft.workouts, workout],
    schedule: draft.schedule.map((day) => (day === today ? { ...day, workoutId: workout.id } : day)),
  };
  const answer = await fetch(`${API_URL}/phases/${draft.id}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ operationId: 'publish-emom', expectedRevision: revision, payload }),
  });
  expect(answer.status, await answer.text()).toBe(200);
}

test('an EMOM shows its clock, and rest is what is left of the minute', async ({ page }) => {
  await dev('/__dev/clock', { now: NOW });
  await dev('/__dev/reset');
  await publishEmom();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install({ time: new Date(NOW) });
  await page.clock.pauseAt(new Date(NOW));
  await page.goto(APP_URL);
  await button(page, 'Continue as Aurora').tap();
  await expect(page.getByText('1 × 6 reps · 12 in box')).toBeVisible();
  await expect(page.getByText('Circuit · 3 rounds · Every 1 min')).toBeVisible();
  await button(page, 'Expand all').tap();
  await expect(page.getByText('A new round starts every 1 min. Rest with the time you have left.')).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);
  await shot(page, 'preview');

  await button(page, 'Start workout').tap();
  await expect(page.getByText('Round 1 of 3 · Move 1 of 2 · Every 1 min')).toBeVisible();
  // Large text must not push the round clock off the screen.
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  expect(await fitsWidth(page)).toBe(true);
  await page.evaluate(() => (document.documentElement.style.fontSize = ''));
  await shot(page, 'round');
  await advance(page, 20);
  await button(page, 'Nailed it').tap();
  await advance(page, 15);
  await button(page, 'Nailed it').tap();
  await expect(rest(page)).toHaveText('0:25');
  await shot(page, 'rest');

  // The round clock survives a reload, and one tap still logs.
  await advance(page, 25);
  await expect(page.getByText('Round 2 of 3 · Move 1 of 2 · Every 1 min')).toBeVisible();
  await advance(page, 10);
  await button(page, 'Nailed it').tap();
  await synced(page);
  await page.reload();
  // The screen comes from the phone at once. Let the refresh behind it finish before the clock moves.
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Round 2 of 3 · Move 2 of 2 · Every 1 min')).toBeVisible();
  await advance(page, 10);
  await button(page, 'Nailed it').focus();
  await page.keyboard.press('Enter');
  await expect(rest(page)).toHaveText('0:40');

  // The box height shows before and during the jump.
  await button(page, 'Skip rest').tap();
  await button(page, 'Nailed it').tap();
  await button(page, 'Nailed it').tap();
  await expect(page.locator('.up-next')).toContainText('6 reps · 12 in box');
  await button(page, 'Skip rest').tap();
  await expect(page.locator('.figures__note')).toHaveText('12 in box');
  expect(await fitsWidth(page)).toBe(true);
  await expect(page.getByText('Could not reach Spark')).toHaveCount(0);
  // Jumps are for landing well, not for the clock.
  await expect(page.getByText(/set the mark/)).toHaveCount(0);
  await shot(page, 'box-height');

  // A lower box is recorded as what it was.
  await button(page, 'Adjust').tap();
  const height = page.getByLabel('Box height', { exact: false }).and(page.locator('input'));
  await expect(height).toHaveValue('12');
  await button(page, 'Box height: 2 less').tap();
  await expect(height).toHaveValue('10');
  await height.scrollIntoViewIfNeeded();
  expect(await fitsWidth(page)).toBe(true);
  await shot(page, 'box-height-adjust');
  await button(page, 'Save set').tap();
  await synced(page);
  await expect(page.getByText('10 in box, planned 12 in box')).toBeVisible();
});
