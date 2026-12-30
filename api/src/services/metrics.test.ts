import { fixtures, type AthleteProfile } from '@spark/domain';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalIssuer } from '../auth/localIssuer';
import { PERMISSIONS, type Permission } from '../auth/principal';
import { createRouter, type HttpHandler } from '../http/router';
import { routes } from '../http/routes';
import { createLogger } from '../log';
import { createMemoryTable } from '../store/memoryTable';
import {
  correctBodyMetric,
  getLatestBodyWeight,
  listBodyMetrics,
  loadBodyWeightReadings,
  loadMetricObservations,
  logBodyMetric,
  voidBodyMetric,
} from './metrics';
import { getProfile, updateProfile } from './profile';
import { at, createWorld, op } from './testing';

const NOW = '2026-01-20T12:00:00.000Z';
const athlete = at(NOW);
const weight = (id: string, observedOn: string, value: number, unit: 'lb' | 'kg' = 'lb') => ({
  id,
  kind: 'body-weight' as const,
  value,
  unit,
  observedOn,
});

let world: Awaited<ReturnType<typeof createWorld>>;
beforeEach(async () => {
  world = await createWorld();
});

const list = async (store = world.a, kind: 'body-weight' | 'waist' = 'body-weight') =>
  (await listBodyMetrics(store, { kind, descending: true })).items;

