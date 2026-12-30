import { fixtures } from '@spark/domain';
import { afterEach, expect, it } from 'vitest';
import { startDevServer, type DevServer } from './server';

let server: DevServer | undefined;
afterEach(() => server?.close());

it('refuses to run in production', async () => {
  await expect(startDevServer({ env: { NODE_ENV: 'production' } })).rejects.toThrow(/never runs in production/);
});

it('mints tokens the real router accepts, for two seeded athletes', async () => {
  const logger = { info: () => {}, warn: () => {}, error: () => {} };
  server = await startDevServer({ seed: true, logger });
  const { url } = server;
  const post = (path: string, body: object) => fetch(url + path, { method: 'POST', body: JSON.stringify(body) });
  const profileOf = async (athlete: string) => {
    const { token } = (await (await post('/__dev/token', { athlete })).json()) as { token: string };
    return (await fetch(`${url}/profile`, { headers: { authorization: `Bearer ${token}` } })).json();
  };
  expect(await profileOf('aurora')).toMatchObject(fixtures.ATHLETE_AURORA.profile);
  expect(await profileOf('borealis')).toMatchObject(fixtures.ATHLETE_BOREALIS.profile);
  expect((await fetch(`${url}/profile`)).status).toBe(401);
  expect((await post('/__dev/token', { athlete: '../x' })).status).toBe(422);
  await post('/__dev/reset', { seed: false });
  expect(await profileOf('aurora')).toMatchObject({ error: { code: 'not_found' } });
});

it('seeds a plan around a clock that tests can move', async () => {
  const logger = { info: () => {}, warn: () => {}, error: () => {} };
  server = await startDevServer({ seed: true, now: new Date('2026-03-07T18:00:00.000Z'), logger });
  const { url } = server;
  const post = async (path: string, body: object) =>
    (await fetch(url + path, { method: 'POST', body: JSON.stringify(body) })).json() as Promise<Record<string, unknown>>;
  const read = async (athlete: string, path: string) => {
    const { token } = await post('/__dev/token', { athlete });
    return (await fetch(url + path, { headers: { authorization: `Bearer ${token as string}` } })).json() as Promise<Record<string, unknown>>;
  };
  expect(await read('aurora', '/today')).toMatchObject({ kind: 'workout', date: '2026-03-07', workout: { occurrenceId: 'day-4' } });
  expect(await read('borealis', '/today')).toMatchObject({ kind: 'rest', next: { occurrenceId: 'day-5', date: '2026-03-08' } });
  expect(await read('aurora', '/sessions?limit=100')).toMatchObject({ items: { length: 26 } });
  expect(await read('aurora', '/phases/phase-1/workouts/day-4/comparables?targetId=bench-1')).toMatchObject({
    sets: [{ comparable: { status: 'available' } }],
  });

  expect(await post('/__dev/clock', { now: '2026-03-09T04:59:00.000Z' })).toEqual({ now: '2026-03-09T04:59:00.000Z', fixed: true });
  expect(await read('aurora', '/today')).toMatchObject({ date: '2026-03-08' });
  expect(await post('/__dev/clock', { advanceSeconds: 60 })).toMatchObject({ now: '2026-03-09T05:00:00.000Z' });
  expect(await read('aurora', '/today')).toMatchObject({ date: '2026-03-09' });
  await post('/__dev/reset', {});
  expect(await read('aurora', '/today')).toMatchObject({ kind: 'workout', date: '2026-03-09' });
  expect(await post('/__dev/clock', { now: 'later' })).toHaveProperty('error');
  expect(await post('/__dev/clock', { now: null })).toMatchObject({ fixed: false });
});
