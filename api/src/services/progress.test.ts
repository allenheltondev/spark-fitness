import { exerciseAnalytics, progressSummary } from '@spark/analytics';
import { fixtures } from '@spark/domain';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalIssuer } from '../auth/localIssuer';
import { PERMISSIONS } from '../auth/principal';
import { createRouter, type HttpHandler } from '../http/router';
import { routes } from '../http/routes';
import { createLogger } from '../log';
import { createMemoryTable } from '../store/memoryTable';
import { createTenantStore, type TenantStore } from '../store/tenantStore';
import { seedDemo } from '../dev/seed';
import { loadProgressQuery } from './coaching';
import {
  getExerciseProgress,
  getProgressOverview,
  type ExerciseProgressDetail,
  type ProgressOverview,
} from './progress';
import { loadAnalyticsInput } from './sessionReads';
import { correctSetResult, logSetResult, startSession } from './sessions';
import { MAX_EXCLUSIONS } from './targets';
import { at, op } from './testing';
import { getProfile, updateProfile, type ProfileInput } from './profile';

const { ATHLETE_AURORA: A, ATHLETE_BOREALIS: B } = fixtures;
const NOW = new Date('2030-03-13T15:00:00.000Z');
const BENCH = 'bench.flat.barbell';

const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();
let router: HttpHandler;
let stores: Record<'a' | 'b', TenantStore>;
const tokens = { a: issuer.mintAppToken({ subject: A.subject }), b: issuer.mintAppToken({ subject: B.subject }) };
const coach = issuer.mintDelegatedToken({ subject: A.subject, permissions: [PERMISSIONS.read] });

/** The fields these tests read, from any of the progress responses. */
type Body = ProgressOverview &
  ExerciseProgressDetail & {
    items: { phaseId: string; occurrenceId: string }[];
    nextCursor: string | null;
    history?: { asOf: string };
  };

