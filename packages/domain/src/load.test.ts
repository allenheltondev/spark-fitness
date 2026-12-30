import { describe, expect, it } from 'vitest';
import {
  LoadSchema,
  compareWeights,
  convertWeight,
  formatLoad,
  getExercise,
  isSameLoad,
  normalizeLoad,
  resolveTotalLoad,
  roundForDisplay,
  toMeters,
} from './index';
import type { Load } from './index';

const perHand: Load = { value: 50, unit: 'lb', basis: 'per-hand' };
const bodyweight = (value: number): Load => ({ value, unit: 'lb', basis: 'bodyweight' });

describe('load', () => {
  it('allows a negative value only as bodyweight assistance', () => {
    expect(LoadSchema.safeParse(bodyweight(-30)).success).toBe(true);
    expect(LoadSchema.safeParse({ ...perHand, value: -5 }).success).toBe(false);
    expect(LoadSchema.safeParse({ value: 100, unit: 'lb' }).success).toBe(false);
    expect(LoadSchema.safeParse({ value: 100, unit: 'stone', basis: 'total' }).success).toBe(false);
  });

  it('converts without rounding', () => {
    expect(convertWeight(100, 'lb', 'kg')).toBe(45.359237);
    expect(normalizeLoad({ value: 225, unit: 'lb', basis: 'total' }).value).toBeCloseTo(102.05828325, 10);
    for (let lb = 0; lb <= 1000; lb += 2.5) {
      expect(convertWeight(convertWeight(lb, 'lb', 'kg'), 'kg', 'lb')).toBeCloseTo(lb, 10);
    }
  });

  it('compares across units but never across bases', () => {
    expect(compareWeights({ value: 100, unit: 'lb' }, { value: 45.359237, unit: 'kg' })).toBe(0);
    expect(compareWeights({ value: 100, unit: 'lb' }, { value: 45.36, unit: 'kg' })).toBeLessThan(0);
    expect(isSameLoad(perHand, { ...perHand, basis: 'total' })).toBe(false);
  });

  it('resolves per-hand loads by implement count', () => {
    const total = (id: string) => resolveTotalLoad(perHand, { implementCount: getExercise(id)?.implementCount });
    expect(total('bench.flat.dumbbell')).toEqual({ resolved: true, total: { value: 100, unit: 'lb' } });
    expect(total('row.single-arm.dumbbell')).toEqual({ resolved: true, total: { value: 50, unit: 'lb' } });
    expect(resolveTotalLoad(perHand)).toEqual({ resolved: false, reason: 'implement_count_unknown' });
  });

  it('resolves added and assisted bodyweight loads', () => {
    const context = { bodyWeight: { value: 180, unit: 'lb' as const } };
    expect(resolveTotalLoad(bodyweight(25), context)).toEqual({ resolved: true, total: { value: 205, unit: 'lb' } });
    expect(resolveTotalLoad(bodyweight(-30), context)).toEqual({ resolved: true, total: { value: 150, unit: 'lb' } });
    expect(resolveTotalLoad(bodyweight(-200), context)).toMatchObject({ reason: 'assistance_exceeds_body_weight' });
    expect(resolveTotalLoad(bodyweight(0))).toMatchObject({ reason: 'body_weight_unknown' });

    const mixed = resolveTotalLoad(bodyweight(10), { bodyWeight: { value: 80, unit: 'kg' } });
    expect(mixed.resolved && mixed.total.value).toBeCloseTo(186.3698, 4);
  });

  it('rounds for display only', () => {
    expect(roundForDisplay(45.359237)).toBe(45.4);
    expect(roundForDisplay(1.15)).toBe(1.2);
    expect(Object.is(roundForDisplay(-0.01), 0)).toBe(true);
    expect(formatLoad({ value: 100, unit: 'lb', basis: 'total' }, 'kg')).toBe('45.4 kg');
    expect(formatLoad(perHand)).toBe('50 lb per hand');
    expect([25, 0, -30].map((v) => formatLoad(bodyweight(v)))).toEqual([
      'Bodyweight + 25 lb',
      'Bodyweight',
      'Bodyweight − 30 lb',
    ]);
  });

  it('converts distances', () => {
    expect(toMeters({ value: 1, unit: 'mi' })).toBe(1609.344);
  });
});
