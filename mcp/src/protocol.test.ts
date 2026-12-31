import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpKey, listMcpKeys, MAX_BODY_BYTES, revokeMcpKey } from '@spark/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDevStack } from './dev/server';
import { createHandlerFromEnv } from './handlers/mcp';
import { AURORA, BOREALIS, createWorld, read, plan, write, type World } from './testing';

const READS = [
  'get_coaching_brief',
  'get_athlete_context',
  'get_phase',
  'get_workout',
  'get_exercise_history',
  'get_workout_exceptions',
  'get_exercise_analytics',
  'get_progress_summary',
  'list_records',
  'get_body_metrics',
  'get_target_weights',
  'evaluate_workout',
  'get_trends',
];
const WRITES = ['publish_phase', 'update_workouts', 'reschedule_workout', 'update_profile'];
const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const subject = AURORA.subject;

let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

describe('discovery', () => {
  it('lists every tool with a schema, a description and truthful hints', async () => {
    const { tools } = await (await world.connect(subject)).client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([...READS, ...WRITES]);
    for (const { name, description, inputSchema, annotations } of tools) {
      expect(description!.length, name).toBeGreaterThan(80);
      const writes = WRITES.includes(name);
      expect(annotations, name).toEqual({
        readOnlyHint: !writes,
        destructiveHint: writes,
        idempotentHint: true,
        openWorldHint: false,
      });
      if (writes) expect(inputSchema.required, name).toEqual(expect.arrayContaining(['expectedRevision', 'operationId']));
      expect(JSON.stringify(Object.keys(inputSchema.properties ?? {})), name).not.toMatch(/athlete|subject|user|tenant/i);
    }
    const publish = tools.find(({ name }) => name === 'publish_phase')!;
    expect(publish.inputSchema.properties!.phase).toMatchObject({ type: 'object', required: expect.arrayContaining(['workouts', 'schedule']) as string[] });
  });

  it('leaves out tools the key cannot use', async () => {
    const reader = await world.connect(subject, [read]);
    expect((await reader.client.listTools()).tools.map(({ name }) => name)).toEqual(READS.filter((name) => name !== 'get_body_metrics'));
    const planner = await world.connect(subject, [read, plan]);
    expect((await planner.client.listTools()).tools).toHaveLength(READS.length - 1 + WRITES.length);
  });

  it('serves COACH.md word for word', async () => {
    const { client } = await world.connect(subject, [read]);
    const { resources } = await client.listResources();
    expect(resources.map(({ uri, mimeType }) => ({ uri, mimeType }))).toEqual([{ uri: 'spark://coach/protocol', mimeType: 'text/markdown' }]);
    const { contents } = await client.readResource({ uri: resources[0]!.uri });
    expect(contents).toEqual([
      { uri: 'spark://coach/protocol', mimeType: 'text/markdown', text: readFileSync(new URL('../../COACH.md', import.meta.url), 'utf8') },
    ]);
    await expect(client.readResource({ uri: 'spark://coach/other' })).rejects.toThrow('Unknown resource');
    expect(client.getInstructions()).toContain('get_coaching_brief');
  });

  it('rejects an unknown tool, including the athlete-only ones', async () => {
    const { client } = await world.connect(subject);
    await expect(client.callTool({ name: 'log_set', arguments: {} })).rejects.toThrow('Unknown tool');
  });
});

