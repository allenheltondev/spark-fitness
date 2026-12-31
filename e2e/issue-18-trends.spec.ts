import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import type { PlannedWorkout, StartedSession } from '@spark/domain';
import { createServer, type ViteDevServer } from 'vite';

// The shared Playwright server runs the app without an API, so this spec starts its own pair.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1018}`;
const APP_URL = `http://127.0.0.1:${base + 2018}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };
/** A Wednesday, and the day of the last of 12 weekly workouts. */
const FIRST = '2029-12-26';
const NOW = '2030-03-13T20:00:00.000Z';
const BENCH = 'bench.flat.barbell';
const WEEKS = 12;
const day = (week: number) => new Date(Date.parse(`${FIRST}T12:00:00Z`) + week * 7 * 86_400_000).toISOString().slice(0, 10);

let api: ChildProcess;
let app: ViteDevServer;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1018), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    cacheDir: '../test-results/vite-issue-18',
    server: { host: '127.0.0.1', port: base + 2018, strictPort: true },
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

const dev = (path: string, body: object = {}) =>
  fetch(`${API_URL}${path}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ token: string }>);

/** Aurora trains the same synthetic workout on 12 Wednesdays: four sets of bench, 5 lb more each week. */
async function trainTwelveWeeks() {
  await dev('/__dev/clock', { now: `${FIRST}T15:00:00.000Z` });
  await dev('/__dev/reset', { seed: false });
  const { token } = await dev('/__dev/token', { athlete: 'aurora' });
  let operation = 0;
  const call = async <T>(method: string, path: string, expectedRevision: number, payload: object = {}): Promise<T> => {
    const body = JSON.stringify({ operationId: `e2e-${++operation}`, expectedRevision, payload });
    const response = await fetch(`${API_URL}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(method !== 'GET' && { body }),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  };
  await call('PUT', '/profile', 0, { schemaVersion: 1, timeZone: 'America/Chicago', preferredUnit: 'lb' });
  const weeks = Array.from({ length: WEEKS }, (_, i) => i);
  await call('PUT', '/phases/phase-18', 0, {
    schemaVersion: 1,
    id: 'phase-18',
    name: 'Steady bench',
    startDate: '2029-12-24',
    durationWeeks: WEEKS,
    weeks: weeks.map((i) => ({ week: i + 1, emphasis: 'strength' })),
    workouts: weeks.map((i) => ({
      schemaVersion: 1,
      id: `workout-${i}`,
      name: 'Bench day',
      equipment: ['barbell', 'bench', 'rack'],
      blocks: [
        {
          id: 'main',
          type: 'solo',
          rounds: 4,
          movements: [
            {
              id: 'bench',
              exercise: BENCH,
              sets: [1, 2, 3, 4].map((n) => ({
                id: `bench-${n}`,
                exercise: BENCH,
                load: { value: 100 + 5 * i, unit: 'lb', basis: 'total' },
                reps: 6,
                restSeconds: 120,
                energy: 'determined',
              })),
            },
          ],
        },
      ],
    })),
    schedule: weeks.map((i) => ({ id: `day-${i}`, workoutId: `workout-${i}`, date: day(i) })),
    exceptions: [],
    recoveryDays: [],
    benchmarks: [],
  });
  for (const i of weeks) {
    const at = (seconds: number) => new Date(Date.parse(`${day(i)}T17:00:00.000Z`) + seconds * 1000).toISOString();
    await dev('/__dev/clock', { now: `${day(i)}T18:00:00.000Z` });
    const { items } = await call<{ items: PlannedWorkout[] }>('GET', `/workouts?date=${day(i)}`, 0);
    const { phaseId, occurrenceId } = items[0]!;
    const id = `week-${i}`;
    const { session } = await call<StartedSession>('POST', '/sessions', 0, { sessionId: id, phaseId, occurrenceId, at: at(0) });
    // Later rounds slow down a little less every week.
    const ends = [120, 300, 480, 660 + (WEEKS - i) * 6];
    for (const [n, end] of ends.entries()) {
      // Week 8 hurt on one set.
      const flags = i === 8 && n === 0 ? { flags: ['discomfort'] } : {};
      await call('PUT', `/sessions/${id}/sets/bench-${n + 1}`, 0, { actual: { effort: 'hard', ...flags }, at: at(end) });
    }
    await call('POST', `/sessions/${id}/complete`, session.revision, { at: at(780) });
    // Three sessions have no answer.
    if (i % 4 !== 3) await call('PATCH', `/sessions/${id}`, session.revision + 1, { mood: { change: i % 4 === 2 ? 'same' : 'better' } });
  }
  await dev('/__dev/clock', { now: NOW });
}

test.beforeEach(({ page }) => page.clock.setFixedTime(new Date(NOW)));

async function signIn(page: Page, path: string) {
  await page.goto(`${APP_URL}${path}`);
  await page.getByRole('button', { name: 'Continue as Aurora', exact: true }).tap();
}

async function shot(page: Page, name: string) {
  // A sticky bar would be captured across the middle of a full-page image.
  const style = await page.addStyleTag({ content: '.spark-nav { position: static; }' });
  await page.screenshot({ path: `docs/evidence/issue-18/${name}.png`, animations: 'disabled', fullPage: true });
  await style.evaluate((node) => (node as Element).remove());
}
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const chart = (page: Page, name: string) => page.getByRole('group', { name: `${name} chart`, exact: true });
const noHorizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** Every text label inside each plot stays within the screen and clear of the others. */
async function labelsDoNotOverlap(page: Page) {
  const problems = await page.locator('.spark-chart__plot svg').evaluateAll((charts) =>
    charts.flatMap((svg) => {
      const boxes = [...svg.querySelectorAll('text.spark-chart__tick, text.spark-chart__label')].map((node) => ({
        text: node.textContent,
        box: node.getBoundingClientRect(),
      }));
      return boxes.flatMap((a, i) => [
        ...(a.box.left < 0 || a.box.right > window.innerWidth ? [`clipped ${a.text}`] : []),
        ...boxes.slice(i + 1).flatMap((b) => {
          const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
          const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
          return x > 1 && y > 2 ? [`${a.text} over ${b.text}`] : [];
        }),
      ]);
    }),
  );
  expect(problems).toEqual([]);
}

async function targetsAreLargeEnough(page: Page) {
  const small = await page.locator('main').locator('button, a, select').evaluateAll((nodes) =>
    nodes
      .map((node) => ({ text: node.textContent, box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && Math.min(box.width, box.height) < 44)
      .map(({ text, box }) => `${text} ${box.width}×${box.height}`),
  );
  expect(small).toEqual([]);
}

test('twelve steady weeks give a trend, a tested forecast and denominators for mood', async ({ page }) => {
  test.setTimeout(60_000);
  await trainTwelveWeeks();
  await signIn(page, '/progress');
  const lifts = region(page, 'Strength trends');
  await expect(lifts).toContainText('Estimated max up about 6 lb a week over 12 sessions');
  const mood = region(page, 'How training felt');
  await expect(mood).toContainText('9 of 12 sessions have an answer.');
  await expect(mood).toContainText('Better6Same3Worse0');
  await expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending');
  expect(await noHorizontalOverflow(page)).toBe(true);
  await targetsAreLargeEnough(page);
  await shot(page, 'overview');

  await lifts.getByRole('link', { name: /^Bench press/ }).tap();
  await expect(button(page, 'Trends')).toHaveAttribute('aria-pressed', 'true');
  const strength = region(page, 'Strength trend');
  await expect(strength).toContainText('About 192 lb estimated max around Mar 20. Not a lift to attempt.');
  await expect(strength).toContainText('In 6 past sessions this method missed by 0 lb on average');
  const density = region(page, 'Training density');
  await expect(density).toContainText('Flagged, not in the trend');
  await expect(density).toContainText('a week over 11 sessions');
  await expect(region(page, 'Pace decay')).toContainText('Slowing less, by about');
  await expect(chart(page, 'Training density').getByRole('button')).toHaveCount(WEEKS);
  await expect(page.locator('main')).not.toContainText(/probability|% chance|% likely/);
  await labelsDoNotOverlap(page);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await targetsAreLargeEnough(page);
  await shot(page, 'lift-trends');
});

test('the keyboard reaches the points, the sets behind them and the rules', async ({ page }) => {
  await signIn(page, `/progress?lift=${BENCH}`);
  await button(page, 'Trends').focus();
  await page.keyboard.press('Enter');
  const points = chart(page, 'Training density').getByRole('button');
  await expect(points).toHaveCount(WEEKS);
  await points.last().focus();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowLeft');
  await expect(points.nth(8)).toBeFocused();
  await expect(points.nth(8)).toHaveAccessibleName(/from logged sets, flagged\. Show sets$/);
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: /^Sets from/ });
  await expect(sheet.getByText('Used in this figure', { exact: true })).toHaveCount(4);
  await expect(sheet).toContainText('discomfort');
  await page.keyboard.press('Escape');
  await expect(points.nth(8)).toBeFocused();

  await button(page, 'How the training density trend works').focus();
  await page.keyboard.press('Enter');
  await expect(region(page, 'Training density')).toContainText('Discomfort was reported: 1 set');
  await button(page, 'How the forecast is tested').focus();
  await page.keyboard.press('Space');
  await expect(region(page, 'Strength trend')).toContainText('strength-backtest-v1');
  await shot(page, 'calculation');
});

test('200% text and reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, `/progress?lift=${BENCH}&view=trends`);
  await expect(chart(page, 'Pace decay')).toBeVisible();
  const moving = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  expect(await moving()).toBe(0);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await expect.poll(() => page.locator('.spark-chart__plot svg').first().evaluate((svg) => svg.getBoundingClientRect().height)).toBeGreaterThan(300);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await labelsDoNotOverlap(page);
  await shot(page, 'large-text');

  await page.goto(`${APP_URL}/progress`);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await expect(region(page, 'How training felt')).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('offline, the overview says it once and trends add nothing', async ({ page }) => {
  await page.route(`${API_URL}/progress/trends*`, (route) => route.abort('internetdisconnected'));
  await signIn(page, '/progress');
  await expect(region(page, 'Key lifts')).toBeVisible();
  await expect(region(page, 'How training felt')).toHaveCount(0);
  await expect(page.locator('main').getByRole('alert')).toHaveCount(0);
  await page.goto(`${APP_URL}/progress?lift=${BENCH}&view=trends`);
  await expect(region(page, 'Trends did not load')).toBeVisible();
  await page.unroute(`${API_URL}/progress/trends*`);
  await button(page, 'Try again').tap();
  await expect(region(page, 'Strength trend')).toBeVisible();
});

test('a short history gets no trend, only what is missing', async ({ page }) => {
  await dev('/__dev/clock', { now: NOW });
  await dev('/__dev/reset');
  await signIn(page, '/progress?lift=row.bent-over.dumbbell&view=trends');
  await expect(region(page, 'Training density')).toContainText('Too little to call a trend');
  await expect(region(page, 'Training density')).toContainText('A trend needs at least 6 of them.');
  await page.goto(`${APP_URL}/progress?lift=${BENCH}&view=trends`);
  await expect(region(page, 'Strength trend')).toContainText('No forecast.');
  await expect(chart(page, 'Training density')).toBeVisible();
  await labelsDoNotOverlap(page);
  await shot(page, 'insufficient');
});
