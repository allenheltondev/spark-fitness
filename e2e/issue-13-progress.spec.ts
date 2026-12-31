import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { PlannedWorkout, StartedSession } from '@spark/domain';
import { createServer, type ViteDevServer } from 'vite';

// The shared Playwright server runs the app without an API, so this spec starts its own pair.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1013}`;
const APP_URL = `http://127.0.0.1:${base + 2013}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };
// A Wednesday morning. The API and the browser share this clock.
const NOW = '2030-03-13T15:00:00.000Z';
const BENCH = 'bench.flat.barbell';

let api: ChildProcess;
let app: ViteDevServer;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1013), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    cacheDir: '../test-results/vite-issue-13',
    server: { host: '127.0.0.1', port: base + 2013, strictPort: true },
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

test.beforeEach(async ({ page }) => {
  await dev('/__dev/clock', { now: NOW });
  await page.clock.setFixedTime(new Date(NOW));
  await dev('/__dev/reset');
});

async function signIn(page: Page, athlete: 'Aurora' | 'Borealis', path = '/progress') {
  await page.goto(`${APP_URL}${path}`);
  await page.getByRole('button', { name: `Continue as ${athlete}`, exact: true }).tap();
}

async function shot(page: Page, name: string, fullPage = true) {
  // A sticky bar would be captured across the middle of a full-page image.
  const style = fullPage ? await page.addStyleTag({ content: '.spark-nav { position: static; }' }) : undefined;
  await page.screenshot({ path: `docs/evidence/issue-13/${name}.png`, animations: 'disabled', fullPage });
  await style?.evaluate((node) => (node as Element).remove());
}
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const chart = (page: Page, name: string) => page.getByRole('group', { name: `${name} chart` });
const points = (scope: Locator) => scope.getByRole('button');
const noHorizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** Every text label inside the plot stays within the screen and clear of the others. */
async function labelsDoNotOverlap(page: Page) {
  const overlaps = await page.locator('.spark-chart__plot svg').evaluate((svg) => {
    const boxes = [...svg.querySelectorAll('text.spark-chart__tick, text.spark-chart__label')].map((node) => ({
      text: node.textContent,
      box: node.getBoundingClientRect(),
    }));
    const bad: string[] = [];
    boxes.forEach((a, i) => {
      if (a.box.left < 0 || a.box.right > window.innerWidth) bad.push(`clipped ${a.text}`);
      for (const b of boxes.slice(i + 1)) {
        const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
        const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
        if (x > 1 && y > 2) bad.push(`${a.text} over ${b.text}`);
      }
    });
    return bad;
  });
  expect(overlaps).toEqual([]);
}

test('Aurora reads the overview and digs into the bench press', async ({ page }) => {
  await signIn(page, 'Aurora');
  await expect(page.getByRole('heading', { level: 1, name: 'Progress' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Projected total' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Lifted total' })).toContainText('Withheld');
  await expect(page.getByRole('region', { name: 'This phase' })).toContainText('completed');
  await expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending');
  expect(await noHorizontalOverflow(page)).toBe(true);
  await shot(page, 'overview');

  await page.getByRole('region', { name: 'Key lifts' }).getByRole('link', { name: /Bench press/ }).tap();
  await expect(page.getByRole('heading', { level: 1, name: 'Bench press' })).toBeVisible();
  const estimated = chart(page, 'Estimated strength');
  await expect(estimated).toBeVisible();
  expect(await points(estimated).count()).toBeGreaterThan(5);
  for (const hit of await estimated.locator('.spark-chart__hit').all()) {
    const box = (await hit.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(47.5);
  }
  await labelsDoNotOverlap(page);
  await shot(page, 'lift-estimated');

  // Keyboard: the latest point is the one tab stop; arrows walk the series.
  const last = points(estimated).last();
  await last.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(points(estimated).nth((await points(estimated).count()) - 2)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(points(estimated).first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: /Sets from/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(points(estimated).first()).toBeFocused();

  // A tap on a point opens its sets.
  await points(estimated).last().tap();
  const sheet = page.getByRole('dialog', { name: /Sets from/ });
  await expect(sheet.getByText('Used in this figure')).toBeVisible();
  await shot(page, 'drilldown', false);
  await button(page, 'Close').tap();

  await button(page, 'How is this calculated?').tap();
  await expect(page.getByText('epley-v1')).toBeVisible();
  await shot(page, 'formula-detail');

  await button(page, 'Pin reps').tap();
  await page.getByRole('combobox', { name: 'Pin a rep count' }).selectOption('5');
  await expect(chart(page, 'Pinned reps')).toBeVisible();
  await labelsDoNotOverlap(page);
  await shot(page, 'pinned-reps');

  await button(page, 'Pin weight').tap();
  await expect(page.getByRole('combobox', { name: 'Pin a weight' })).toBeVisible();
  await expect(chart(page, 'Pinned weight')).toBeVisible();

  await button(page, 'Singles').tap();
  await expect(page.getByRole('group', { name: 'Best singles: no data' })).toContainText('exactly 1 rep');
  await shot(page, 'singles-empty');

  await button(page, 'Est. max').tap();
  await expect(chart(page, 'Estimated strength')).toBeVisible();
  const all = await points(chart(page, 'Estimated strength')).count();
  await page.getByRole('combobox', { name: 'Dates' }).selectOption({ label: 'Spark starter (current)' });
  await expect.poll(() => points(chart(page, 'Estimated strength')).count()).toBeLessThan(all);
  await expect(page.getByRole('region', { name: 'Best lifts in these dates' })).toBeVisible();

  await button(page, 'Show as table').tap();
  await expect(page.getByRole('table')).toBeVisible();

  await page.getByRole('link', { name: '← Progress' }).tap();
  await expect(page.getByRole('region', { name: 'Key lifts' })).toBeVisible();
});

test('a logged set and its correction move the chart', async ({ page }) => {
  const { token } = await dev('/__dev/token', { athlete: 'aurora' });
  const call = async <T>(method: string, path: string, body?: object): Promise<T> => {
    const response = await fetch(`${API_URL}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body && { body: JSON.stringify(body) }),
    });
    expect(response.ok, `${method} ${path}`).toBe(true);
    return (await response.json()) as T;
  };
  const { items } = await call<{ items: PlannedWorkout[] }>('GET', '/workouts?date=2030-03-13');
  const today = items[0]!;
  const { session } = await call<StartedSession>('POST', '/sessions', {
    operationId: 'e2e-start',
    expectedRevision: 0,
    payload: { sessionId: 'e2e-session', phaseId: today.phaseId, occurrenceId: today.occurrenceId },
  });
  await call('PUT', `/sessions/${session.id}/sets/bench-1`, {
    operationId: 'e2e-log',
    expectedRevision: 0,
    payload: { actual: { reps: 6, effort: 'hard', load: { value: 150, unit: 'lb', basis: 'total' } } },
  });

  await signIn(page, 'Aurora', `/progress?lift=${BENCH}`);
  const latest = () => points(chart(page, 'Estimated strength')).last();
  await expect(latest()).toHaveAccessibleName(/Mar 13, 2030: 180 lb, estimated/);
  await expect(page.getByTestId('record-celebration')).toBeVisible();

  await call('PATCH', `/sessions/${session.id}/sets/bench-1`, {
    operationId: 'e2e-correct',
    expectedRevision: 1,
    payload: { actual: { reps: 4 } },
  });
  await page.reload();
  await expect(latest()).toHaveAccessibleName(/170 lb, estimated/);
  await latest().tap();
  const set = page.getByRole('dialog').getByRole('listitem', { name: 'Set 1', exact: true }).filter({ hasText: 'Used in this figure' });
  await expect(set).toContainText('Corrected');
  await expect(set).toContainText('6 reps · 150 lb');
  await expect(set).toContainText('4 reps · 150 lb');
  await shot(page, 'drilldown-corrected', false);
});