describe('authentication', () => {
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  it('asks a caller without a key for one, and offers no OAuth', async () => {
    const response = await world.post(LIST);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="spark"');
    const client = new Client({ name: 'synthetic-coach', version: '0.0.0' });
    await expect(client.connect(new StreamableHTTPClientTransport(new URL(`${world.url}/mcp`)))).rejects.toMatchObject({ code: 401 });
    expect((await fetch(`${world.url}/.well-known/oauth-protected-resource/mcp`)).status).toBe(401);
  });

  it('refuses everything but a live key, always with the same answer', async () => {
    const { store, ctx } = await world.app(BOREALIS.subject);
    const mint = async (days = 90) => {
      const { key, info } = await createMcpKey(store, { ...write(0), payload: { label: 'Synthetic', scopes: ['read'], days } }, ctx());
      return { key: key!, id: info.id };
    };
    const live = await mint();
    const revoked = await mint();
    await revokeMcpKey(store, revoked.id);
    const aurora = await world.keyFor(subject);
    const refused = {
      revoked: revoked.key,
      unknown: `sparkmcp_${'0'.repeat(16)}.${'s'.repeat(43)}`,
      'another athlete’s secret': `sparkmcp_${live.id}.${aurora.split('.')[1]!}`,
      malformed: 'not-a-key',
      'the app’s ID token': world.issuer.mintAppToken({ subject }),
      'a delegated access token': world.issuer.mintDelegatedToken({ subject }),
    };
    for (const [name, credential] of Object.entries(refused)) {
      const response = await world.post(LIST, bearer(credential));
      expect(response.status, name).toBe(401);
      expect(response.headers.get('www-authenticate'), name).toBe('Bearer realm="spark", error="invalid_token", error_description="The key is not valid"');
      expect(await response.json(), name).toEqual({ error: 'unauthenticated', error_description: expect.stringContaining('Create one in Spark') as string });
    }
    expect((await world.post(LIST, bearer(live.key))).status).toBe(200);
    const { now } = world.state;
    world.state.now = new Date(now.getTime() + 91 * 86_400_000);
    expect((await world.post(LIST, bearer(live.key))).status).toBe(401);
    world.state.now = now;
  });

  it('cannot manage keys with a key, here or over the API', async () => {
    const { client } = await world.connect(subject);
    const names = (await client.listTools()).tools.map(({ name }) => name);
    expect(names.filter((name) => /key|token|credential/i.test(name))).toEqual([]);
    const key = await world.keyFor(subject);
    expect((await fetch(`${world.url}/mcp-keys`, { headers: bearer(key) })).status).toBe(401);
    expect((await world.post({ ...write(0), payload: { label: 'More', scopes: ['read'] } }, bearer(key), '/mcp-keys')).status).toBe(401);
  });

  it('shows the athlete when a key was last used', async () => {
    const { store } = await world.app(BOREALIS.subject);
    await world.connect(BOREALIS.subject, [read]);
    const used = (await listMcpKeys(store)).filter(({ label }) => label === 'Synthetic coach');
    expect(used).toMatchObject([{ lastUsedAt: world.state.now.toISOString() }]);
  });

  it('checks every request by itself and keeps no session', async () => {
    const first = await world.post(LIST, bearer(await world.keyFor(subject)));
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toContain('application/json');
    expect(first.headers.get('mcp-session-id')).toBeNull();
    expect((await world.post(LIST)).status).toBe(401);
  });

  it('answers other methods, origins and bodies plainly', async () => {
    const headers = { ...bearer(await world.keyFor(subject)), accept: 'text/event-stream' };
    const stream = await fetch(`${world.url}/mcp`, { headers });
    expect([stream.status, stream.headers.get('allow')]).toEqual([405, 'POST']);
    expect((await world.post(LIST, { ...headers, origin: 'https://elsewhere.invalid' })).status).toBe(403);
    expect((await world.post({ ...LIST, params: { filler: 'x'.repeat(MAX_BODY_BYTES) } }, headers)).status).toBe(413);
  });

  it('logs calls by key ID, without secrets, identity or arguments', async () => {
    const { call, token } = await world.connect(subject);
    await call('get_exercise_history', { exercise: 'bench.flat.barbell' });
    await call('get_phase', { phaseId: 'private-phase-id' });
    await world.post(LIST, bearer('eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln'));
    const [id, secret] = token.slice('sparkmcp_'.length).split('.');
    const log = world.log.join('\n');
    expect(log).toContain('"tool":"get_exercise_history","outcome":"ok"');
    expect(log).toContain('"tool":"get_phase","outcome":"not_found"');
    expect(log).toContain(`"keyId":"${id}"`);
    for (const reason of ['missing', 'malformed', 'unknown_key', 'wrong_secret', 'expired']) expect(log).toContain(`"reason":"${reason}"`);
    for (const word of [token, secret!, 'eyJ', 'Bearer', subject, 'private-phase-id']) expect(log).not.toContain(word);
  });
});

