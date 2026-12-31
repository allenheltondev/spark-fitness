import { spawn, type ChildProcess } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { openMenu, openSection } from './settings-nav';

// The shared Playwright server runs the app without an API, so this spec starts its own pair. The API is
// the stack that also serves /mcp.
const base = Number(process.env.E2E_PORT ?? 5173);
const API_URL = `http://127.0.0.1:${base + 1000}`;
const APP_URL = `http://127.0.0.1:${base + 2000}`;
const MCP_URL = `${API_URL}/mcp`;
const ENV = { VITE_API_URL: API_URL, VITE_AUTH_MODE: 'local' };

let api: ChildProcess;
let app: ViteDevServer;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  api = spawn(process.execPath, ['mcp/scripts/dev.mjs', '--port', String(base + 1000), '--seed'], { stdio: 'inherit' });
  Object.assign(process.env, ENV);
  app = await createServer({
    root: 'app',
    configFile: 'app/vite.config.ts',
    // Two Vite servers must not rewrite one dependency cache.
    cacheDir: '../test-results/vite-mcp-keys',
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

const card = (page: Page) => page.getByRole('region', { name: 'MCP keys' });
const list = (page: Page) => card(page).getByRole('list', { name: 'MCP keys' });

/** One section on its own, without the sticky navigation across it. */
async function shot(page: Page, name: string) {
  const style = await page.addStyleTag({ content: '.spark-nav { display: none }' });
  await card(page).screenshot({ path: `docs/evidence/mcp-keys/${name}.png`, animations: 'disabled' });
  await style.evaluate((node) => (node as Element).remove());
}

async function signIn(page: Page, name: 'Aurora' | 'Borealis') {
  await page.goto(`${APP_URL}/settings`);
  await page.getByRole('button', { name: `Continue as ${name}`, exact: true }).tap();
  await openSection(page, 'MCP keys');
  await expect(card(page).getByText('No keys yet.')).toBeVisible();
}

/** Creates a key on screen and returns it, the way an athlete copies it. */
async function create(page: Page, label: string, scopes: readonly string[] = [], evidence?: string) {
  const form = card(page).getByRole('form', { name: 'Create a key' });
  await form.getByLabel('Name').fill(label);
  for (const scope of scopes) await form.getByRole('checkbox', { name: scope }).check();
  await form.getByRole('button', { name: 'Create key', exact: true }).tap();
  const panel = card(page).getByRole('group', { name: 'Copy your new key now' });
  await expect(panel).toBeFocused();
  const key = (await panel.locator('code').textContent())!;
  expect(key).toMatch(/^sparkmcp_[0-9a-f]{16}\.[\w-]{43}$/);
  if (evidence) await shot(page, evidence);
  await panel.getByRole('button', { name: 'Done', exact: true }).tap();
  await expect(page.getByText(key)).toHaveCount(0);
  return key;
}

const authorization = (key: string) => ({ authorization: `Bearer ${key}` });

async function connect(key: string) {
  const client = new Client({ name: 'synthetic-coach', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: authorization(key) } }));
  return client;
}

const statusOf = async (key?: string) =>
  (
    await fetch(MCP_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(key && authorization(key)) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
  ).status;

test('a key made in Settings connects an assistant until it is revoked', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP_URL });
  await signIn(page, 'Aurora');
  await expect(card(page).getByText(MCP_URL, { exact: true })).toBeVisible();
  await card(page).getByRole('button', { name: 'Copy address', exact: true }).tap();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(MCP_URL);
  await shot(page, 'create');
  expect(await statusOf()).toBe(401);

  const key = await create(page, 'Synthetic laptop', ['Change plans'], 'new-key');
  await expect(list(page)).toContainText('Never used');

  const client = await connect(key);
  const names = (await client.listTools()).tools.map(({ name }) => name);
  expect(names).toContain('publish_phase');
  // Body weight needs the scope that was left unticked.
  expect(names).not.toContain('get_body_metrics');
  const brief = await client.callTool({ name: 'get_coaching_brief', arguments: {} });
  expect(brief.isError).toBeFalsy();
  expect(brief.structuredContent).toHaveProperty('today');
  await client.close();

  await page.reload();
  await expect(list(page)).toContainText('Last used');
  await expect(page.getByText(key)).toHaveCount(0);
  await shot(page, 'list');

  await list(page).getByRole('button', { name: 'Revoke Synthetic laptop', exact: true }).tap();
  await shot(page, 'revoke');
  await list(page).getByRole('button', { name: 'Confirm revoke', exact: true }).tap();
  await expect(card(page).getByText('No keys yet.')).toBeVisible();
  expect(await statusOf(key)).toBe(401);
});

test('a key never reaches the other athlete', async ({ page }) => {
  await signIn(page, 'Aurora');
  const aurora = await create(page, 'Aurora’s key', ['See private details']);
  await openMenu(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).tap();
  await page.getByRole('button', { name: 'Continue as Borealis', exact: true }).tap();
  await openSection(page, 'MCP keys');
  await expect(card(page).getByText('No keys yet.')).toBeVisible();
  const borealis = await create(page, 'Borealis’s key', ['See private details']);
  await expect(list(page).getByRole('listitem')).toHaveCount(1);

  // Both have a record with this ID. The two weigh different amounts.
  const read = async (key: string) => {
    const client = await connect(key);
    const [phase, metrics] = [
      await client.callTool({ name: 'get_phase', arguments: { phaseId: 'phase-1' } }),
      await client.callTool({ name: 'get_body_metrics', arguments: { kind: 'body-weight' } }),
    ];
    await client.close();
    expect(phase.isError).toBeFalsy();
    expect(metrics.isError).toBeFalsy();
    return JSON.stringify(metrics.structuredContent);
  };
  const [a, b] = [await read(aurora), await read(borealis)];
  expect(a).toContain('151.2');
  expect(a).not.toContain('87.9');
  expect(b).toContain('87.9');
  expect(b).not.toContain('151.2');

  const [idOf, secretOf] = [(key: string) => key.split('.')[0]!, (key: string) => key.split('.')[1]!];
  expect(await statusOf(`${idOf(aurora)}.${secretOf(borealis)}`)).toBe(401);
  expect(await statusOf(aurora)).toBe(200);
});

test('works from the keyboard, offline and at 200% text', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await signIn(page, 'Aurora');
  await card(page).getByText('Setup for your assistant').focus();
  await page.keyboard.press('Enter');
  await expect(card(page).getByText('"mcpServers"')).toBeVisible();
  await shot(page, 'setup');

  await card(page).getByLabel('Name').focus();
  await page.keyboard.type('Synthetic tablet');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(card(page).getByRole('checkbox', { name: 'Change plans' })).toBeChecked();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(card(page).getByRole('group', { name: 'Copy your new key now' })).toBeFocused();
  await card(page).getByRole('button', { name: 'Done', exact: true }).press('Enter');

  for (const target of await card(page).locator('button, input[type=text], input:not([type]), select, summary, .settings__check').all()) {
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  }

  await context.setOffline(true);
  await expect(card(page).getByText('You’re offline. Creating and revoking keys needs a connection.')).toBeVisible();
  await expect(card(page).getByRole('button', { name: 'Create key', exact: true })).toBeDisabled();
  await shot(page, 'offline');
  await context.setOffline(false);
  await expect(card(page).getByRole('button', { name: 'Create key', exact: true })).toBeEnabled();

  await page.addStyleTag({ content: 'html { font-size: 200%; }' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'large-text');
});
