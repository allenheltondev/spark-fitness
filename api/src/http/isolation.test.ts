import { fixtures } from '@spark/domain';
import { beforeEach, expect, it } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { createLocalIssuer } from '../auth/localIssuer';
import { seedDemo } from '../dev/seed';
import { createLogger } from '../log';
import { createMcpKey } from '../services/mcpKeys';
import { logBodyMetric } from '../services/metrics';
import { getPhase, publishPhase } from '../services/plan';
import { RecordTypeSchema } from '../services/records';
import { startSession } from '../services/sessions';
import { at, draftOf, MONDAY, op } from '../services/testing';
import { createMemoryTable } from '../store/memoryTable';
import { createTenantStore, type TenantStore } from '../store/tenantStore';
import { createRouter } from './router';
import { routes } from './routes';

const { ATHLETE_AURORA: A, ATHLETE_BOREALIS: B } = fixtures;
/** IDs that only B has. */
const HIDDEN = 'only-b';
const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();
const headers = ({ subject }: { subject: string }) => ({ authorization: `Bearer ${issuer.mintAppToken({ subject })}` });

/** The API with A's demo data, with or without B beside it under the same IDs. */
async function createWorld(withB: boolean) {
  const table = createMemoryTable();
  const now = () => new Date(MONDAY);
  const router = createRouter({ routes, authenticate, table, logger: createLogger(() => undefined), isAllowedOrigin: () => false, now });
  const storeOf = async (athlete: typeof A) => createTenantStore(table, await authenticate({ headers: headers(athlete) }), { now });
  const a = await storeOf(A);
  const b = await storeOf(B);
  await seedDemo(a, A, now());
  let hiddenKey = 'no-such-key';
  if (withB) {
    await seedDemo(b, B, now());
    await publishPhase(b, op(0, draftOf(B, { id: HIDDEN, name: 'Only B' })), at(MONDAY));
    await startSession(
      b,
      op(0, { sessionId: HIDDEN, phaseId: HIDDEN, occurrenceId: 'day-6', snapshot: { phaseRevision: 1, prescription: draftOf(B).workouts[0]! } }),
      at(MONDAY),
    );
    await logBodyMetric(b, op(0, { id: HIDDEN, kind: 'body-weight', value: 87.4, unit: 'kg', observedOn: '2026-01-12' }), at(MONDAY));
    hiddenKey = (await createMcpKey(b, op(0, { label: 'B', scopes: ['read'] }), at(MONDAY))).info.id;
  }
  const call = async (athlete: typeof A, method: string, path: string, query?: Record<string, string>, body?: unknown) => {
    const event = {
      version: '2.0',
      rawPath: path,
      headers: headers(athlete),
      ...(query && { queryStringParameters: query }),
      requestContext: { requestId: 'request-1', http: { method, path } },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      isBase64Encoded: false,
    } as unknown as APIGatewayProxyEventV2;
    const { statusCode, body: text } = await router(event);
    return { status: statusCode, text: text ?? '' };
  };
  return { a, b, call, hiddenKey };
}
type World = Awaited<ReturnType<typeof createWorld>>;

interface Case {
  route: string;
  params?: Record<string, string>;
  query?: Record<string, string>;
  body?: unknown;
}
const BENCH = 'bench.flat.barbell';
const DAY = { phaseId: 'phase-1', occurrenceId: 'day-6' };
const TODAY = { phaseId: 'phase-1', occurrenceId: 'day-4' };
const S = { sessionId: 'session-new' };
const SET = { ...S, targetId: 'bench-1' };

