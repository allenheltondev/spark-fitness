import { AthleteProfileSchema, fixtures } from '@spark/domain';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalIssuer } from '../auth/localIssuer';
import { PERMISSIONS } from '../auth/principal';
import { seedAthlete } from '../dev/seed';
import { createLogger } from '../log';
import { createMemoryTable } from '../store/memoryTable';
import type { Table } from '../store/table';
import { createTenantStore } from '../store/tenantStore';
import { createRouter, MAX_BODY_BYTES, type HttpHandler } from './router';
import { routes } from './routes';

const { ATHLETE_AURORA: A, ATHLETE_BOREALIS: B } = fixtures;
const ORIGIN = 'https://spark.example';
const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();
const tokenA = issuer.mintAppToken({ subject: A.subject });
const tokenB = issuer.mintAppToken({ subject: B.subject });

let table: Table;
let router: HttpHandler;
let logs: string[];

interface CallOptions {
  token?: string;
  body?: unknown;
  rawBody?: string;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  authorizer?: unknown;
}

async function call(method: string, path: string, { token, body, rawBody, headers, query, authorizer }: CallOptions = {}) {
  const event = {
    version: '2.0',
    rawPath: path,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
    ...(query && { queryStringParameters: query }),
    requestContext: { requestId: 'request-1', http: { method, path }, authorizer },
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
    isBase64Encoded: false,
  } as unknown as APIGatewayProxyEventV2;
  const response = await router(event);
  return {
    status: response.statusCode,
    headers: response.headers ?? {},
    body: (response.body ? JSON.parse(response.body) : undefined) as Record<string, unknown> & {
      error: { code: string; currentRevision?: number; issues?: { path: string }[] };
    },
  };
}

const input = { schemaVersion: 1, timeZone: 'America/Denver', preferredUnit: 'kg' };
const put = (token: string, operationId: string, expectedRevision: number, payload: object = input) =>
  call('PUT', '/profile', { token, body: { operationId, expectedRevision, payload } });

beforeEach(async () => {
  table = createMemoryTable();
  logs = [];
  router = createRouter({
    routes,
    authenticate,
    table,
    logger: createLogger((line) => logs.push(line)),
    isAllowedOrigin: (origin) => origin === ORIGIN,
    now: () => new Date('2026-01-20T12:00:00.000Z'),
  });
  for (const [athlete, token] of [[A, tokenA], [B, tokenB]] as const) {
    const principal = await authenticate({ headers: { authorization: `Bearer ${token}` } });
    await seedAthlete(createTenantStore(table, principal), athlete);
  }
});

describe('authentication', () => {
  it('protects every route except health', async () => {
    expect((await call('GET', '/health')).body).toEqual({ status: 'ok', schemaVersion: 1 });
    for (const route of routes.filter((r) => !('public' in r))) {
      const response = await call(route.method, route.path.replace('{type}', 'phase'));
      expect(response.status, route.path).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(response.body.error.code).toBe('unauthenticated');
    }
    expect((await call('GET', '/unknown')).status).toBe(401);
  });

  it('does not say why a credential failed', async () => {
    const expired = await call('GET', '/me', { token: issuer.mintAppToken({ subject: A.subject, expiresInSeconds: -5 }) });
    const foreign = await call('GET', '/me', { token: issuer.mintAppToken({ subject: A.subject, claims: { aud: 'x' } }) });
    expect(expired.body).toEqual(foreign.body);
    expect(logs.join()).toContain('"reason":"expired"');
  });

  it('needs the route’s permission', async () => {
    const token = issuer.mintDelegatedToken({ subject: A.subject, permissions: [PERMISSIONS.read] });
    expect((await call('GET', '/profile', { token })).body).toEqual(A.profile);
    expect((await put(token, 'op', 1)).status).toBe(403);
    expect((await call('GET', '/export', { token })).status).toBe(403);
    expect((await call('GET', '/records/set', { token })).status).toBe(403);
  });
});

describe('isolation', () => {
  it('never lets the request choose the partition', async () => {
    const spoof = {
      headers: { 'x-athlete-id': A.subject, 'x-amzn-oidc-identity': A.subject },
      query: { athleteId: A.subject, subject: A.subject, sub: A.subject },
      authorizer: { jwt: { claims: { sub: A.subject }, scopes: null } },
    };
    expect((await call('GET', '/me', { token: tokenB, ...spoof })).body).toMatchObject({ subject: B.subject, profile: B.profile });
    expect((await call('GET', '/profile', { token: tokenB, ...spoof })).body).toEqual(B.profile);
    const exported = await call('GET', '/export', { token: tokenB, ...spoof });
    expect(JSON.stringify(exported.body)).not.toContain(A.subject);

    for (const extra of [{ athleteId: A.subject }, { subject: A.subject }]) {
      const inPayload = await put(tokenB, 'spoof', 1, { ...input, ...extra });
      expect(inPayload.status).toBe(422);
      const inEnvelope = await call('PUT', '/profile', {
        token: tokenB,
        body: { operationId: 'spoof', expectedRevision: 1, payload: input, ...extra },
      });
      expect(inEnvelope.status).toBe(422);
    }
    expect((await call('GET', `/profile/${A.subject}`, { token: tokenB })).status).toBe(404);
    expect((await call('GET', '/profile', { token: tokenA })).body).toEqual(A.profile);
  });

  it('exports and lists only the caller’s records', async () => {
    const a = (await call('GET', '/export', { token: tokenA })).body as unknown as { records: { data: unknown }[] };
    const b = (await call('GET', '/export', { token: tokenB })).body as unknown as { records: { data: unknown }[] };
    expect(a.records.map(({ data }) => data)).toEqual(expect.arrayContaining([A.phase, ...A.record.results]));
    expect(b.records.map(({ data }) => data)).toEqual(expect.arrayContaining([B.phase, ...B.record.results]));
    expect(a.records).toHaveLength(b.records.length);
    expect((await call('GET', '/records/phase', { token: tokenB })).body).toMatchObject({ items: [{ data: B.phase }] });
  });

  it('refuses another athlete’s cursor and pages that are too large', async () => {
    const first = await call('GET', '/records/set', { token: tokenA, query: { limit: '3' } });
    expect(first.body.items).toHaveLength(3);
    const cursor = first.body.nextCursor as string;
    const next = await call('GET', '/records/set', { token: tokenA, query: { limit: '3', cursor } });
    expect(next.status).toBe(200);
    expect(next.body.items).not.toEqual(first.body.items);
    const stolen = await call('GET', '/records/set', { token: tokenB, query: { cursor } });
    expect(stolen.status).toBe(422);
    expect(stolen.body.error.issues?.[0]?.path).toBe('cursor');
    for (const limit of ['0', '101', 'all', '-1']) {
      const response = await call('GET', '/records/set', { token: tokenA, query: { limit } });
      expect(response.body.error.issues?.[0]?.path, limit).toBe('limit');
    }
    expect((await call('GET', '/records/operation', { token: tokenA })).status).toBe(422);
  });
});