test('one session is a single point, and no history is an honest empty state', async ({ page }) => {
  // Narrowing bench to the current phase leaves the one session trained in it.
  await signIn(page, 'Aurora', `/progress?lift=${BENCH}&phase=phase-1`);
  const estimated = chart(page, 'Estimated strength');
  await expect(points(estimated)).toHaveCount(1);
  await expect(page.locator('.spark-chart__plot path.spark-chart__line')).toHaveCount(0);
  await labelsDoNotOverlap(page);
  await shot(page, 'one-point');

  await dev('/__dev/reset', { seed: false });
  await page.reload();
  await page.goto(`${APP_URL}/progress`);
  await expect(page.getByRole('region', { name: 'No logged sets yet' })).toBeVisible();
  await expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending');
  await shot(page, 'empty');
});

test('large text and reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, 'Borealis', `/progress?lift=${BENCH}`);
  await expect(chart(page, 'Estimated strength')).toBeVisible();
  await labelsDoNotOverlap(page);
  await shot(page, 'reduced-motion');

  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await expect.poll(() => page.locator('.spark-chart__plot svg').evaluate((svg) => svg.getBoundingClientRect().height)).toBeGreaterThan(300);
  expect(await noHorizontalOverflow(page)).toBe(true);
  await labelsDoNotOverlap(page);
  await shot(page, 'large-text');

  await page.goto(`${APP_URL}/progress`);
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  await expect(page.getByRole('region', { name: 'Projected total' })).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  await shot(page, 'large-text-overview', false);
});
