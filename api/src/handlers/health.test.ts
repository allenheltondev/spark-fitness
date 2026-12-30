import { expect, it } from 'vitest';
import { handler } from './health';

it('reports ok', async () => {
  const response = await handler();
  expect(response.statusCode).toBe(200);
  expect(JSON.parse(response.body ?? '')).toEqual({ status: 'ok', schemaVersion: 1 });
});
