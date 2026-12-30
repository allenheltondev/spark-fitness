import { addDays, fixtures } from '@spark/domain';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalIssuer } from '../auth/localIssuer';
import { PERMISSIONS } from '../auth/principal';
import { seedDemo } from '../dev/seed';
import { createLogger } from '../log';
import { logBodyMetric } from '../services/metrics';
import { loadAnalyticsInput, PRIVATE_BODY_WEIGHT } from '../services/sessionReads';
import { createMemoryTable } from '../store/memoryTable';
import { createTenantStore, type TenantStore } from '../store/tenantStore';
import { createRouter, type HttpHandler } from './router';
import { routes } from './routes';

const { ATHLETE_AURORA: A, ATHLETE_BOREALIS: B } = fixtures;
const NOW = new Date('2026-01-12T15:00:00.000Z');
const PULL_UPS = '/phases/phase-1/workouts/day-5/comparables';
/** Everything a transport derives from analytics, on the days with bodyweight sets. */
const PATHS = [PULL_UPS, '/sessions/session-1/comparables', '/sessions/session-2/comparables', '/sessions/session-1/records'];

const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();
let router: HttpHandler;
let stores: Record<'a' | 'b', TenantStore>;

async function get(path: string, token: string) {
  const event = {
    rawPath: path,
    headers: { authorization: `Bearer ${token}` },
    requestContext: { requestId: 'request-1', http: { method: 'GET', path } },
  } as unknown as APIGatewayProxyEventV2;
  const response = await router(event);
  expect(response.statusCode, path).toBe(200);
  return response.body!;
}

/** Totals of the sets whose load is a change from body weight. */
function bodyweightTotals(value: unknown): (number | null)[] {
  if (typeof value !== 'object' || value === null) return [];
  const { load, totalLoad } = value as { load?: { basis?: string } | null; totalLoad?: { value: number } | null };
  const own = load?.basis === 'bodyweight' && totalLoad !== undefined ? [totalLoad?.value ?? null] : [];
  return [...own, ...Object.values(value).flatMap(bodyweightTotals)];
}

beforeEach(async () => {
  const table = createMemoryTable();
  router = createRouter({ routes, authenticate, table, logger: createLogger(() => {}), isAllowedOrigin: () => false, now: () => NOW });
  const seeded = async (athlete: fixtures.SyntheticAthlete) => {
    const principal = await authenticate({ headers: { authorization: `Bearer ${issuer.mintAppToken({ subject: athlete.subject })}` } });
    const store = createTenantStore(table, principal, { now: () => NOW });
    await seedDemo(store, athlete, NOW);
    return store;
  };
  stores = { a: await seeded(A), b: await seeded(B) };
});

describe('bodyweight totals', () => {
  const app = (subject: string) => issuer.mintAppToken({ subject });
  const reader = issuer.mintDelegatedToken({ subject: A.subject, permissions: [PERMISSIONS.read, PERMISSIONS.plan] });

  it('are resolved for the athlete, each from their own body weight', async () => {
    // 151.2 lb and 87.6 kg applied on the days of these sets, with 10 lb and 6 kg added.
    expect(bodyweightTotals(JSON.parse(await get(PULL_UPS, app(A.subject))))[0]).toBeCloseTo(161.2);
    expect(bodyweightTotals(JSON.parse(await get(PULL_UPS, app(B.subject))))[0]).toBeCloseTo(93.6);
    for (const path of PATHS) expect(await get(path, app(A.subject)), path).not.toContain(PRIVATE_BODY_WEIGHT);
  });

  it('are withheld as private, not unknown, from a caller without the sensitive permission', async () => {
    for (const path of PATHS) {
      const body = await get(path, reader);
      expect(bodyweightTotals(JSON.parse(body)).filter((total) => total !== null), path).toEqual([]);
    }
    expect(bodyweightTotals(JSON.parse(await get(PULL_UPS, reader))).length).toBeGreaterThan(0);
    expect(await get(PULL_UPS, reader)).toContain(PRIVATE_BODY_WEIGHT);
  });

  it('leave no trace: the answers are the same whatever the body weight is', async () => {
    const before = await Promise.all(PATHS.map((path) => get(path, reader)));
    const own = await get(PULL_UPS, app(A.subject));
    const payload = { id: 'weight-new', kind: 'body-weight', value: 199.5, unit: 'lb', observedOn: addDays('2026-01-12', -7) } as const;
    await logBodyMetric(stores.a, { operationId: 'heavier', expectedRevision: 0, payload }, { now: NOW, actor: 'athlete' });
    expect(await Promise.all(PATHS.map((path) => get(path, reader)))).toEqual(before);
    expect(await get(PULL_UPS, app(A.subject))).not.toBe(own);
  });

  it('come only from readings known at the time asked about', async () => {
    expect((await loadAnalyticsInput(stores.a, NOW, { sensitive: true })).bodyWeights).toHaveLength(3);
    expect((await loadAnalyticsInput(stores.a, new Date(NOW.getTime() - 1), { sensitive: true })).bodyWeights).toEqual([]);
    expect(await loadAnalyticsInput(stores.a, NOW)).not.toHaveProperty('bodyWeights');
  });
});
