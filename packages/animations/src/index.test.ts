import { expect, it } from 'vitest';
import { REDUCED_MOTION_QUERY } from './index';

it('targets the reduced motion preference', () => {
  expect(REDUCED_MOTION_QUERY).toContain('prefers-reduced-motion: reduce');
});
