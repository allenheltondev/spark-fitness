import { PERMISSIONS, type DevServer, type Permission } from '@spark/api';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startDevStack } from './server';

const { read, plan } = PERMISSIONS;
const logger = { info: () => {}, warn: () => {}, error: () => {} };
let stack: DevServer;
beforeEach(async () => {
  stack = await startDevStack({ seed: true, now: new Date('2026-01-12T15:00:00.000Z'), logger });
});
afterEach(() => stack.close());

const dev = async (path: string, body: object) =>
  (await (await fetch(`${stack.url}/__dev/${path}`, { method: 'POST', body: JSON.stringify(body) })).json()) as Record<string, unknown>;

async function app(method: string, path: string, body?: object, athlete = 'aurora') {
  const { token } = await dev('token', { athlete });
  const headers = { authorization: `Bearer ${token as string}` };
  const response = await fetch(stack.url + path, { method, headers, ...(body && { body: JSON.stringify(body) }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function coach<T>(use: (client: Client) => Promise<T>, athlete = 'aurora', permissions: readonly Permission[] = [read]): Promise<T> {
  const { token } = await dev('token', { athlete, permissions });
  const client = new Client({ name: 'synthetic-coach', version: '0.0.0' });
  const requestInit = { headers: { authorization: `Bearer ${token as string}` } };
  await client.connect(new StreamableHTTPClientTransport(new URL(`${stack.url}/mcp`), { requestInit }));
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}
const exceptions = (athlete?: string) =>
  coach(async (client) => {
    const { structuredContent } = await client.callTool({ name: 'get_workout_exceptions', arguments: {} });
    return (structuredContent as { sessions: { session: { id: string }; exceptions: unknown[] }[] }).sessions;
  }, athlete);

it('shows the coach what the athlete logs in the app, and resets both at once', async () => {
  const mutation = (operationId: string, payload: object) => ({ operationId, expectedRevision: 0, payload });
  const seeded = await exceptions();
  const start = await app('POST', '/sessions', mutation('start', { sessionId: 'session-today', phaseId: 'phase-1', occurrenceId: 'day-4' }));
  expect(start.body).toMatchObject({ created: true });
  await app('PUT', '/sessions/session-today/sets/bench-1', mutation('log', { actual: { reps: 4 } }));

  const [latest] = await exceptions();
  expect(latest).toMatchObject({ session: { id: 'session-today' }, exceptions: [{ targetId: 'bench-1', result: { reps: 4 } }] });
  expect((await exceptions('borealis')).map(({ session }) => session.id)).not.toContain('session-today');

  await dev('reset', {});
  expect(await exceptions()).toEqual(seeded);
  expect((await app('GET', '/sessions/session-today')).status).toBe(404);
});

it('moves one clock for both, and mints coach tokens with only the chosen scopes', async () => {
  await dev('clock', { now: '2026-01-13T15:00:00.000Z' });
  expect((await app('GET', '/today')).body).toMatchObject({ date: '2026-01-13' });
  const brief = await coach(async (client) => (await client.callTool({ name: 'get_coaching_brief', arguments: {} })).structuredContent);
  expect(brief).toMatchObject({ today: '2026-01-13' });

  const tools = (permissions: Permission[]) =>
    coach(async (client) => (await client.listTools()).tools.map(({ name }) => name), 'borealis', permissions);
  expect(await tools([read])).not.toContain('publish_phase');
  expect(await tools([read, plan])).toContain('publish_phase');
  expect(await dev('token', { athlete: 'aurora', permissions: ['spark/everything'] })).toHaveProperty('error');
});
