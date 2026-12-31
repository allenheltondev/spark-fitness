import { z } from 'zod';

/** What a set counts. A target uses exactly one; a result may record several. */
export const MeasureKindSchema = z.enum(['reps', 'duration', 'distance']);
export type MeasureKind = z.infer<typeof MeasureKindSchema>;

export const DistanceUnitSchema = z.enum(['m', 'km', 'ft', 'yd', 'mi']);
export type DistanceUnit = z.infer<typeof DistanceUnitSchema>;

export const DistanceSchema = z.strictObject({ value: z.number().min(0).max(1_000_000), unit: DistanceUnitSchema });
export type Distance = z.infer<typeof DistanceSchema>;

export const LengthUnitSchema = z.enum(['cm', 'in']);
export type LengthUnit = z.infer<typeof LengthUnitSchema>;

/** How high a box is, in the unit printed on it. */
export const BoxHeightSchema = z.strictObject({ value: z.number().gt(0).max(300), unit: LengthUnitSchema });
export type BoxHeight = z.infer<typeof BoxHeightSchema>;

export const boxHeightCm = ({ value, unit }: BoxHeight): number => (unit === 'in' ? value * 2.54 : value);

/** The same box in either unit. Two unknown heights match, and an unknown one never matches a known one. */
export const isSameBox = (a: BoxHeight | undefined, b: BoxHeight | undefined): boolean =>
  a && b ? Math.abs(boxHeightCm(a) - boxHeightCm(b)) < 0.05 : a === b;

/** `20 in box`. */
export const formatBoxHeight = ({ value, unit }: BoxHeight): string => `${value} ${unit} box`;

const METERS: Record<DistanceUnit, number> = { m: 1, km: 1000, ft: 0.3048, yd: 0.9144, mi: 1609.344 };

/** Unrounded. */
export function toMeters(distance: Distance): number {
  return distance.value * METERS[distance.unit];
}