async function get(path: string, token: string, query: Record<string, string> = {}) {
  const event = {
    rawPath: path,
    queryStringParameters: query,
    headers: { authorization: `Bearer ${token}` },
    requestContext: { requestId: 'request-1', http: { method: 'GET', path } },
  } as unknown as APIGatewayProxyEventV2;
  const response = await router(event);
  return { status: response.statusCode!, body: JSON.parse(response.body!) as Body };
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

describe('progress reads', () => {
  it('returns the same envelopes as the analytics the coaching tools call', async () => {
    const input = await loadAnalyticsInput(stores.a, NOW, { sensitive: true });
    const detail = await getExerciseProgress(stores.a, { exercise: BENCH, pinReps: 5 }, NOW, { sensitive: true });
    const direct = exerciseAnalytics(input, { exercise: BENCH, pinReps: 5 });
    expect(detail.estimates).toEqual(direct.estimates);
    expect(detail.pinnedReps).toEqual(direct.pinnedReps);
    expect(detail.records).toEqual(direct.records);
    expect(detail.window).toBeNull();

    const overview = await getProgressOverview(stores.a, {}, NOW, { sensitive: true });
    const summary = progressSummary(input, await loadProgressQuery(stores.a));
    expect(overview.exercises).toEqual(summary.exercises);
    expect(overview.phase).toMatchObject({ name: 'Spark starter', current: true, week: 2 });
  });

  it('keeps projected and achieved totals apart, with component dates, and withholds incomplete ones', async () => {
    const { body } = await get('/progress', tokens.a);
    expect(body.projected!.total).toMatchObject({ status: 'insufficient', missing: { code: 'incomplete_total' } });
    expect(body.achieved!.total).toMatchObject({ status: 'insufficient', methodVersion: 'achieved-total-v1' });
    expect(body.projected!.components.map((c) => c.lift)).toEqual(['bench', 'squat', 'deadlift']);
    expect(body.projected!.components.find((c) => c.lift === 'bench')!.localDate).toMatch(/^2030-/);
    expect(body.records.every((r) => r.previous !== null)).toBe(true);
    expect(body.trends.find((t) => t.exercise === BENCH)!.points.length).toBeGreaterThan(1);
    expect(body.adherence.display!.text).toContain('completed');
  });

  it('pins a load, filters by phase and names unknown ones', async () => {
    const all = await get(`/progress/exercises/${BENCH}`, tokens.a);
    const { load } = all.body.pins.loads.at(-1)!;
    const phase = all.body.phases[0]!;
    const { body } = await get(`/progress/exercises/${BENCH}`, tokens.a, {
      phaseId: phase.id,
      pinLoadValue: String(load.value),
      pinLoadUnit: load.unit,
      pinLoadBasis: load.basis,
    });
    expect(body.window).toEqual({ from: phase.startDate, to: phase.endDate });
    expect(body.pinnedLoad!.method).toBe('pinned-load');
    expect(body.estimates.value!.points.length).toBeLessThan(all.body.estimates.value!.points.length);
    expect((await get(`/progress/exercises/${BENCH}`, tokens.a, { phaseId: 'nope' })).status).toBe(404);
    expect((await get(`/progress/exercises/${BENCH}`, tokens.a, { pinReps: '0' })).status).toBe(422);
    expect((await get(`/progress/exercises/${BENCH}`, tokens.a, { pinLoadValue: '95' })).status).toBe(422);
    expect((await get(`/progress/exercises/not-real`, tokens.a)).status).toBe(422);
  });

  it('follows a correction from 6 to 4 reps', async () => {
    const day = (await get('/progress', tokens.a)).body.phase!;
    const workout = await get('/workouts', tokens.a, { date: '2030-03-13' });
    const { phaseId, occurrenceId } = workout.body.items[0]!;
    expect(phaseId).toBe(day.id);
    const ctx = at(NOW.toISOString());
    const { session } = await startSession(stores.a, op(0, { sessionId: 'today', phaseId, occurrenceId }), ctx);
    const actual = { reps: 6, effort: 'hard' as const, load: { value: 150, unit: 'lb' as const, basis: 'total' as const } };
    await logSetResult(stores.a, session.id, 'bench-1', op(0, { actual }), ctx);
    const latest = async () => (await get(`/progress/exercises/${BENCH}`, tokens.a)).body.latestEstimate.display!.text;
    expect(await latest()).toBe('180 lb');
    await correctSetResult(stores.a, session.id, 'bench-1', op(1, { actual: { reps: 4 } }), ctx);
    expect(await latest()).toBe('170 lb');
  });

  it('keeps two athletes with the same record IDs apart, including cursors', async () => {
    const [a, b] = await Promise.all([get('/progress', tokens.a), get('/progress', tokens.b)]);
    expect(a.body.phase!.name).toBe('Spark starter');
    expect(b.body.phase!.name).toBe('Engine and iron');
    const units = (body: Body) => [...new Set(body.records.map((r) => r.metric.unit))];
    expect(units(a.body)).not.toContain('kg');
    expect(units(b.body)).not.toContain('lb');

    for (const path of ['/progress/records', `/progress/exercises/${BENCH}/history`]) {
      const first = await get(path, tokens.a, { limit: '2' });
      expect(first.status).toBe(200);
      const cursor = first.body.nextCursor!;
      const second = await get(path, tokens.a, { limit: '2', cursor });
      expect(second.body.asOf ?? second.body.history?.asOf).toBeDefined();
      expect(JSON.stringify(second.body)).not.toEqual(JSON.stringify(first.body));
      expect((await get(path, tokens.b, { limit: '2', cursor })).status).toBe(422);
      expect((await get(path, tokens.a, { limit: '2', cursor: 'junk' })).status).toBe(422);
    }
    const kg = await get(`/progress/exercises/${BENCH}`, tokens.b);
    expect(kg.body.estimates.unit).toBe('kg');
  });

  it('bounds page sizes and exclusions, and needs only spark/read', async () => {
    expect((await get('/progress/records', tokens.a, { limit: '101' })).status).toBe(422);
    expect((await get(`/progress/exercises/${BENCH}/history`, tokens.a, { limit: '51' })).status).toBe(422);
    const read = await get(`/progress/exercises/${BENCH}`, coach, { pinReps: '3' });
    expect(read.status).toBe(200);
    expect(read.body.pinnedReps!.exclusions.length).toBeLessThanOrEqual(MAX_EXCLUSIONS);
  });
});

describe('strength score', () => {
  const answer = async (store: TenantStore, changes: Partial<ProfileInput>) => {
    const { revision, updatedAt: _, ...profile } = (await getProfile(store, { sensitive: true }))!;
    return updateProfile(store, op(revision, { ...profile, ...changes }), NOW, { sensitive: true });
  };

  it('belongs to one athlete, and a coach without the sensitive permission cannot tell what is filled in', async () => {
    const before = (await get('/progress', coach)).body.strengthScore;
    expect((await get('/progress', tokens.a)).body.strengthScore.score).toMatchObject({ missing: { code: 'sex_not_given' } });
    await answer(stores.a, { strengthSex: 'female' });

    const { score, inputs } = (await get('/progress', tokens.a)).body.strengthScore;
    expect(score).toMatchObject({ status: 'available', methodVersion: 'dots-v1' });
    expect(inputs).toMatchObject({ bodyWeight: 151.2, unit: 'lb', weighedOn: '2030-03-06' });
    expect((await get('/progress', coach)).body.strengthScore).toEqual(before);
    expect(before).toMatchObject({ inputs: null, score: { missing: { code: 'private' }, sampleSize: 0, sourceIds: [], exclusions: [] } });
    expect((await get('/progress', tokens.b)).body.strengthScore.score).toMatchObject({ missing: { code: 'sex_not_given' } });
  });

  it('refuses a birth year in the future', async () => {
    await expect(answer(stores.a, { birthYear: 2031 })).rejects.toMatchObject({ issues: [{ path: 'payload.birthYear' }] });
    expect(await answer(stores.a, { birthYear: 1987 })).toMatchObject({ birthYear: 1987 });
  });
});
