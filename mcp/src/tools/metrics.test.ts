import { expect, it } from 'vitest';
import { boundExclusions, MAX_EXCLUSIONS } from './metrics';

it('keeps the newest exclusions of a metric, counts the rest and changes nothing else', () => {
  const metric = (length: number) => ({ value: 5.25, methodVersion: 'epley-v1', exclusions: Array.from({ length }, (_, i) => ({ i })), sampleSize: 3 });
  const short = { items: [metric(MAX_EXCLUSIONS)], other: { exclusions: metric(50).exclusions } };
  expect(boundExclusions(short)).toEqual(short);
  expect(boundExclusions(metric(50))).toEqual({
    ...metric(50),
    exclusions: metric(50).exclusions.slice(-MAX_EXCLUSIONS),
    exclusionsOmitted: 50 - MAX_EXCLUSIONS,
  });
});