it('hands out local keys on request, and never in production', async () => {
  const response = await world.post({ athlete: 'cirrus', scopes: ['read'] }, {}, '/__dev/mcp-key');
  const { key } = (await response.json()) as { key: string };
  expect((await world.post(LIST, { authorization: `Bearer ${key}` })).status).toBe(200);
  expect((await world.post({ athlete: 'NOT VALID' }, {}, '/__dev/mcp-key')).status).toBe(422);
  expect((await world.post({ athlete: 'cirrus', scopes: ['everything'] }, {}, '/__dev/mcp-key')).status).toBe(422);
  const { table, issuer } = world;
  await expect(startDevStack({ table, issuer, env: { NODE_ENV: 'production' } })).rejects.toThrow('never runs in production');
});

describe('createHandlerFromEnv', () => {
  const env = { TABLE_NAME: 'synthetic-table', AWS_REGION: 'us-east-1' };

  it('refuses to start without a table', () => {
    expect(() => createHandlerFromEnv({ ...env, TABLE_NAME: ' ' })).toThrow('TABLE_NAME is not set');
  });

  it('answers 401 before it reads anything, and serves no other path', async () => {
    const event = { rawPath: '/mcp', headers: {}, requestContext: { requestId: 'r', http: { method: 'POST' } } };
    expect((await createHandlerFromEnv(env)(event as never)).statusCode).toBe(401);
    expect((await createHandlerFromEnv(env)({ ...event, rawPath: '/other' } as never)).statusCode).toBe(404);
  });
});

describe('revoking from the app', () => {
  it('cannot be blocked by anything that the key wrote', async () => {
    const world = await createWorld();
    try {
      const { subject, profile } = AURORA;
      const app = { authorization: `Bearer ${world.issuer.mintAppToken({ subject })}`, 'content-type': 'application/json' };
      const rest = async (method: string, path: string, body?: object) => {
        const response = await fetch(world.url + path, { method, headers: app, ...(body && { body: JSON.stringify(body) }) });
        return { status: response.status, body: (await response.json()) as Record<string, unknown> };
      };
      const coach = await world.connect(subject, [read, plan]);
      const id = /^sparkmcp_([0-9a-f]+)\./.exec(coach.token)![1]!;
      const { revision, updatedAt: _, ...rest0 } = profile;
      const submitted = Object.fromEntries(Object.entries(rest0).filter(([name]) => !['goals', 'restrictions', 'notes'].includes(name)));
      const poison = [`mcpKey.revoke.${id}`, `mcpKey.create.${id}`, 'mcpKey.create', id, 'MCPKEYS', `MCPKEY:${id}`];
      for (const [i, operationId] of poison.entries()) {
        const answer = await coach.call('update_profile', { profile: submitted, operationId, expectedRevision: revision + i });
        expect(answer.error, operationId).toBeUndefined();
      }

      // The athlete can still make a key, even under an ID that the coach used first.
      const minted = await rest('POST', '/mcp-keys', { operationId: 'mcpKey.create', expectedRevision: 0, payload: { label: 'Second', scopes: ['read'] } });
      expect(minted.status).toBe(200);
      expect(minted.body.key).toMatch(/^sparkmcp_/);

      expect(await rest('DELETE', `/mcp-keys/${id}`)).toEqual({ status: 200, body: { revoked: true } });
      const { items } = (await rest('GET', '/mcp-keys')).body as { items: { id: string }[] };
      expect(items.map((item) => item.id)).toEqual([(minted.body.info as { id: string }).id]);
      const next = await world.post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization: `Bearer ${coach.token}` });
      expect(next.status).toBe(401);
    } finally {
      await world.close();
    }
  });
});
