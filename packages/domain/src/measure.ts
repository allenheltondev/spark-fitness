import { z } from 'zod';

/** What a set counts. A target uses exactly one; a result may record several. */
export const MeasureKindSchema = z.enum(['reps', 'duration', 'distance']);
export type MeasureKind = z.infer<typeof MeasureKindSchema>;

export const DistanceUnitSchema = z.enum(['m', 'km', 'ft', 'yd', 'mi']);
export type DistanceUnit = z.infer<typeof DistanceUnitSchema>;

export const DistanceSchema = z.strictObject({ value: z.number().min(0).max(1_000_000), unit: DistanceUnitSchema });
export type Distance = z.infer<typeof DistanceSchema>;

const METERS: Record<DistanceUnit, number> = { m: 1, km: 1000, ft: 0.3048, yd: 0.9144, mi: 1609.344 };

/** Unrounded. */
export function toMeters(distance: Distance): number {
  return distance.value * METERS[distance.unit];
}