describe('measurements', () => {
  it('keeps two athletes apart under the same IDs', async () => {
    const { a, b } = world;
    await logBodyMetric(a, op(0, weight('weight-1', '2026-01-10', 150)), athlete);
    await logBodyMetric(b, op(0, weight('weight-1', '2026-01-10', 90, 'kg')), athlete);
    await correctBodyMetric(a, 'weight-1', op(1, { value: 151 }), athlete);
    expect(await list(a)).toMatchObject([{ value: 151, revision: 2 }]);
    expect(await list(b)).toMatchObject([{ value: 90, revision: 1 }]);
    await voidBodyMetric(b, 'weight-1', op(1, {}), athlete);
    expect(await list(a)).toHaveLength(1);
    expect(await list(b)).toEqual([]);
    for (const [store, other] of [[a, 90], [b, 151]] as const) {
      const { records } = await store.exportAll();
      const metrics = records.filter(({ type }) => type === 'metric');
      expect(metrics).toHaveLength(1);
      expect(JSON.stringify(metrics)).not.toContain(`"value":${other}`);
    }
  });

  it('keeps every revision, moves a corrected date and answers as of an instant', async () => {
    const { a } = world;
    await logBodyMetric(a, op(0, weight('weight-1', '2026-01-10', 150)), at('2026-01-10T12:00:00.000Z'));
    await logBodyMetric(a, op(0, weight('weight-2', '2026-01-12', 149)), at('2026-01-12T12:00:00.000Z'));
    await correctBodyMetric(a, 'weight-1', op(1, { observedOn: '2026-01-15', value: 148 }), athlete);
    expect((await list()).map(({ id }) => id)).toEqual(['weight-1', 'weight-2']);
    expect((await loadMetricObservations(a)).filter(({ id }) => id === 'weight-1').map(({ value }) => value)).toEqual([150, 148]);
    expect(await getLatestBodyWeight(a, { on: '2026-01-14' })).toMatchObject({ id: 'weight-2' });
    expect(await getLatestBodyWeight(a, { on: '2026-01-14', asOf: '2026-01-11T00:00:00.000Z' })).toMatchObject({ value: 150 });
    expect(await getLatestBodyWeight(a, { on: '2026-01-09' })).toBeNull();
    expect((await loadBodyWeightReadings(a)).map(({ weight: w, measuredAt }) => [w.value, measuredAt])).toEqual([
      [149, '2026-01-12T06:00:00.000Z'],
      [148, '2026-01-15T06:00:00.000Z'],
    ]);
    await voidBodyMetric(a, 'weight-1', op(2, {}), athlete);
    expect(await getLatestBodyWeight(a, { on: '2026-01-20' })).toMatchObject({ id: 'weight-2' });
    // A correction brings a removed entry back.
    expect(await correctBodyMetric(a, 'weight-1', op(3, { value: 147 }), athlete)).not.toHaveProperty('voided');
  });

  it('pages by observation date, with cursors bound to the athlete and the kind', async () => {
    const { a, b } = world;
    for (const [i, day] of ['03', '01', '02'].entries()) {
      await logBodyMetric(a, op(0, weight(`weight-${i + 1}`, `2026-01-${day}`, 150)), athlete);
    }
    const first = await listBodyMetrics(a, { kind: 'body-weight', limit: 2, descending: true });
    expect(first.items.map(({ observedOn }) => observedOn)).toEqual(['2026-01-03', '2026-01-02']);
    const next = await listBodyMetrics(a, { kind: 'body-weight', limit: 2, descending: true, cursor: first.nextCursor! });
    expect(next.items.map(({ observedOn }) => observedOn)).toEqual(['2026-01-01']);
    expect(next.nextCursor).toBeUndefined();
    for (const [store, kind] of [[b, 'body-weight'], [a, 'waist']] as const) {
      await expect(listBodyMetrics(store, { kind, descending: true, cursor: first.nextCursor! })).rejects.toMatchObject({
        code: 'validation_failed',
      });
    }
  });

  it('applies an operation once and refuses stale revisions, reused IDs and future dates', async () => {
    const { a } = world;
    const input = op(0, weight('weight-1', '2026-01-10', 150));
    const logged = await logBodyMetric(a, input, athlete);
    expect(await logBodyMetric(a, input, athlete)).toEqual(logged);
    expect(await list()).toHaveLength(1);
    await expect(logBodyMetric(a, { ...input, payload: weight('weight-9', '2026-01-10', 1) }, athlete)).rejects.toMatchObject({
      code: 'operation_conflict',
    });
    await correctBodyMetric(a, 'weight-1', op(1, { value: 149 }), athlete);
    await expect(correctBodyMetric(a, 'weight-1', op(1, { value: 140 }), athlete)).rejects.toMatchObject({
      code: 'revision_conflict',
      currentRevision: 2,
    });
    await expect(logBodyMetric(a, op(0, weight('weight-1', '2026-01-11', 1)), athlete)).rejects.toMatchObject({
      code: 'revision_conflict',
    });
    await expect(logBodyMetric(a, op(0, weight('weight-2', '2026-01-21', 150)), athlete)).rejects.toMatchObject({
      issues: [{ path: 'payload.observedOn', code: 'future_date' }],
    });
    await expect(correctBodyMetric(a, 'weight-1', op(2, { unit: 'cm' }), athlete)).rejects.toMatchObject({
      issues: [{ path: 'payload.unit', code: 'unit_mismatch' }],
    });
    await expect(correctBodyMetric(a, 'nothing', op(1, { value: 1 }), athlete)).rejects.toMatchObject({ code: 'not_found' });
    expect(await list()).toMatchObject([{ value: 149 }]);
  });

  it('recovers from a lost write on retry', async () => {
    const { a, failNextWrite } = world;
    const input = op(0, weight('weight-1', '2026-01-10', 150));
    failNextWrite();
    await expect(logBodyMetric(a, input, athlete)).rejects.toThrow('connection lost');
    await logBodyMetric(a, input, athlete);
    expect(await list()).toHaveLength(1);
  });

  it('gives two entries of one date distinct keys', async () => {
    await logBodyMetric(world.a, op(0, weight('weight-1', '2026-01-10', 150)), athlete);
    await logBodyMetric(world.a, op(0, weight('weight-2', '2026-01-10', 151)), athlete);
    expect((await list()).map(({ id }) => id)).toEqual(['weight-2', 'weight-1']);
  });

  it('refuses writes from anyone but the athlete', async () => {
    await expect(logBodyMetric(world.a, op(0, weight('weight-1', '2026-01-10', 150)), at(NOW, 'coach'))).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
});

describe('private profile text', () => {
  const base = (profile: AthleteProfile) => {
    const { revision: _, updatedAt: __, ...input } = profile;
    return input;
  };
  const profile = base(fixtures.ATHLETE_AURORA.profile);

  it('is left out, and survives an edit by a caller who cannot see it', async () => {
    const { a } = world;
    const now = new Date(NOW);
    await updateProfile(a, op(1, { ...profile, goals: 'Fictional goal' }), now, { sensitive: true });
    expect(await getProfile(a)).not.toHaveProperty('goals');
    expect(await getProfile(a, { sensitive: true })).toMatchObject({ goals: 'Fictional goal' });
    const edited = await updateProfile(a, op(2, { ...profile, timeZone: 'Asia/Tokyo' }), now);
    expect(edited).not.toHaveProperty('goals');
    expect(await getProfile(a, { sensitive: true })).toMatchObject({ goals: 'Fictional goal', timeZone: 'Asia/Tokyo' });
    await expect(updateProfile(a, op(3, { ...profile, restrictions: 'x' }), now)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(updateProfile(a, op(2, profile), now)).rejects.toMatchObject({ code: 'revision_conflict', currentRevision: 3 });
    // With the permission, omitting a field clears it.
    await updateProfile(a, op(3, profile), now, { sensitive: true });
    expect(await getProfile(a, { sensitive: true })).not.toHaveProperty('goals');
  });
});

describe('HTTP permissions', () => {
  const issuer = createLocalIssuer();
  const subject = fixtures.ATHLETE_AURORA.subject;
  const app = issuer.mintAppToken({ subject });
  const delegated = (...permissions: Permission[]) => issuer.mintDelegatedToken({ subject, permissions });
  const { read, plan, sensitive } = PERMISSIONS;
  let router: HttpHandler;

  async function call(method: string, path: string, token: string, body?: unknown, query?: Record<string, string>) {
    const response = await router({
      version: '2.0',
      rawPath: path,
      headers: { authorization: `Bearer ${token}` },
      ...(query && { queryStringParameters: query }),
      requestContext: { requestId: 'request-1', http: { method, path } },
      body: body === undefined ? undefined : JSON.stringify(body),
      isBase64Encoded: false,
    } as unknown as APIGatewayProxyEventV2);
    return { status: response.statusCode, body: JSON.parse(response.body ?? '{}') as Record<string, unknown> };
  }

  const profile = { schemaVersion: 1, timeZone: 'America/Chicago', preferredUnit: 'lb' };
  const logged = { operationId: 'op-m', expectedRevision: 0, payload: weight('weight-1', '2026-01-10', 150) };

  beforeEach(async () => {
    router = createRouter({
      routes,
      authenticate: issuer.authenticator(),
      table: createMemoryTable(),
      logger: createLogger(() => {}),
      isAllowedOrigin: () => false,
      now: () => new Date(NOW),
    });
    await call('PUT', '/profile', app, { operationId: 'op-p', expectedRevision: 0, payload: { ...profile, goals: 'Fictional' } });
    expect((await call('POST', '/metrics', app, logged)).status).toBe(200);
  });

  it('hides private fields and measurements without spark/sensitive', async () => {
    const token = delegated(read, plan);
    expect((await call('GET', '/profile', token)).body).not.toHaveProperty('goals');
    expect((await call('GET', '/me', token)).body.profile).not.toHaveProperty('goals');
    for (const path of ['/metrics', '/metrics/latest-body-weight', '/export', '/records/metric']) {
      const response = await call('GET', path, token, undefined, { kind: 'body-weight', on: '2026-01-20' });
      expect(response.status, path).toBe(403);
    }
    const write = { operationId: 'op-c', expectedRevision: 1, payload: { ...profile, goals: 'Coach text' } };
    expect((await call('PUT', '/profile', token, write)).status).toBe(403);
    const edit = { operationId: 'op-e', expectedRevision: 1, payload: profile };
    expect((await call('PUT', '/profile', token, edit)).body).not.toHaveProperty('goals');
    expect((await call('GET', '/profile', app)).body).toMatchObject({ goals: 'Fictional', revision: 2 });
  });

  it('lets a coach with spark/sensitive read, and only the athlete write measurements', async () => {
    const token = delegated(read, plan, sensitive);
    expect((await call('GET', '/profile', token)).body).toMatchObject({ goals: 'Fictional' });
    const listed = await call('GET', '/metrics', token, undefined, { kind: 'body-weight' });
    expect(listed.body.items).toHaveLength(1);
    const latest = await call('GET', '/metrics/latest-body-weight', token, undefined, { on: '2026-01-20' });
    expect(latest.body.metric).toMatchObject({ value: 150, unit: 'lb' });
    const writes = [
      ['POST', '/metrics', { ...logged, operationId: 'op-x' }],
      ['PATCH', '/metrics/weight-1', { operationId: 'op-y', expectedRevision: 1, payload: { value: 1 } }],
      ['POST', '/metrics/weight-1/void', { operationId: 'op-z', expectedRevision: 1, payload: {} }],
    ] as const;
    for (const [method, path, body] of writes) expect((await call(method, path, token, body)).status, path).toBe(403);
  });

  it('validates queries and bodies with field paths', async () => {
    expect((await call('GET', '/metrics', app, undefined, { kind: 'neck' })).status).toBe(422);
    const bad = { operationId: 'op-b', expectedRevision: 0, payload: { ...weight('w', '2026-01-10', 1), photo: 'x' } };
    expect((await call('POST', '/metrics', app, bad)).body).toMatchObject({ error: { issues: [{ path: 'payload.photo' }] } });
    const stale = { operationId: 'op-s', expectedRevision: 5, payload: { value: 2 } };
    expect((await call('PATCH', '/metrics/weight-1', app, stale)).status).toBe(409);
  });
});