describe('profile updates', () => {
  it('creates, updates and replays, separately for each athlete', async () => {
    const newcomer = issuer.mintAppToken({ subject: 'synthetic-sub-newcomer' });
    expect((await call('GET', '/profile', { token: newcomer })).status).toBe(404);
    expect((await call('GET', '/me', { token: newcomer })).body.profile).toBeNull();
    expect((await put(newcomer, 'op-1', 0)).body).toMatchObject({ revision: 1 });

    const updated = await put(tokenA, 'op-1', 1);
    expect(updated.status).toBe(200);
    expect(AthleteProfileSchema.parse(updated.body)).toEqual({ ...input, revision: 2, updatedAt: '2026-01-20T12:00:00.000Z' });
    expect((await put(tokenA, 'op-1', 1)).body).toEqual(updated.body);
    expect((await call('GET', '/profile', { token: tokenB })).body).toEqual(B.profile);
    expect((await put(tokenB, 'op-1', 1, { ...input, timeZone: 'Asia/Tokyo' })).body).toMatchObject({ timeZone: 'Asia/Tokyo' });
  });

  it('answers 409 to a stale revision without overwriting', async () => {
    await put(tokenA, 'op-1', 1);
    const stale = await put(tokenA, 'op-2', 1, { ...input, timeZone: 'Asia/Tokyo' });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: 'revision_conflict', currentRevision: 2 });
    expect((await call('GET', '/profile', { token: tokenA })).body.timeZone).toBe('America/Denver');
  });

  it('answers 409 when an operation ID is reused for something else', async () => {
    await put(tokenA, 'op-1', 1);
    const reused = await put(tokenA, 'op-1', 2);
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('operation_conflict');
  });

  it('answers 422 with field paths', async () => {
    const response = await put(tokenA, 'op-1', 1, { ...input, timeZone: 'Mars/Olympus' });
    expect(response.status).toBe(422);
    expect(response.body.error.issues).toMatchObject([{ path: 'payload.timeZone', severity: 'error' }]);
  });
});

describe('transport', () => {
  it('limits request bodies and rejects invalid JSON', async () => {
    const large = await call('PUT', '/profile', { token: tokenA, rawBody: `"${'x'.repeat(MAX_BODY_BYTES)}"` });
    expect(large.status).toBe(413);
    expect((await call('PUT', '/profile', { token: tokenA, rawBody: '{' })).status).toBe(400);
    expect((await call('PUT', '/profile', { token: tokenA })).status).toBe(400);
  });

  it('distinguishes unknown paths from unsupported methods', async () => {
    expect((await call('GET', '/nope', { token: tokenA })).status).toBe(404);
    expect((await call('DELETE', '/profile', { token: tokenA })).status).toBe(405);
    expect((await call('GET', '/records/%E0', { token: tokenA })).status).toBe(404);
  });

  it('allows only the app origin', async () => {
    const allowed = await call('OPTIONS', '/profile', { headers: { origin: ORIGIN } });
    expect(allowed.status).toBe(204);
    expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);
    const rejected = await call('GET', '/me', { headers: { origin: 'https://elsewhere.example' } });
    expect(rejected.headers).not.toHaveProperty('access-control-allow-origin');
    const unauthenticated = await call('GET', '/me', { headers: { origin: ORIGIN } });
    expect(unauthenticated.headers['access-control-allow-origin']).toBe(ORIGIN);
  });

  it('hides unexpected failures and keeps credentials and records out of logs', async () => {
    await put(tokenA, 'op-1', 1);
    await call('GET', '/export', { token: tokenA });
    table.get = () => Promise.reject(new Error(`exploded on USER#${A.subject} with ${tokenA}`));
    const response = await call('GET', '/profile', { token: tokenA });
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: { code: 'internal', message: 'Something went wrong', requestId: 'request-1' } });
    const output = logs.join('\n');
    expect(output).toContain('exploded');
    for (const secret of [tokenA, A.subject, 'America/Denver']) expect(output).not.toContain(secret);
  });
});
