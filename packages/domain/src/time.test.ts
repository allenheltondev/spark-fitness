import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, localDateInZone } from './index';

describe('localDateInZone', () => {
  it('changes at local midnight, not UTC midnight', () => {
    expect(localDateInZone('2026-01-13T05:59:59.999Z', 'America/Chicago')).toBe('2026-01-12');
    expect(localDateInZone('2026-01-13T06:00:00.000Z', 'America/Chicago')).toBe('2026-01-13');
    expect(localDateInZone('2026-01-12T10:00:00.000Z', 'Pacific/Kiritimati')).toBe('2026-01-13');
  });

  it('follows the offset on both sides of a DST change', () => {
    // US clocks move forward on 2026-03-08: midnight is 06:00Z that day and 05:00Z the next.
    expect(localDateInZone('2026-03-08T05:59:00.000Z', 'America/Chicago')).toBe('2026-03-07');
    expect(localDateInZone('2026-03-08T06:00:00.000Z', 'America/Chicago')).toBe('2026-03-08');
    expect(localDateInZone('2026-03-09T04:59:00.000Z', 'America/Chicago')).toBe('2026-03-08');
    expect(localDateInZone('2026-03-09T05:00:00.000Z', 'America/Chicago')).toBe('2026-03-09');
    // And back on 2026-11-01, a 25-hour day.
    expect(localDateInZone('2026-11-01T05:00:00.000Z', 'America/Chicago')).toBe('2026-11-01');
    expect(localDateInZone('2026-11-02T05:59:00.000Z', 'America/Chicago')).toBe('2026-11-01');
  });

  it('throws on an invalid instant', () => {
    expect(() => localDateInZone('nonsense', 'UTC')).toThrow(RangeError);
  });
});

it('adds and counts calendar days across DST, months and leap days', () => {
  expect(addDays('2026-03-07', 2)).toBe('2026-03-09');
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2);
  expect(daysBetween('2026-01-02', '2026-01-01')).toBe(-1);
});