/** A valid request for every route, in an order that works. */
async function cases(a: TenantStore): Promise<Case[]> {
  const { revision, updatedAt: _, ...draft } = await getPhase(a, 'phase-1');
  const { revision: profileRevision, updatedAt: __, ...profile } = { updatedAt: '', ...A.profile };
  const write = (() => {
    let n = 0;
    return (expectedRevision: number, payload: unknown = {}) => ({ operationId: `write-${++n}`, expectedRevision, payload });
  })();
  const position = { blockId: 'bench-block', round: 1, movementId: 'bench', targetId: 'bench-1' };
  return [
    { route: 'GET /health' },
    { route: 'GET /me' },
    { route: 'GET /profile' },
    ...RecordTypeSchema.options.map((type) => ({ route: 'GET /records/{type}', params: { type } })),
    { route: 'GET /export' },
    { route: 'GET /today' },
    { route: 'GET /calendar', query: { from: '2026-01-01', to: '2026-02-20' } },
    { route: 'GET /workouts', query: { date: '2026-01-12' } },
    { route: 'GET /phases' },
    { route: 'POST /phases/evaluate', body: { expectedRevision: revision, payload: draft } },
    { route: 'GET /phases/{phaseId}', params: { phaseId: 'phase-1' } },
    { route: 'GET /phases/{phaseId}/workouts/{occurrenceId}', params: DAY },
    { route: 'GET /phases/{phaseId}/workouts/{occurrenceId}/comparables', params: DAY },
    { route: 'GET /phases/{phaseId}/workouts/{occurrenceId}/ghost', params: DAY },
    { route: 'GET /sessions' },
    { route: 'GET /sessions/{sessionId}', params: { sessionId: 'session-2' }, query: { revisions: 'true' } },
    { route: 'GET /sessions/{sessionId}/exceptions', params: { sessionId: 'session-2' } },
    { route: 'GET /sessions/{sessionId}/comparables', params: { sessionId: 'session-2' } },
    { route: 'GET /sessions/{sessionId}/ghost', params: { sessionId: 'session-2' } },
    { route: 'GET /sessions/{sessionId}/records', params: { sessionId: 'session-2' } },
    { route: 'GET /exercises/{exercise}/history', params: { exercise: BENCH } },
    { route: 'POST /targets/candidates', body: { requests: [{ exercise: BENCH, sets: 3, reps: 5, restSeconds: 120, targetRpe: 8 }] } },
    { route: 'GET /metrics', query: { kind: 'body-weight' } },
    { route: 'GET /metrics/latest-body-weight', query: { on: '2026-01-12' } },
    { route: 'GET /progress' },
    { route: 'GET /progress/records' },
    { route: 'GET /progress/trends' },
    { route: 'GET /progress/trends', query: { exercise: BENCH } },
    { route: 'GET /progress/exercises/{exercise}', params: { exercise: BENCH } },
    { route: 'GET /progress/exercises/{exercise}/history', params: { exercise: BENCH } },
    { route: 'GET /mcp-keys' },

    { route: 'PUT /profile', body: write(profileRevision, profile) },
    { route: 'PUT /phases/{phaseId}', params: { phaseId: 'phase-1' }, body: write(revision, { ...draft, name: 'Changed by A' }) },
    {
      route: 'PATCH /phases/{phaseId}/workouts',
      params: { phaseId: 'phase-1' },
      body: write(revision + 1, { changes: [{ occurrenceId: 'day-6', workout: { ...draft.workouts[1], id: 'changed-by-a' } }] }),
    },
    { route: 'POST /phases/{phaseId}/workouts/{occurrenceId}/reschedule', params: DAY, body: write(revision + 2, { toDate: '2026-01-15' }) },
    { route: 'POST /phases/{phaseId}/workouts/{occurrenceId}/skip', params: DAY, body: write(revision + 3) },
    {
      route: 'POST /phases/{phaseId}/workouts/{occurrenceId}/substitute',
      params: DAY,
      body: write(revision + 4, { movementId: 'bench', to: 'bench.flat.dumbbell' }),
    },
    { route: 'POST /sessions', body: write(0, { ...S, ...TODAY }) },
    { route: 'PATCH /sessions/{sessionId}', params: S, body: write(1, { notes: 'Fictional note' }) },
    { route: 'POST /sessions/{sessionId}/pause', params: S, body: write(2) },
    { route: 'POST /sessions/{sessionId}/resume', params: S, body: write(3) },
    { route: 'PUT /sessions/{sessionId}/execution', params: S, body: write(0, { state: { stage: 'working', position } }) },
    { route: 'PUT /sessions/{sessionId}/sets/{targetId}', params: SET, body: write(0) },
    { route: 'PATCH /sessions/{sessionId}/sets/{targetId}', params: SET, body: write(1, { actual: { reps: 4 } }) },
    { route: 'POST /sessions/{sessionId}/sets/{targetId}/undo', params: SET, body: write(2) },
    { route: 'POST /sessions/{sessionId}/sets/{targetId}/skip', params: SET, body: write(3) },
    { route: 'POST /sessions/{sessionId}/complete', params: S, body: write(4) },
    { route: 'POST /sessions', body: write(0, { sessionId: 'session-left', phaseId: 'phase-1', occurrenceId: 'day-5' }) },
    { route: 'POST /sessions/{sessionId}/abandon', params: { sessionId: 'session-left' }, body: write(1) },
    { route: 'POST /metrics', body: write(0, { id: 'metric-new', kind: 'body-weight', value: 150, unit: 'lb', observedOn: '2026-01-12' }) },
    { route: 'PATCH /metrics/{metricId}', params: { metricId: 'metric-new' }, body: write(1, { value: 151 }) },
    { route: 'POST /metrics/{metricId}/void', params: { metricId: 'metric-new' }, body: write(2) },
    { route: 'POST /mcp-keys', body: write(0, { label: 'Synthetic coach', scopes: ['read'] }) },
    { route: 'DELETE /mcp-keys/{keyId}', params: { keyId: 'no-such-key' } },
  ];
}

