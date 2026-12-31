import { annotateSession, getSession, seedDemo } from '@spark/api';
import type { TrendReport } from '@spark/analytics';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AURORA, BOREALIS, createWorld, MONDAY, mutation, plan, read, type World } from '../testing';

let world: World;
beforeEach(async () => {
  world = await createWorld(MONDAY);
  // Both athletes under the same record IDs, with opposite answers about mood.
  for (const [athlete, change] of [[AURORA, 'better'], [BOREALIS, 'worse']] as const) {
    const key = (await world.table.get({ pk: `USER#${athlete.subject}`, sk: 'PROFILE' }))!;
    await world.table.write([{ type: 'delete', key, condition: { state: 'revision', revision: 1 } }]);
    const { store } = await world.app(athlete.subject);
    await seedDemo(store, athlete, world.state.now);
    for (const id of ['bench-1', 'bench-2', 'squat-1', 'squat-2', 'session-1']) {
      const { session } = await getSession(store, id, { sensitive: true });
      await annotateSession(store, id, mutation(session.revision, { mood: { change } }));
    }
  }
});
afterEach(() => world.close());

const rest = async (subject: string, query: Record<string, string>) => {
  const token = world.issuer.mintAppToken({ subject });
  const response = await fetch(`${world.url}/progress/trends?${new URLSearchParams(query).toString()}`, { headers: { authorization: `Bearer ${token}` } });
  expect(response.status).toBe(200);
  return response.text();
};

it('answers byte for byte what the HTTP API answers, for each athlete', async () => {
  for (const { subject } of [AURORA, BOREALIS]) {
    const { call } = await world.connect(subject);
    for (const query of [{}, { exercise: 'bench.flat.barbell' }, { exercise: 'pull-up.strict.bodyweight' }, { phaseId: 'phase-1' }, { from: '2025-11-20', to: '2026-01-05' }]) {
      expect(JSON.stringify((await call('get_trends', query)).data), JSON.stringify(query)).toBe(await rest(subject, query));
    }
  }
});

it('keeps athletes apart, says what it found and gives no odds', async () => {
  const [a, b] = await Promise.all(
    [AURORA, BOREALIS].map(async ({ subject }) => (await world.connect(subject)).call('get_trends', { exercise: 'bench.flat.barbell' })),
  );
  expect((a!.data as unknown as TrendReport).mood.value!.counts).toEqual({ better: 5, same: 0, worse: 0 });
  expect((b!.data as unknown as TrendReport).mood.value!.counts).toEqual({ better: 0, same: 0, worse: 5 });
  expect(a!.text).toMatch(/Bench press: Estimated max up about [\d.]+ lb a week over \d+ sessions\./);
  expect(b!.text).toMatch(/Bench press: Estimated max up about [\d.]+ kg a week/);
  expect(a!.text).toContain('Forecast: insufficient evidence.');
  expect(a!.text).not.toMatch(/"(probability|confidence|chance)/i);
});

it('withholds mood and body weight from a key without the sensitive permission', async () => {
  const { call } = await world.connect(AURORA.subject, [read, plan]);
  const { data, text } = await call('get_trends', { exercise: 'pull-up.strict.bodyweight' });
  const report = data as unknown as TrendReport;
  expect(report.mood).toMatchObject({ value: null, missing: { code: 'private' }, sampleSize: 0, sourceIds: [] });
  expect(report.exercise!.density.series.value).toBeNull();
  expect(text).toContain('it is private to the athlete');
  expect(text).not.toMatch(/"better":|151\.2/);
});

it('names a bad argument', async () => {
  const { call } = await world.connect(AURORA.subject);
  expect((await call('get_trends', { phaseId: 'phase-1', from: '2026-01-01' })).error).toMatchObject({ code: 'validation_failed', issues: [{ path: 'phaseId' }] });
  expect((await call('get_trends', { phaseId: 'nope' })).error).toMatchObject({ code: 'not_found' });
});
