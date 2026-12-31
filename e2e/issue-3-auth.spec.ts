import { spawn, type ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// The shared Playwright server runs the app without an API, so this spec starts its own pair.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1000}`;
const APP_URL = `http://127.0.0.1:${base + 2000}`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };

let api: ChildProcess;
let app: ViteDevServer;

test.beforeAll(async () => {
  api = spawn(process.execPath, ['api/scripts/dev.mjs', '--port', String(base + 1000), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    // Two Vite servers must not rewrite one dependency cache.
    cacheDir: '../test-results/vite-issue-3',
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

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `docs/evidence/issue-3/${name}.png`, animations: 'disabled' });
const continueAs = (page: Page, name: string) => page.getByRole('button', { name: `Continue as ${name}`, exact: true });
const signInHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Sign in', exact: true });

test('two athletes sign in on one phone and see only their own profile', async ({ page }) => {
  await page.goto(`${APP_URL}/settings`);
  await expect(signInHeading(page)).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  for (const name of ['Aurora', 'Borealis']) {
    expect((await continueAs(page, name).boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }
  await shot(page, 'sign-in-development');

  await continueAs(page, 'Aurora').tap();
  await expect(page.getByText('Time zone America/Chicago, weights in lb')).toBeVisible();
  await shot(page, 'settings-signed-in');

  await page.reload();
  await expect(page.getByText('Signed in as Aurora')).toBeVisible();
  await expect(page.getByText('Time zone America/Chicago, weights in lb')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out', exact: true }).tap();
  await expect(signInHeading(page)).toBeVisible();
  await continueAs(page, 'Borealis').tap();
  await expect(page.getByText('Time zone Europe/London, weights in kg')).toBeVisible();
  await expect(page.getByText('America/Chicago')).toHaveCount(0);
});

test('signs in and out by keyboard', async ({ page }) => {
  await page.goto(`${APP_URL}/settings`);
  await continueAs(page, 'Aurora').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(signInHeading(page)).toBeVisible();
});

test('password sign-in explains a failure and fits at 200% text', async ({ page }) => {
  // Render the Cognito form in place of the development one. Every Cognito call is answered here.
  await page.route('**/createAuthClient.ts*', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      /export function createAuthClient\(env\) \{/,
      'export function createAuthClient() { return createCognitoAuthClient({ region: "us-east-1", clientId: "synthetic-app-client" });',
    );
    await route.fulfill({ response, body });
  });
  await page.route('https://cognito-idp.*.amazonaws.com/', (route) =>
    route.fulfill({
      status: 400,
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
      json: { __type: 'NotAuthorizedException' },
    }),
  );
  await page.goto(APP_URL);
  await page.getByLabel('Email').fill('aurora@example.com');
  await page.getByLabel('Password').fill('Synthetic1');
  await page.getByRole('button', { name: 'Sign in', exact: true }).tap();
  await expect(page.getByRole('alert')).toHaveText('Incorrect email or password.');
  await shot(page, 'sign-in-password');

  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'docs/evidence/issue-3/sign-in-large-text.png', animations: 'disabled', fullPage: true });
});
