import { expect, it } from 'vitest';
import { handler } from './mcp';

it('answers 501 until the adapter exists', async () => {
  expect((await handler()).statusCode).toBe(501);
});
