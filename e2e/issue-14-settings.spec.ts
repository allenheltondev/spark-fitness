import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { openMenu, openSection, unfold } from './settings-nav';

// The shared Playwright server runs the app without an API, so this spec starts its own pair.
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
    cacheDir: '../test-results/vite-issue-14',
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

const card = (page: Page, name: string) => page.getByRole('region', { name });
const units = (page: Page) => card(page, 'Units and time zone');
const equipment = (page: Page) => card(page, 'Equipment and increments');
const measurements = (page: Page) => card(page, 'Body weight and measurements');
const SECTIONS = [
  'Body weight and measurements',
  'Goals and limits',
  'About you',
  'Equipment and increments',
  'Availability',
  'Units and time zone',
  'MCP keys',
];
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** One section on its own, without the sticky navigation across it. */
async function shot(page: Page, section: string, name: string) {
  await openSection(page, section);
  const style = await page.addStyleTag({ content: '.spark-nav { display: none }' });
  await card(page, section).screenshot({ path: `docs/evidence/issue-14/${name}.png`, animations: 'disabled' });
  await style.evaluate((node) => (node as Element).remove());
}

async function signIn(page: Page, name: 'Aurora' | 'Borealis') {
  await page.goto(`${APP_URL}/settings`);
  await page.getByRole('button', { name: `Continue as ${name}`, exact: true }).tap();
  await expect(page.getByRole('link', { name: /^Equipment and increments/ })).toContainText('item');
}

async function chooseUnit(page: Page, label: string) {
  await openSection(page, 'Units and time zone');
  await units(page).getByLabel(label).check();
  await units(page).getByRole('button', { name: 'Save units', exact: true }).tap();
  await expect(units(page).getByRole('status')).toHaveText('Saved');
}

test('the menu fits one phone screen, and every section is one tap away', async ({ page }) => {
  await signIn(page, 'Aurora');
  await page.screenshot({ path: 'docs/evidence/issue-14/menu.png', animations: 'disabled' });
  const { bottom, top } = await page.evaluate(() => ({
    bottom: document.querySelector('a[href="/settings/keys"]')!.getBoundingClientRect().bottom,
    top: document.querySelector('.spark-nav')!.getBoundingClientRect().top,
  }));
  expect(bottom).toBeLessThanOrEqual(top);
  for (const section of SECTIONS) {
    await openSection(page, section);
    await expect(page.getByRole('main')).toBeFocused();
    await page.getByRole('link', { name: 'All settings' }).tap();
  }
  await openSection(page, 'Equipment and increments');
  await page.screenshot({ path: 'docs/evidence/issue-14/equipment-folded.png', animations: 'disabled' });
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeVisible();
});

test('settings, units and measurements stay private to one athlete', async ({ page }) => {
  await signIn(page, 'Aurora');
  await shot(page, 'Units and time zone', 'units');
  await shot(page, 'Availability', 'availability');
  await shot(page, 'Goals and limits', 'goals');

  // Edit increments.
  await openSection(page, 'Equipment and increments');
  const dumbbells = await unfold(page, 'Dumbbells');
  await dumbbells.getByLabel('Step').fill('2.5');
  await expect(dumbbells.getByText('Makes 5 to 75 lb (29 loads)')).toBeVisible();
  await equipment(page).getByRole('button', { name: 'Save equipment', exact: true }).tap();
  await expect(equipment(page).getByRole('status')).toHaveText('Saved');
  await shot(page, 'Equipment and increments', 'equipment');

  // Kettlebells of which one has no twin, and a box.
  const add = equipment(page).getByLabel('Add equipment');
  if ((await equipment(page).getByRole('group', { name: 'Kettlebells' }).count()) === 0) await add.selectOption('kettlebell');
  const bells = await unfold(page, 'Kettlebells');
  await bells.getByLabel('How it loads').selectOption('fixed');
  await bells.getByLabel('Weights', { exact: true }).fill('15, 30, 55');
  await bells.getByLabel('Weights you have only one of').fill('55');
  if ((await equipment(page).getByRole('group', { name: 'Medicine ball' }).count()) === 0) await add.selectOption('medicine-ball');
  const balls = await unfold(page, 'Medicine ball');
  await balls.getByLabel('How it loads').selectOption('fixed');
  await balls.getByLabel('Weights', { exact: true }).fill('10, 25');
  await balls.getByLabel('Safe to slam').fill('10');
  await dumbbells.getByLabel('Adjust the same ones').check();
  if ((await equipment(page).getByRole('group', { name: 'Box' }).count()) === 0) await add.selectOption('box');
  await (await unfold(page, 'Box')).getByLabel('Heights').fill('12, 18');
  await equipment(page).getByRole('button', { name: 'Save equipment', exact: true }).tap();
  await expect(equipment(page).getByRole('status')).toHaveText('Saved');
  expect(await fitsWidth(page)).toBe(true);
  await shot(page, 'Equipment and increments', 'equipment-details');

  // Add a body weight, then correct it.
  const body = measurements(page);
  await openSection(page, 'Body weight and measurements');
  await expect(body.getByLabel('Body weight', { exact: true })).toHaveAttribute('inputmode', 'decimal');
  await body.getByLabel('Body weight', { exact: true }).fill('150.6');
  await body.getByRole('button', { name: 'Add entry', exact: true }).tap();
  await expect(body.getByText('150.6 lb')).toBeVisible();
  await body.getByRole('button', { name: /^Correct / }).first().tap();
  const correction = body.getByRole('form', { name: /^Correct / });
  await correction.getByLabel('Body weight').fill('150.25');
  await correction.getByRole('button', { name: 'Save correction', exact: true }).tap();
  await expect(body.getByText('150.25 lb')).toBeVisible();
  await expect(body.getByText('Corrected', { exact: true })).toBeVisible();
  await expect(body.getByText('150.6 lb')).toHaveCount(0);
  await shot(page, 'Body weight and measurements', 'measurements');

  // Switching units converts the display only.
  await chooseUnit(page, 'Kilograms (kg)');
  await openSection(page, 'Equipment and increments');
  await expect(dumbbells.getByText('Makes 5 to 75 lb (29 loads)')).toBeVisible();
  await openSection(page, 'Body weight and measurements');
  await expect(body.getByText('68.2 kg')).toBeVisible();
  await expect(body.getByText('Entered as 150.25 lb')).toBeVisible();
  await shot(page, 'Body weight and measurements', 'measurements-in-kg');
  await chooseUnit(page, 'Pounds (lb)');
  await openSection(page, 'Body weight and measurements');
  await expect(body.getByText('150.25 lb')).toBeVisible();
  await expect(body.getByText(/Entered as/)).toHaveCount(0);

  // Everything survives a reload.
  await page.reload();
  await expect(body.getByText('150.25 lb')).toBeVisible();
  await openSection(page, 'Equipment and increments');
  await expect(dumbbells.getByLabel('Step')).toHaveValue('2.5');
  await openSection(page, 'Body weight and measurements');
  await expect(body.getByText('150.25 lb')).toBeVisible();

  // The second athlete shares the record IDs and sees none of it.
  await openMenu(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).tap();
  await page.getByRole('button', { name: 'Continue as Borealis', exact: true }).tap();
  await openSection(page, 'Body weight and measurements');
  await expect(body.getByText('87.9 kg')).toBeVisible();
  await expect(body.getByText(/150\.25|151\.2|152\.4/)).toHaveCount(0);
  await openSection(page, 'Equipment and increments');
  await expect(dumbbells.getByLabel('Weights', { exact: true })).toHaveValue('6, 10, 14, 18, 22');
  await openSection(page, 'Goals and limits');
  await expect(page.getByLabel('Restrictions and limits')).toHaveValue('Fictional limit: no running');
});

