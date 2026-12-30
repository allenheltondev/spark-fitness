import { SCHEMA_VERSION } from '@spark/domain';
import { expect, it } from 'vitest';
import { supportedSchemaVersions } from './index';

it('supports the current domain schema version', () => {
  expect(supportedSchemaVersions).toContain(SCHEMA_VERSION);
});
