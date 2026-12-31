import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { openSection } from './settings-nav';

const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1000}`;
const APP_URL = `http://127.0.0.1:${base + 2000}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };

let api: ChildProcess;
let app: ViteDevServer;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1000), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    // Two Vite servers must not rewrite one dependency cache.
    cacheDir: '../test-results/vite-strength-score',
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

test.beforeEach(async () => {
  await fetch(`${API_URL}/__dev/reset`, { method: 'POST' });
});

const card = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const about = (page: Page) => card(page, 'About you');
const score = (page: Page) => card(page, 'Strength score');
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function shot(page: Page, section: string, name: string) {
  const style = await page.addStyleTag({ content: '.spark-nav { display: none }' });
  await card(page, section).screenshot({ path: `docs/evidence/strength-score/${name}.png`, animations: 'disabled' });
  await style.evaluate((node) => (node as Element).remove());
}

async function open(page: Page, path: string, name: 'Aurora' | 'Borealis' = 'Aurora') {
  await page.goto(APP_URL + path);
  const signIn = page.getByRole('button', { name: `Continue as ${name}`, exact: true });
  await signIn.or(page.getByRole('heading', { level: 1 })).first().waitFor();
  if (await signIn.isVisible()) await signIn.tap();
}

async function save(page: Page) {
  await about(page).getByRole('button', { name: 'Save about you', exact: true }).tap();
  await expect(about(page).getByRole('status')).toHaveText('Saved');
}

test('the score appears once the athlete picks a formula, and stays theirs', async ({ page }) => {
  await open(page, '/progress');
  await expect(score(page)).toContainText('Not available yet');
  await shot(page, 'Strength score', 'not-given');
  await score(page).getByRole('link', { name: 'Open Settings', exact: true }).tap();

  await expect(page.getByRole('heading', { level: 1, name: 'About you', exact: true })).toBeVisible();
  await about(page).getByLabel('Birth year').fill('1987');
  await about(page).getByLabel('Height, feet').fill('5');
  await about(page).getByLabel('Height, inches').fill('7.5');
  await about(page).getByLabel('Female', { exact: true }).check();
  await save(page);
  await shot(page, 'About you', 'about-you');

  await page.reload();
  await expect(about(page).getByLabel('Birth year')).toHaveValue('1987');
  await expect(about(page).getByLabel('Height, inches')).toHaveValue('7.5');

  await open(page, '/progress');
  await expect(score(page)).toContainText(/\d+(\.\d)? points/);
  await expect(score(page)).toContainText('151.2 lb body weight');
  await score(page).getByRole('button', { name: 'How the strength score works', exact: true }).tap();
  await expect(score(page)).toContainText('dots-v1');
  await shot(page, 'Strength score', 'score');

  await open(page, '/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).tap();
  await page.getByRole('button', { name: 'Continue as Borealis', exact: true }).tap();
  await openSection(page, 'About you');
  await expect(about(page).getByLabel('Birth year')).toHaveValue('');
  await expect(about(page).getByLabel('Height (cm)')).toHaveValue('');
  await expect(about(page).getByLabel('Female', { exact: true })).not.toBeChecked();
});

test('“Prefer not to say” hides the card', async ({ page }) => {
  await open(page, '/settings/about');
  await about(page).getByLabel('Prefer not to say', { exact: true }).check();
  await save(page);
  await open(page, '/progress');
  await expect(card(page, 'Key lifts')).toBeVisible();
  await expect(score(page)).toHaveCount(0);
});

test('works from the keyboard, with large text and touch-sized controls', async ({ page }) => {
  await open(page, '/settings/about');
  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  await about(page).getByLabel('Birth year').focus();
  await page.keyboard.type('87');
  await page.keyboard.press('Enter');
  await expect(about(page).getByRole('alert')).toContainText('Not saved');
  await expect(about(page).getByLabel('Birth year')).toHaveAttribute('aria-invalid', 'true');
  await expect(about(page).getByText(/^Enter a four-digit year/)).toBeVisible();
  for (const option of ['Female', 'Male', 'Prefer not to say']) {
    const box = await about(page).locator('label', { hasText: new RegExp(`^${option}$`) }).boundingBox();
    expect(box!.height, option).toBeGreaterThanOrEqual(44);
  }
  expect(await fitsWidth(page)).toBe(true);
  await shot(page, 'About you', 'large-text-error');
});
