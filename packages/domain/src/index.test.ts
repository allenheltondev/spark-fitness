import { expect, it } from 'vitest';
import { SCHEMA_VERSION } from './index';

it('starts at schema version 1', () => {
  expect(SCHEMA_VERSION).toBe(1);
});
