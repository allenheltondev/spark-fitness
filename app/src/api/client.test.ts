import { fixtures } from '@spark/domain';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, newOperationId } from './client';

const { profile } = fixtures.ATHLETE_AURORA;
const payload = { schemaVersion: 1, timeZone: 'America/Denver', preferredUnit: 'kg' } as const;

function setup(status: number, body: unknown, token: string | null = 'token-1') {
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })),
  );
  return { fetch, api: createApiClient({ baseUrl: 'https://api.test/', getAccessToken: () => Promise.resolve(token), fetch }) };
}
const failureOf = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  return (error as ApiError).failure;
};

it('sends the bearer token and mutation envelope', async () => {
  const { api, fetch } = setup(200, { ...profile, revision: 2 });
  const operationId = newOperationId();
  expect((await api.putProfile({ operationId, expectedRevision: 1, payload })).revision).toBe(2);
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://api.test/profile');
  expect(init).toMatchObject({ method: 'PUT', headers: { authorization: 'Bearer token-1' } });
  expect(JSON.parse(init!.body as string)).toEqual({ operationId, expectedRevision: 1, payload });
});

describe('failures', () => {
  const issue = { path: 'payload.timeZone', severity: 'error', code: 'custom', message: 'm', remediation: 'r' };
  it.each([
    [401, { error: { code: 'unauthenticated' } }, { kind: 'unauthenticated' }],
    // API Gateway's own authorizer body.
    [401, { message: 'Unauthorized' }, { kind: 'unauthenticated' }],
    [403, { error: { code: 'forbidden' } }, { kind: 'forbidden' }],
    [404, { error: { code: 'not_found' } }, { kind: 'not-found' }],
    [409, { error: { code: 'revision_conflict', currentRevision: 4 } }, { kind: 'revision-conflict', currentRevision: 4 }],
    [409, { error: { code: 'operation_conflict' } }, { kind: 'operation-conflict' }],
    [422, { error: { code: 'validation_failed', issues: [issue] } }, { kind: 'invalid', issues: [issue] }],
    [502, '<html>', { kind: 'server', status: 502 }],
  ])('maps %i %j', async (status, body, failure) => {
    expect(await failureOf(setup(status, body).api.getProfile())).toEqual(failure);
  });

  it('separates no answer from an answer', async () => {
    const { api, fetch } = setup(200, {});
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await failureOf(api.getProfile())).toEqual({ kind: 'network' });
  });

  it('does not call the API without a token', async () => {
    const { api, fetch } = setup(200, {}, null);
    expect(await failureOf(api.getMe())).toEqual({ kind: 'unauthenticated' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('plan and session endpoints', () => {
  const envelope = { operationId: 'op-1', expectedRevision: 1 };
  const { session, results } = fixtures.ATHLETE_AURORA.record;
  const ref = { phaseId: 'phase-1', occurrenceId: 'day-4' };

  it('builds paths and queries, and leaves out options that are not set', async () => {
    const list = setup(200, { items: [], nextCursor: 'next' });
    expect(await list.api.listSessions({ limit: 5, cursor: 'a+b/c' })).toEqual({ items: [], nextCursor: 'next' });
    expect(list.fetch.mock.calls[0]![0]).toBe('https://api.test/sessions?limit=5&cursor=a%2Bb%2Fc');
    await list.api.getExerciseHistory('bench.flat.barbell');
    expect(list.fetch.mock.calls[1]![0]).toBe('https://api.test/exercises/bench.flat.barbell/history');
    await list.api.getWorkoutComparables(ref, { targetId: 'bench-1' });
    expect(list.fetch.mock.calls[2]![0]).toBe('https://api.test/phases/phase-1/workouts/day-4/comparables?targetId=bench-1');
  });

  it('sends mutations and parses what comes back', async () => {
    const set = setup(200, results[0]);
    expect(await set.api.logSet('session-1', 'bench-1', { ...envelope, payload: {} })).toEqual(results[0]);
    expect(set.fetch.mock.calls[0]).toMatchObject(['https://api.test/sessions/session-1/sets/bench-1', { method: 'PUT' }]);
    const end = setup(200, session);
    expect(await end.api.completeSession('session-1', { ...envelope, payload: {} })).toEqual(session);
    expect(end.fetch.mock.calls[0]).toMatchObject(['https://api.test/sessions/session-1/complete', { method: 'POST' }]);
    const phase = setup(200, fixtures.ATHLETE_AURORA.phase);
    expect(await phase.api.getPhase('phase-1')).toEqual(fixtures.ATHLETE_AURORA.phase);
    await expect(setup(200, { kind: 'surprise' }).api.getToday()).rejects.toThrow();
  });
});
