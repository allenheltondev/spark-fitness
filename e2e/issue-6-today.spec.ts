import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// The shared Playwright server runs the app without an API, so this spec starts its own pair.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1000}`;
const APP_URL = `http://127.0.0.1:${base + 2000}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };
// A Wednesday morning for both athletes. The API and the browser share this clock.
const NOW = '2030-03-13T15:00:00.000Z';

let api: ChildProcess;
let app: ViteDevServer;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1000), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    cacheDir: '../test-results/vite-issue-6',
    server: { host: '127.0.0.1', port: base + 2000, strictPort: true },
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

async function setTime(page: Page, now: string) {
  await dev('/__dev/clock', { now });
  await page.clock.setFixedTime(new Date(now));
}

test.beforeEach(async ({ page }) => {
  await setTime(page, NOW);
  await dev('/__dev/reset');
});

async function signIn(page: Page, athlete: 'Aurora' | 'Borealis', path = '/') {
  await page.goto(`${APP_URL}${path}`);
  await page.getByRole('button', { name: `Continue as ${athlete}`, exact: true }).tap();
}

async function shot(page: Page, name: string, fullPage = false) {
  // A sticky bar would be captured across the middle of a full-page image.
  const style = fullPage ? await page.addStyleTag({ content: '.spark-nav { position: static; }' }) : undefined;
  await page.screenshot({ path: `docs/evidence/issue-6/${name}.png`, animations: 'disabled', fullPage });
  await style?.evaluate((node) => (node as Element).remove());
}
const heading = (page: Page, name: string | RegExp, level = 2) => page.getByRole('heading', { level, name });
/** Exact: the screen being left also has days named "… Moved away: …", and a menu with "Finish workout". */
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const noHorizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const tallEnough = async (page: Page, name: string | RegExp) =>
  expect((await button(page, name).boundingBox())!.height).toBeGreaterThanOrEqual(48);
/** Sprites load after first paint. */
const sparkDrawn = (page: Page) => expect(page.getByTestId('spark').first()).not.toHaveAttribute('data-motion', 'pending');

test('Aurora reads today in full, trains, checks the plan and comes back', async ({ page }) => {
  await signIn(page, 'Aurora');
  await expect(heading(page, 'Strength builder')).toBeVisible();
  await expect(page.getByText('About 55 min')).toBeVisible();
  for (const name of [/Squat/, /Bench and row/, /Trunk/]) await expect(button(page, name)).toBeVisible();
  await tallEnough(page, 'Start workout');
  await sparkDrawn(page);
  await shot(page, 'today-planned');

  await button(page, /Bench and row/).tap();
  await expect(button(page, /Bench and row/)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Can swap for Dumbbell bench press')).toBeVisible();
  await button(page, /Bench and row/).evaluate((el) => el.scrollIntoView());
  await shot(page, 'preview-expanded');

  await button(page, 'Start workout').tap();
  await expect(heading(page, 'Back squat', 1)).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await button(page, 'Plan').tap();
  await button(page, /Bench and row/).tap();
  await button(page, 'Go to this set: Bench press, round 1').tap();
  await expect(heading(page, 'Bench and row', 1)).toBeVisible();
  await sparkDrawn(page);
  await shot(page, 'training');
  // A set fits a phone's screen. A shorter one still has to scroll.
  const phone = page.viewportSize()!;
  const short = { ...phone, height: 480 };
  await page.setViewportSize(short);
  await page.evaluate(() => window.scrollTo(0, 120));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  const before = await page.evaluate(() => window.scrollY);

  // The Plan button is at the top, so reach it without moving the page.
  await button(page, 'Plan').dispatchEvent('click');
  await expect(heading(page, 'Plan', 1)).toBeVisible();
  await expect(button(page, /Bench and row.*You are here/)).toHaveAttribute('aria-expanded', 'true');
  await page.setViewportSize(phone);
  await shot(page, 'plan');
  await page.setViewportSize(short);
  await button(page, /Trunk/).tap();
  await button(page, 'Back to workout').dispatchEvent('click');
  await expect(heading(page, 'Bench and row', 1)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);

  await page.setViewportSize(phone);

  // The device's back button leaves the plan the same way.
  await button(page, 'Plan').tap();
  await expect(button(page, /Trunk/)).toHaveAttribute('aria-expanded', 'true');
  await page.goBack();
  await expect(heading(page, 'Bench and row', 1)).toBeVisible();

  await page.goto(APP_URL);
  await page.reload();
  await expect(heading(page, 'Workout in progress')).toBeVisible();
  await expect(page.getByText('Started today · 0 of 14 sets logged')).toBeVisible();
  await expect(button(page, 'Start workout')).toHaveCount(0);
  await shot(page, 'resume');

  await setTime(page, '2030-03-14T15:00:00.000Z');
  await page.reload();
  await expect(page.getByText('Started yesterday · 0 of 14 sets logged')).toBeVisible();
  await page.getByRole('link', { name: 'Resume' }).tap();
  await expect(heading(page, 'Bench and row', 1)).toBeVisible();
});

test('finishing shows the recap', async ({ page }) => {
  await signIn(page, 'Aurora');
  await button(page, 'Start workout').tap();
  await expect(heading(page, 'Back squat', 1)).toBeVisible();
  await setTime(page, '2030-03-13T15:47:00.000Z');
  await button(page, 'Menu').tap();
  await page.getByRole('link', { name: 'Back to Today' }).tap();
  await button(page, 'Finish').tap();
  await button(page, 'Yes, finish').tap();
  await expect(heading(page, 'Done: Strength builder')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Done: Strength builder' })).toContainText('47min');
  await expect(page.getByRole('region', { name: 'Key lifts' })).toBeVisible();
  await sparkDrawn(page);
  await shot(page, 'recap', true);
});

test('Borealis rests, then moves tomorrow and skips one without disturbing today', async ({ page }) => {
  await signIn(page, 'Borealis');
  await expect(heading(page, 'Rest day')).toBeVisible();
  const next = page.getByRole('region', { name: 'Next workout' }).getByRole('link');
  await expect(next).toContainText('Tomorrow');
  await expect(page.getByTestId('spark')).toHaveAttribute('data-energy', 'chill');
  await sparkDrawn(page);
  await expect(page.getByRole('region', { name: 'Key lifts' })).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  await shot(page, 'rest-day', true);

  // Without a connection the day is still there. The lifts are not, and they make no fuss about it.
  await page.route(`${API_URL}/**`, (route) => route.abort());
  await page.reload();
  await expect(heading(page, 'Rest day')).toBeVisible();
  await expect(page.getByText('Lifts and records need a connection. They are not available right now.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await sparkDrawn(page);
  await shot(page, 'rest-day-offline', true);
  await page.unroute(`${API_URL}/**`);
  await page.reload();
  await expect(page.getByRole('region', { name: 'Key lifts' })).toBeVisible();

  await page.getByRole('navigation').getByRole('link', { name: 'Calendar' }).tap();
  const day = (date: string) => page.locator(`[data-date="${date}"]`);
  await expect(day('2030-03-14')).toHaveAttribute('data-status', 'planned');
  const later = await day('2030-03-15').getAttribute('data-status');
  expect((await day('2030-03-14').boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await shot(page, 'calendar', true);

  await day('2030-03-14').tap();
  await expect(button(page, 'Move')).toBeVisible();
  await button(page, 'Move').tap();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Sat, Mar 16', exact: true }).tap();
  expect((await dialog.getByRole('button', { name: 'Sat, Mar 16', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await shot(page, 'move-dialog');
  await dialog.getByRole('button', { name: 'Move to Sat, Mar 16', exact: true }).tap();
  await expect(page.getByRole('status').filter({ hasText: 'Moved to Sat, Mar 16.' })).toBeVisible();
  await expect(dialog).toHaveCount(0);

  await page.getByRole('link', { name: '‹ Calendar' }).tap();
  // The coach had already moved this one from the 13th, which keeps the mark.
  await expect(day('2030-03-14')).toHaveAttribute('data-status', 'rest');
  await expect(day('2030-03-13')).toHaveAttribute('data-status', 'moved');
  await expect(day('2030-03-16')).toHaveAttribute('data-status', 'planned');
  await expect(day('2030-03-15')).toHaveAttribute('data-status', later!);

  await day('2030-03-16').tap();
  await button(page, 'Skip').tap();
  await expect(button(page, 'Restore')).toBeVisible();
  await expect(button(page, 'Start workout')).toHaveCount(0);
  await page.getByRole('link', { name: '‹ Calendar' }).tap();
  await expect(day('2030-03-16')).toHaveAttribute('data-status', 'skipped');
  await button(page, 'Week').tap();
  await expect(heading(page, /Saturday 16/, 3)).toBeVisible();
  await shot(page, 'calendar-week', true);

  await page.getByRole('navigation').getByRole('link', { name: 'Today' }).tap();
  await expect(heading(page, 'Rest day')).toBeVisible();
});

test('a plan edited elsewhere is a conflict, not an overwrite', async ({ page }) => {
  await signIn(page, 'Borealis', '/calendar');
  await page.locator('[data-date="2030-03-14"]').tap();
  await button(page, 'Move').tap();

  // Another device skips the same workout while the dialog is open.
  const { token } = (await (await dev('/__dev/token', { athlete: 'borealis' })).json()) as { token: string };
  const headers = { authorization: `Bearer ${token}` };
  const [, , , phaseId, occurrenceId] = new URL(page.url()).pathname.split('/');
  const path = `${API_URL}/phases/${phaseId}/workouts/${occurrenceId}`;
  const { phaseRevision } = (await (await fetch(path, { headers })).json()) as { phaseRevision: number };
  const skipped = await fetch(`${path}/skip`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ operationId: 'other-device', expectedRevision: phaseRevision, payload: {} }),
  });
  expect(skipped.status).toBe(200);

  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Sat, Mar 16', exact: true }).tap();
  await dialog.getByRole('button', { name: 'Move to Sat, Mar 16', exact: true }).tap();
  await expect(page.getByRole('alert')).toContainText('nothing was saved');
  await expect(button(page, 'Restore')).toBeVisible();
});

test('works by keyboard at 200% text with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, 'Aurora');
  await expect(heading(page, 'Strength builder')).toBeVisible();
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await noHorizontalOverflow(page)).toBe(true);
  await shot(page, 'large-text', true);
  await button(page, /Trunk/).focus();
  await page.keyboard.press('Enter');
  await expect(button(page, /Trunk/)).toHaveAttribute('aria-expanded', 'true');
  expect(await noHorizontalOverflow(page)).toBe(true);
  await button(page, /Trunk/).evaluate((el) => el.scrollIntoView());
  await shot(page, 'large-text-preview');
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);

  await page.getByRole('navigation').getByRole('link', { name: 'Calendar' }).tap();
  await expect(page.locator('[data-date="2030-03-13"]')).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  await shot(page, 'large-text-calendar', true);
  await page.locator('[data-date="2030-03-16"]').focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Move')).toBeVisible();
  await button(page, 'Move').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button(page, 'Move')).toBeFocused();
});
