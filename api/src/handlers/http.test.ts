import { expect, it } from 'vitest';
import { createHandlerFromEnv } from './http';

const env = {
  TABLE_NAME: 'synthetic-table',
  USER_POOL_ID: 'us-east-1_SyntheticPool',
  APP_CLIENT_IDS: 'synthetic-app-client',
  ALLOWED_ORIGINS: 'https://spark.example',
  AWS_REGION: 'us-east-1',
};

it('refuses to start without every setting', () => {
  for (const name of ['TABLE_NAME', 'USER_POOL_ID', 'APP_CLIENT_IDS', 'ALLOWED_ORIGINS']) {
    expect(() => createHandlerFromEnv({ ...env, [name]: ' ' })).toThrow(name);
  }
});

it('serves health without credentials or AWS', async () => {
  const event = { rawPath: '/health', headers: {}, requestContext: { requestId: 'r', http: { method: 'GET' } } };
  const response = await createHandlerFromEnv(env)(event as never);
  expect(response.statusCode).toBe(200);
});
