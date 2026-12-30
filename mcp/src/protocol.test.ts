import { readFileSync } from 'node:fs';
import { discoverOAuthProtectedResourceMetadata, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { LOCAL_APP_CLIENT_ID, LOCAL_COACH_CLIENT_ID } from '@spark/api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDevStack } from './dev/server';
import { createHandlerFromEnv } from './handlers/mcp';
import { AURORA, createWorld, plan, read, sensitive, type World } from './testing';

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

  it('leaves out tools the token cannot use', async () => {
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

  it('publishes protected-resource metadata at both locations', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const response = await fetch(world.url + path);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        resource: `${world.url}/mcp`,
        authorization_servers: ['https://cognito-idp.us-east-1.amazonaws.com/us-east-1_SyntheticPool'],
        scopes_supported: [read, plan, sensitive],
      });
    }
  });

  it('points a caller without a token at the metadata', async () => {
    const response = await world.post(LIST);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${world.url}/.well-known/oauth-protected-resource/mcp"`,
    );
    const client = new Client({ name: 'synthetic-coach', version: '0.0.0' });
    await expect(client.connect(new StreamableHTTPClientTransport(new URL(`${world.url}/mcp`)))).rejects.toMatchObject({ code: 401 });

    // The SDK's own discovery accepts the header and the document.
    const { resourceMetadataUrl } = extractWWWAuthenticateParams(response);
    const metadata = await discoverOAuthProtectedResourceMetadata(`${world.url}/mcp`, { resourceMetadataUrl: resourceMetadataUrl! });
    expect(metadata.resource).toBe(`${world.url}/mcp`);
  });

  it.each([
    ['expired', () => world.issuer.mintDelegatedToken({ subject, expiresInSeconds: -60 })],
    ['for another client', () => world.issuer.mintDelegatedToken({ subject, claims: { client_id: 'synthetic-other-client' } })],
    ['from the app, as an access token', () => world.issuer.mintDelegatedToken({ subject, claims: { client_id: LOCAL_APP_CLIENT_ID } })],
    ['the app’s ID token', () => world.issuer.mintAppToken({ subject })],
    ['an ID token for the coaching client', () => world.issuer.mintAppToken({ subject, claims: { aud: LOCAL_COACH_CLIENT_ID } })],
    ['from another issuer', () => world.issuer.mintDelegatedToken({ subject, claims: { iss: 'https://issuer.invalid' } })],
    ['malformed', () => 'not-a-token'],
  ])('refuses a token that is %s', async (_, mint) => {
    const response = await world.post(LIST, bearer(mint()));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer error="invalid_token".*resource_metadata="http/);
    expect(await response.json()).toEqual({ error: 'unauthenticated', error_description: 'Sign in and try again' });
  });

  it('asks for more scope when a token has no read permission', async () => {
    const response = await world.post(LIST, bearer(world.issuer.mintDelegatedToken({ subject, permissions: [plan] })));
    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toContain('error="insufficient_scope", scope="spark/read"');
  });

  it('checks every request by itself and keeps no session', async () => {
    const token = world.issuer.mintDelegatedToken({ subject });
    const first = await world.post(LIST, bearer(token));
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toContain('application/json');
    expect(first.headers.get('mcp-session-id')).toBeNull();
    expect((await world.post(LIST)).status).toBe(401);
  });

  it('answers other methods, origins, paths and bodies plainly', async () => {
    const headers = { ...bearer(world.issuer.mintDelegatedToken({ subject })), accept: 'text/event-stream' };
    const stream = await fetch(`${world.url}/mcp`, { headers });
    expect([stream.status, stream.headers.get('allow')]).toEqual([405, 'POST']);
    expect((await world.post(LIST, { ...headers, origin: 'https://elsewhere.invalid' })).status).toBe(403);
    expect((await world.post(LIST, headers, '/other')).status).toBe(404);
    expect((await world.post({ ...LIST, params: { filler: 'x'.repeat(300_000) } }, headers)).status).toBe(413);
  });

  it('logs calls without tokens, identity or arguments', async () => {
    const { call, token } = await world.connect(subject);
    await call('get_exercise_history', { exercise: 'bench.flat.barbell' });
    await call('get_phase', { phaseId: 'private-phase-id' });
    await world.post(LIST, bearer('eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln'));
    const log = world.log.join('\n');
    expect(log).toContain('"tool":"get_exercise_history","outcome":"ok"');
    expect(log).toContain('"tool":"get_phase","outcome":"not_found"');
    expect(log).toContain('"reason":"expired"');
    for (const secret of [token, token.split('.')[1]!, 'eyJ', 'Bearer', subject, 'private-phase-id']) expect(log).not.toContain(secret);
  });
});

it('mints local tokens on request, and never in production', async () => {
  const response = await world.post({ athlete: 'aurora', permissions: [read] }, {}, '/__dev/token');
  const { token } = (await response.json()) as { token: string };
  expect((await world.post(LIST, { authorization: `Bearer ${token}` })).status).toBe(200);
  expect((await world.post({ athlete: 'NOT VALID' }, {}, '/__dev/token')).status).toBe(422);
  const { table, issuer } = world;
  await expect(startDevStack({ table, issuer, env: { NODE_ENV: 'production' } })).rejects.toThrow('never runs in production');
});

describe('createHandlerFromEnv', () => {
  const env = { USER_POOL_ID: 'eu-west-1_SyntheticPool', MCP_CLIENT_IDS: 'synthetic-coach-client', TABLE_NAME: 'synthetic-table', MCP_RESOURCE_URL: 'https://spark.invalid/mcp' };
  const metadata = async () => {
    const http = { method: 'GET', path: '', protocol: '', sourceIp: '', userAgent: '' };
    const event = {
      rawPath: '/.well-known/oauth-protected-resource',
      headers: { host: 'forged.invalid' },
      requestContext: { requestId: 'r', domainName: 'api.spark.invalid', http },
    };
    const response = await createHandlerFromEnv(env)(event as never);
    return JSON.parse(response.body!) as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
  };

  it('publishes its URL, its issuer and the scopes of its own resource server', async () => {
    expect(await metadata()).toMatchObject({
      resource: 'https://spark.invalid/mcp',
      authorization_servers: ['https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_SyntheticPool'],
      // What Cognito accepts beside `resource`.
      scopes_supported: ['https://spark.invalid/mcp/read', 'https://spark.invalid/mcp/plan', 'https://spark.invalid/mcp/sensitive'],
    });
  });

  it.each(Object.keys(env))('refuses to start without %s', (name) => {
    expect(() => createHandlerFromEnv({ ...env, [name]: '' })).toThrow(`${name} is not set`);
  });
});
