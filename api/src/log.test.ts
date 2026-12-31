import { expect, it } from 'vitest';
import { createLocalIssuer } from './auth/localIssuer';
import { createLogger } from './log';

it('redacts credentials, identity and athlete data wherever they appear', () => {
  const token = createLocalIssuer().mintAppToken({ subject: 'synthetic-sub-aurora' });
  const key = `sparkmcp_0123456789abcdef.${'s'.repeat(43)}`;
  const lines: string[] = [];
  createLogger((line) => lines.push(line)).error(`failed for Bearer ${token}`, {
    requestId: 'r-1',
    headers: { authorization: `Bearer ${token}`, cookie: 'session=abc' },
    note: `token was ${token}`,
    hint: `key was ${key}`,
    email: 'athlete@example.com',
    nested: { list: [{ readiness: { level: 2 } }], notes: 'private words' },
    error: new Error(`rejected ${token} for USER#synthetic-sub-aurora#EX#bench`),
  });
  const line = lines.join('\n');
  for (const secret of [token, 'sssss', token.split('.')[1]!, 'abc', 'athlete@', 'private words', 'synthetic-sub', '"level":2']) {
    expect(line).not.toContain(secret);
  }
  expect(JSON.parse(line)).toMatchObject({ level: 'error', requestId: 'r-1' });
});
