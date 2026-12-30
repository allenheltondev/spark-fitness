import { trendReport, type TrendReport } from '@spark/analytics';
import { fixtures } from '@spark/domain';
import type { Mood } from '@spark/domain';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalIssuer } from '../auth/localIssuer';
import { seedDemo } from '../dev/seed';
import { createRouter, type HttpHandler } from '../http/router';
import { routes } from '../http/routes';
import { createLogger } from '../log';
import { createMemoryTable } from '../store/memoryTable';
import { createTenantStore, type TenantStore } from '../store/tenantStore';
import { getTrends } from './progress';
import { getSession, loadAnalyticsInput, PRIVATE_BODY_WEIGHT } from './sessionReads';
import { annotateSession } from './sessions';
import { MAX_EXCLUSIONS } from './targets';
import { op } from './testing';

const { ATHLETE_AURORA: A, ATHLETE_BOREALIS: B } = fixtures;
const NOW = new Date('2030-03-13T15:00:00.000Z');
const BENCH = 'bench.flat.barbell';
const PULL_UP = 'pull-up.strict.bodyweight';
const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();
const tokens = { a: issuer.mintAppToken({ subject: A.subject }), b: issuer.mintAppToken({ subject: B.subject }) };

let router: HttpHandler;
let stores: Record<'a' | 'b', TenantStore>;

async function get(token: string, query: Record<string, string> = {}) {
  const event = {
    rawPath: '/progress/trends',
    queryStringParameters: query,
    headers: { authorization: `Bearer ${token}` },
    requestContext: { requestId: 'request-1', http: { method: 'GET', path: '/progress/trends' } },
  } as unknown as APIGatewayProxyEventV2;
  const response = await router(event);
  return { status: response.statusCode!, body: JSON.parse(response.body!) as TrendReport };
}

/** Answers on the same session IDs for both athletes. */
async function setMoods(store: TenantStore, change: NonNullable<Mood['change']>) {
  for (const id of ['bench-1', 'bench-2', 'squat-1', 'squat-2', 'session-1']) {
    const { session } = await getSession(store, id, { sensitive: true });
    await annotateSession(store, id, op(session.revision, { mood: { change } }));
  }
}

beforeEach(async () => {
  const table = createMemoryTable();
  router = createRouter({ routes, authenticate, table, logger: createLogger(() => {}), isAllowedOrigin: () => false, now: () => NOW });
  const storeFor = async (athlete: fixtures.SyntheticAthlete, token: string) => {
    const store = createTenantStore(table, await authenticate({ headers: { authorization: `Bearer ${token}` } }), { now: () => NOW });
    await seedDemo(store, athlete, NOW);
    return store;
  };
  stores = { a: await storeFor(A, tokens.a), b: await storeFor(B, tokens.b) };
});

describe('trends', () => {
  it('returns what analytics computes, with a bounded list of exclusions', async () => {
    const { status, body } = await get(tokens.a, { exercise: BENCH });
    expect(status).toBe(200);
    const direct = trendReport(await loadAnalyticsInput(stores.a, NOW, { sensitive: true }), { exercise: BENCH, mood: true });
    expect(body.exercise!.strength).toEqual(JSON.parse(JSON.stringify(direct.exercise!.strength)));
    expect(body.lifts.map(({ exercise }) => exercise.name)).toEqual(['Back squat', 'Bench press', 'Deadlift']);
    expect(body.exercise!.strength.trend).toMatchObject({ value: { direction: 'up' }, unit: 'lb', methodVersion: 'trend-v2' });
    expect(body.exercise!.strength.forecast).toMatchObject({ value: null, missing: { code: 'backtest_too_short' } });
    for (const metric of [body.exercise!.strength.trend, body.exercise!.density.series, body.exercise!.pace.series]) {
      expect(metric.exclusions.length).toBeLessThanOrEqual(MAX_EXCLUSIONS);
    }
  });

  it('keeps two athletes with the same record IDs apart', async () => {
    await setMoods(stores.a, 'better');
    await setMoods(stores.b, 'worse');
    const [a, b] = [(await get(tokens.a, { exercise: BENCH })).body, (await get(tokens.b, { exercise: BENCH })).body];
    expect(a.mood.value!.counts).toEqual({ better: 5, same: 0, worse: 0 });
    expect(b.mood.value!.counts).toEqual({ better: 0, same: 0, worse: 5 });
    const { trend: trendA } = a.exercise!.strength;
    const { trend: trendB } = b.exercise!.strength;
    expect([trendA.unit, trendB.unit]).toEqual(['lb', 'kg']);
    const ids = ({ sourceIds }: typeof trendA) => sourceIds.map(({ sessionId }) => sessionId);
    expect(ids(trendA).filter((id) => ids(trendB).includes(id)).length).toBeGreaterThan(5);
    expect(trendA.value!.perWeek).not.toBeCloseTo(trendB.value!.perWeek!, 3);
  });

  it('withholds mood and body weight without the sensitive permission, the same whether or not they exist', async () => {
    const before = await getTrends(stores.a, { exercise: PULL_UP }, NOW);
    await setMoods(stores.a, 'worse');
    const reader = await getTrends(stores.a, { exercise: PULL_UP }, NOW);
    expect(reader).toEqual(before);
    expect(reader.mood).toMatchObject({ value: null, missing: { code: 'private' }, sampleSize: 0, sourceIds: [] });
    expect(reader.exercise!.density.series).toMatchObject({ value: null, limitations: expect.arrayContaining([PRIVATE_BODY_WEIGHT]) as string[] });
    const owner = await getTrends(stores.a, { exercise: PULL_UP }, NOW, { sensitive: true });
    expect(owner.mood.value).toMatchObject({ counts: { worse: 5 }, answered: 5 });
    expect(owner.exercise!.density.series.status).toBe('available');
    expect(JSON.stringify(owner)).not.toContain(PRIVATE_BODY_WEIGHT);
  });

  it('limits the evidence to a phase or dates and names bad arguments', async () => {
    const phase = (await get(tokens.a, { phaseId: 'phase-1', exercise: BENCH })).body;
    expect(phase.period.from).toBe('2030-03-06');
    expect(phase.exercise!.strength.trend).toMatchObject({ value: null, missing: { code: 'too_few_sessions' } });
    const past = (await get(tokens.a, { to: '2030-03-01', exercise: BENCH })).body;
    expect(past.period.to).toBe('2030-03-01');
    expect(past.exercise!.strength.forecast).toMatchObject({ missing: { code: 'not_current' } });
    expect((await get(tokens.a, { phaseId: 'nope' })).status).toBe(404);
    for (const query of [{ exercise: 'Not real' }, { from: '2030-02-30' }, { from: '2030-03-02', to: '2030-03-01' }, { phaseId: 'phase-1', to: '2030-03-01' }]) {
      expect((await get(tokens.a, query)).status, JSON.stringify(query)).toBe(422);
    }
  });
});
