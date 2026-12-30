import { z } from 'zod';
import { customIssue } from './primitives';

export const WeightUnitSchema = z.enum(['lb', 'kg']);
export type WeightUnit = z.infer<typeof WeightUnitSchema>;

/** A plain mass: body weight or a resolved total load. */
export const WeightSchema = z.strictObject({ value: z.number().min(0).max(5000), unit: WeightUnitSchema });
export type Weight = z.infer<typeof WeightSchema>;

/**
 * total: everything moved, bar included. per-hand: one implement.
 * bodyweight: load added to (positive) or assistance taken from (negative) the athlete's body weight.
 */
export const LoadBasisSchema = z.enum(['total', 'per-hand', 'bodyweight']);
export type LoadBasis = z.infer<typeof LoadBasisSchema>;

export const LoadSchema = z
  .strictObject({
    value: z
      .number()
      .min(-5000)
      .max(5000)
      .describe('For basis bodyweight: added load, or negative for assistance. Otherwise zero or more.'),
    unit: WeightUnitSchema,
    basis: LoadBasisSchema.describe(
      'total = everything moved including the bar; per-hand = one implement; bodyweight = change from body weight',
    ),
  })
  .superRefine((load, ctx) => {
    if (load.value < 0 && load.basis !== 'bodyweight') {
      ctx.addIssue(
        customIssue(
          'negative_load',
          `A ${load.basis} load cannot be negative`,
          'Use zero or more, or basis "bodyweight" for assisted work',
          ['value'],
        ),
      );
    }
  });
export type Load = z.infer<typeof LoadSchema>;

/** Exact by definition of the international pound. */
export const KG_PER_LB = 0.45359237;

/** Unrounded. */
export function convertWeight(value: number, from: WeightUnit, to: WeightUnit): number {
  if (from === to) return value;
  return from === 'lb' ? value * KG_PER_LB : value / KG_PER_LB;
}

/** Same load in another unit, unrounded, basis untouched. Normalize before any comparison. */
export function normalizeLoad(load: Load, unit: WeightUnit = 'kg'): Load {
  return { ...load, value: convertWeight(load.value, load.unit, unit), unit };
}

/** Tolerance absorbs floating-point noise from conversion only (about a microgram). */
const EPSILON_KG = 1e-9;

/** Order two weights across units: negative, zero or positive. */
export function compareWeights(a: Weight, b: Weight): number {
  const diff = convertWeight(a.value, a.unit, 'kg') - convertWeight(b.value, b.unit, 'kg');
  return Math.abs(diff) <= EPSILON_KG ? 0 : diff;
}

/** Equal mass on the same basis. A per-hand load never equals a total. */
export function isSameLoad(a: Load, b: Load): boolean {
  return a.basis === b.basis && compareWeights(a, b) === 0;
}

export interface TotalLoadContext {
  /** From the exercise: how many implements a per-hand load is held in. */
  implementCount?: number | undefined;
  bodyWeight?: Weight | undefined;
}

export type TotalLoadResult =
  | { resolved: true; total: Weight }
  | { resolved: false; reason: 'implement_count_unknown' | 'body_weight_unknown' | 'assistance_exceeds_body_weight' };

/** Total mass moved, in the load's own unit and unrounded. Missing context is reported, never guessed. */
export function resolveTotalLoad(load: Load, context: TotalLoadContext = {}): TotalLoadResult {
  const { value, unit, basis } = load;
  if (basis === 'total') return { resolved: true, total: { value, unit } };
  if (basis === 'per-hand') {
    if (context.implementCount === undefined) return { resolved: false, reason: 'implement_count_unknown' };
    return { resolved: true, total: { value: value * context.implementCount, unit } };
  }
  if (!context.bodyWeight) return { resolved: false, reason: 'body_weight_unknown' };
  const total = convertWeight(context.bodyWeight.value, context.bodyWeight.unit, unit) + value;
  if (total < 0) return { resolved: false, reason: 'assistance_exceeds_body_weight' };
  return { resolved: true, total: { value: total, unit } };
}

/** The one rounding rule for weights shown by the UI or returned as display text by MCP: nearest 0.1. */
export function roundForDisplay(value: number): number {
  const rounded = Math.round(Math.abs(value) * 10 + 1e-9) / 10;
  return value < 0 && rounded > 0 ? -rounded : rounded;
}

export function formatWeight(weight: Weight, unit: WeightUnit = weight.unit): string {
  return `${roundForDisplay(convertWeight(weight.value, weight.unit, unit))} ${unit}`;
}

/** `100 lb`, `50 lb per hand`, `Bodyweight`, `Bodyweight + 25 lb`, `Bodyweight − 30 lb`. */
export function formatLoad(load: Load, unit: WeightUnit = load.unit): string {
  if (load.basis !== 'bodyweight') return `${formatWeight(load, unit)}${load.basis === 'per-hand' ? ' per hand' : ''}`;
  const value = roundForDisplay(convertWeight(load.value, load.unit, unit));
  if (value === 0) return 'Bodyweight';
  return `Bodyweight ${value > 0 ? '+' : '−'} ${Math.abs(value)} ${unit}`;
}