test('explains mistakes, handles a conflict and works from the keyboard', async ({ page }) => {
  await signIn(page, 'Aurora');
  await openSection(page, 'Equipment and increments');
  const dumbbells = await unfold(page, 'Dumbbells');
  await dumbbells.getByLabel('Heaviest').fill('2');
  await dumbbells.getByLabel('Step').fill('');
  await equipment(page).getByRole('button', { name: 'Save equipment', exact: true }).tap();
  await expect(dumbbells.getByLabel('Step')).toHaveAttribute('aria-invalid', 'true');
  await dumbbells.getByLabel('Step').fill('5');
  await equipment(page).getByRole('button', { name: 'Save equipment', exact: true }).tap();
  await expect(dumbbells.getByLabel('Heaviest')).toHaveAttribute('aria-invalid', 'true');
  await shot(page, 'Equipment and increments', 'validation-error');

  // Another device saves first.
  const { token } = (await (
    await fetch(`${API_URL}/__dev/token`, { method: 'POST', body: JSON.stringify({ athlete: 'aurora' }) })
  ).json()) as { token: string };
  const changed = await fetch(`${API_URL}/profile`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({
      operationId: 'elsewhere-1',
      expectedRevision: 1,
      payload: { schemaVersion: 1, timeZone: 'Europe/Lisbon', preferredUnit: 'lb' },
    }),
  });
  expect(changed.status).toBe(200);
  await openSection(page, 'Units and time zone');
  await units(page).getByRole('button', { name: 'Save units', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(units(page).getByRole('alert')).toContainText('nothing was saved');
  await shot(page, 'Units and time zone', 'conflict');
  await units(page).getByRole('button', { name: 'Reload latest', exact: true }).press('Enter');
  await expect(units(page).getByLabel('Time zone')).toHaveValue('Europe/Lisbon');

  // Keyboard only: add a measurement of another kind.
  const body = measurements(page);
  await openSection(page, 'Body weight and measurements');
  await body.getByLabel('Measurement', { exact: true }).selectOption('waist');
  await expect(body.getByText('30.5 in')).toBeVisible();
  await body.getByLabel('Waist', { exact: true }).focus();
  await page.keyboard.type('30');
  await page.keyboard.press('Enter');
  await expect(body.getByRole('status').first()).toHaveText('Added');
  await expect(body.getByRole('list', { name: 'Waist history' }).getByText('30 in')).toBeVisible();

  // Every target in every section.
  const main = page.getByRole('main');
  for (const section of ['', ...SECTIONS]) {
    if (section) await openSection(page, section);
    else await openMenu(page);
    for (const target of await main.locator('button, a, summary, .field input, .field select').filter({ visible: true }).all()) {
      expect((await target.boundingBox())!.height, `${section} ${await target.textContent()}`).toBeGreaterThanOrEqual(48);
    }
  }
});

test('fits a phone at 200% text', async ({ page }) => {
  await signIn(page, 'Aurora');
  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  for (const section of SECTIONS) {
    await openMenu(page);
    expect(await fitsWidth(page), 'menu').toBe(true);
    await openSection(page, section);
    expect(await fitsWidth(page), section).toBe(true);
  }
  await openMenu(page);
  const nav = await page.addStyleTag({ content: '.spark-nav { display: none }' });
  await page.screenshot({ path: 'docs/evidence/issue-14/large-text-menu.png', animations: 'disabled', fullPage: true });
  await nav.evaluate((node) => (node as Element).remove());
  await openSection(page, 'Equipment and increments');
  await unfold(page, 'Dumbbells');
  await shot(page, 'Equipment and increments', 'large-text-equipment');
  await shot(page, 'Body weight and measurements', 'large-text-measurements');
});