const send = (world: World, { route, params = {}, query, body }: Case, athlete = A) => {
  const [method = '', path = ''] = route.split(' ');
  return world.call(athlete, method, path.replace(/\{(\w+)\}/g, (_, name: string) => params[name]!), query, body);
};
const everything = async (store: TenantStore) => JSON.stringify((await store.exportAll()).records);
/** Keys are random. */
const settled = (text: string) => text.replace(/sparkmcp_[\w.-]+/g, 'KEY').replace(/"id":"[\w-]{16,}"/g, '"id":"RANDOM"').replace(/"exportedAt":"[^"]+"/, '');

let shared: World;
let alone: World;
beforeEach(async () => {
  [shared, alone] = await Promise.all([createWorld(true), createWorld(false)]);
});

it('answers one athlete on every route as if nobody else existed', async () => {
  const all = await cases(shared.a);
  // A new route needs a case here.
  expect([...new Set(all.map(({ route }) => route))].sort()).toEqual(routes.map(({ method, path }) => `${method} ${path}`).sort());
  const theirs = await everything(shared.b);
  for (const request of all) {
    const answer = await send(shared, request);
    expect(answer.status, `${request.route}: ${answer.text}`).toBe(200);
    expect(settled(answer.text), request.route).toBe(settled((await send(alone, request)).text));
  }
  expect(await everything(shared.b)).toBe(theirs);
});

it('knows nothing of a record that only the other athlete has', async () => {
  const named = /\{(phaseId|sessionId|metricId|keyId)\}/;
  const mine = await everything(shared.a);
  const theirs = await everything(shared.b);
  for (const request of (await cases(shared.a)).filter(({ route }) => named.test(route))) {
    const params = { ...request.params };
    for (const name of ['phaseId', 'sessionId', 'metricId']) if (params[name]) params[name] = HIDDEN;
    if (params.keyId) params.keyId = shared.hiddenKey;
    // The path and the draft must agree on the ID.
    const body = request.route === 'PUT /phases/{phaseId}' ? structuredClone(request.body) : request.body;
    if (body !== request.body) (body as { payload: { id: string } }).payload.id = HIDDEN;
    const hidden = { ...request, params, body };
    const answer = await send(shared, hidden);
    if (request.route === 'PUT /phases/{phaseId}') {
      // Publishing at revision 1 says only that A has no such phase yet.
      expect(answer.status).toBe(409);
      expect(JSON.parse(answer.text)).toMatchObject({ error: { currentRevision: 0 } });
    } else if (request.route.startsWith('DELETE /mcp-keys')) {
      expect(answer.text).toBe(JSON.stringify({ revoked: true }));
    } else {
      expect(answer.status, request.route).toBe(404);
    }
    expect(answer, request.route).toEqual(await send(alone, hidden));
  }
  expect((await send(shared, { route: 'GET /mcp-keys' }, B)).text).toContain(shared.hiddenKey);
  expect(await everything(shared.a)).toBe(mine);
  expect(await everything(shared.b)).toBe(theirs);
});

it('refuses the other athlete’s page cursors', async () => {
  const pages: Case[] = [
    { route: 'GET /sessions' },
    { route: 'GET /records/{type}', params: { type: 'session' } },
    { route: 'GET /exercises/{exercise}/history', params: { exercise: BENCH } },
    { route: 'GET /metrics', query: { kind: 'body-weight' } },
    { route: 'GET /progress/records' },
    { route: 'GET /progress/exercises/{exercise}/history', params: { exercise: BENCH } },
  ];
  for (const page of pages) {
    const first = { ...page, query: { ...page.query, limit: '1' } };
    const { nextCursor: cursor } = JSON.parse((await send(shared, first, B)).text) as { nextCursor?: string };
    expect(cursor, page.route).toEqual(expect.any(String));
    const next = { ...first, query: { ...first.query, cursor: cursor! } };
    expect((await send(shared, next, B)).status, page.route).toBe(200);
    expect((await send(shared, next)).status, page.route).toBe(422);
  }
});
