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
  expect(await profileOf('aurora')).toEqual(fixtures.ATHLETE_AURORA.profile);
  expect(await profileOf('borealis')).toEqual(fixtures.ATHLETE_BOREALIS.profile);
  expect((await fetch(`${url}/profile`)).status).toBe(401);
  expect((await post('/__dev/token', { athlete: '../x' })).status).toBe(422);
  await post('/__dev/reset', { seed: false });
  expect(await profileOf('aurora')).toMatchObject({ error: { code: 'not_found' } });
});
