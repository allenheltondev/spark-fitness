import { z } from 'zod';
import { EquipmentSchema } from './exercise';
import { convertWeight, WeightUnitSchema } from './load';
import type { Weight } from './load';
import { LengthUnitSchema } from './measure';
import type { LengthUnit } from './measure';
import type { Equipment, Exercise } from './exercise';
import { customIssue, InstantSchema, NoteSchema, RevisionSchema, SchemaVersionSchema, TimeZoneSchema } from './primitives';

const MAX_LOADS = 2000;
/** Thousandths, so that steps such as 2.5 add up without floating-point drift. */
const milli = (value: number) => Math.round(value * 1000);

const implementWeight = z.number().min(0).max(5000);
/** An eighth of a unit covers every real plate and keeps the reachable totals countable. */
const plateWeight = z.number().gt(0).max(100).multipleOf(0.125, 'Expected a multiple of 0.125');

const StepLoadingSchema = z.strictObject({
  type: z.literal('steps'),
  unit: WeightUnitSchema,
  min: implementWeight,
  max: implementWeight,
  step: z.number().min(0.125).max(500),
  adjustable: z.boolean().optional().describe('True when one implement or pair changes weight, so switching loads takes time. Leave out for a full rack'),
});

const PlateLoadingSchema = z.strictObject({
  type: z.literal('plates'),
  unit: WeightUnitSchema,
  bar: implementWeight,
  /** `pairs` plates of this weight can go on each side. */
  plates: z
    .array(z.strictObject({ weight: plateWeight, pairs: z.int().min(1).max(20) }))
    .max(12),
});

const FixedLoadingSchema = z.strictObject({
  type: z.literal('fixed'),
  unit: WeightUnitSchema,
  loads: z.array(implementWeight).min(1).max(60),
  /** Those of `loads` the athlete has only one of, so they cannot be held in both hands. */
  singles: z.array(implementWeight).max(60).optional(),
  slamRated: z.array(implementWeight).max(60).optional().describe('Medicine balls only: those of `loads` made for slams. Empty for none. Leave out when unknown'),
});

/**
 * The loads an implement can make, in the unit printed on it. Dumbbell and kettlebell values are per
 * implement; barbell values are the total, bar included.
 */
export const LoadingSchema = z
  .discriminatedUnion('type', [StepLoadingSchema, PlateLoadingSchema, FixedLoadingSchema])
  .superRefine((loading, ctx) => {
    if (loading.type === 'fixed') {
      for (const field of ['singles', 'slamRated'] as const) {
        loading[field]?.forEach((load, i) => {
          if (loading.loads.includes(load)) return;
          ctx.addIssue(customIssue('unknown_load', `${load} is not one of the weights`, 'List it with the weights too', [field, i]));
        });
      }
    }
    if (loading.type !== 'steps') return;
    if (loading.max < loading.min) {
      ctx.addIssue(customIssue('load_range', 'The heaviest load is below the lightest', 'Raise the maximum', ['max']));
    } else if ((loading.max - loading.min) / loading.step > MAX_LOADS) {
      ctx.addIssue(customIssue('load_range', 'The step is too small for this range', 'Use a larger step', ['step']));
    }
  });
export type Loading = z.infer<typeof LoadingSchema>;

export const EquipmentItemSchema = z
  .strictObject({
    equipment: EquipmentSchema,
    /** Omit when the implement has no weights to choose, or they are unknown. */
    loading: LoadingSchema.optional(),
    heights: z
      .strictObject({ unit: LengthUnitSchema, values: z.array(z.number().gt(0).max(300)).min(1).max(20) })
      .optional()
      .describe('For a box only'),
    note: z.string().min(1).max(200).optional().describe('When or where it can be used, such as outdoors in warm weather only'),
  })
  .superRefine(({ equipment, heights, loading }, ctx) => {
    if (loading?.type === 'fixed' && loading.slamRated && equipment !== 'medicine-ball') {
      ctx.addIssue(customIssue('slam_rating_not_supported', `A slam rating does not apply to ${equipment}`, 'Remove it', ['loading', 'slamRated']));
    }
    if (heights && equipment !== 'box') {
      ctx.addIssue(customIssue('heights_not_supported', `Heights do not apply to ${equipment}`, 'Remove them', ['heights']));
    }
  });
export type EquipmentItem = z.infer<typeof EquipmentItemSchema>;

/** Equipment that comes in weights, so a target must match one that exists. */
export const LOADED_EQUIPMENT: ReadonlySet<Equipment> = new Set<Equipment>([
  'barbell',
  'dumbbells',
  'kettlebell',
  'medicine-ball',
  'cable-machine',
  'sled',
]);

/** The implement whose weight is the movement's load. Undefined for bodyweight and unloaded movements. */
export const loadedImplement = (exercise: Exercise): Equipment | undefined =>
  exercise.loadBasis === 'total' || exercise.loadBasis === 'per-hand'
    ? exercise.equipment.find((item) => LOADED_EQUIPMENT.has(item))
    : undefined;

export const WeekdaySchema = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
export type Weekday = z.infer<typeof WeekdaySchema>;

const ClockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time such as 06:30');

export const AvailabilityDaySchema = z
  .strictObject({ day: WeekdaySchema, from: ClockTimeSchema.optional(), to: ClockTimeSchema.optional() })
  .superRefine(({ from, to }, ctx) => {
    if ((from === undefined) !== (to === undefined)) {
      ctx.addIssue(
        customIssue('time_window', 'A time window needs both ends', 'Set both times or neither', [from ? 'to' : 'from']),
      );
    } else if (from !== undefined && to !== undefined && to <= from) {
      ctx.addIssue(customIssue('time_window', 'The window ends before it starts', 'Choose a later end time', ['to']));
    }
  });
export type AvailabilityDay = z.infer<typeof AvailabilityDaySchema>;

const unique = <T>(key: (item: T) => string, label: string) => (items: T[], ctx: z.RefinementCtx) => {
  const seen = new Set<string>();
  items.forEach((item, i) => {
    if (seen.has(key(item))) {
      ctx.addIssue(customIssue('duplicate', `This ${label} is listed twice`, `List each ${label} once`, [i]));
    }
    seen.add(key(item));
  });
};

export const AvailabilitySchema = z.strictObject({
  /** Usual time for one session. */
  sessionMinutes: z.int().min(10).max(300).optional(),
  days: z
    .array(AvailabilityDaySchema)
    .max(7)
    .superRefine(unique<AvailabilityDay>(({ day }) => day, 'day')),
});
export type Availability = z.infer<typeof AvailabilitySchema>;

export const HeightSchema = z
  .strictObject({ value: z.number().gt(0), unit: LengthUnitSchema })
  .superRefine(({ value, unit }, ctx) => {
    const [min, max] = unit === 'cm' ? [50, 275] : [20, 108];
    if (value < min || value > max) {
      ctx.addIssue(customIssue('height_range', `This is not a height in ${unit}`, `Enter ${min} to ${max} ${unit}`, ['value']));
    }
  });
export type Height = z.infer<typeof HeightSchema>;

/**
 * Which published strength-score formula to use. An input to that formula, not a statement of gender.
 * `undisclosed` is an answer: nobody should ask again.
 */
export const StrengthSexSchema = z.enum(['female', 'male', 'undisclosed']);
export type StrengthSex = z.infer<typeof StrengthSexSchema>;

/**
 * What a session needs to know about the athlete. Carries no athlete ID: identity comes only from
 * verified credentials. Body measurements are separate dated records, in `metrics`.
 */
export const AthleteProfileSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  revision: RevisionSchema,
  timeZone: TimeZoneSchema,
  preferredUnit: WeightUnitSchema,
  /** Defaults to the length unit that goes with `preferredUnit`. */
  preferredLengthUnit: LengthUnitSchema.optional(),
  equipment: z
    .array(EquipmentItemSchema)
    .max(EquipmentSchema.options.length)
    .superRefine(unique<EquipmentItem>(({ equipment }) => equipment, 'implement'))
    .optional(),
  availability: AvailabilitySchema.optional(),
  goals: NoteSchema.optional(),
  restrictions: NoteSchema.optional(),
  preferences: NoteSchema.optional(),
  background: NoteSchema.optional().describe(
    'Training history as the athlete tells it, such as experience, past phases and reference lifts. Never counts as a logged result or a record',
  ),
  /** Context for a coach. No calculation uses it. A year, because a birthday is more than anyone needs. */
  birthYear: z.int().min(1900, 'Enter a four-digit year').max(2100, 'Enter a four-digit year').optional(),
  /** As entered. Context for a coach. No calculation uses it. */
  height: HeightSchema.optional(),
  strengthSex: StrengthSexSchema.optional(),
  updatedAt: InstantSchema.optional(),
});
export type AthleteProfile = z.infer<typeof AthleteProfileSchema>;

/** Free text the athlete wrote about themselves. */
export const PROFILE_NOTE_FIELDS = ['goals', 'restrictions', 'preferences', 'background'] as const;
export type ProfileNoteField = (typeof PROFILE_NOTE_FIELDS)[number];

/** Facts about the athlete that are theirs to leave out. Nothing should press for them. */
export const PERSONAL_PROFILE_FIELDS = ['birthYear', 'height', 'strengthSex'] as const;

/** Reading or writing these needs the sensitive permission. */
export const SENSITIVE_PROFILE_FIELDS = [...PROFILE_NOTE_FIELDS, ...PERSONAL_PROFILE_FIELDS] as const;
export type SensitiveProfileField = (typeof SENSITIVE_PROFILE_FIELDS)[number];

export const lengthUnitOf = (profile: Pick<AthleteProfile, 'preferredUnit' | 'preferredLengthUnit'>): LengthUnit =>
  profile.preferredLengthUnit ?? (profile.preferredUnit === 'kg' ? 'cm' : 'in');

/** How a movement uses its implement, as far as that limits which weights it can take. */
export type ImplementUse = Pick<Exercise, 'id' | 'equipment' | 'implementCount'>;

/** Throws a ball at the floor, which only a ball made for it survives. */
export const isBallSlam = ({ id, equipment }: Pick<Exercise, 'id' | 'equipment'>): boolean =>
  id.startsWith('slam.') && equipment.includes('medicine-ball');

/** True when the athlete has not said which balls can be slammed. */
export const slamRatingUnknown = ({ equipment, loading }: EquipmentItem): boolean =>
  equipment === 'medicine-ball' && !(loading?.type === 'fixed' && loading.slamRated);

/**
 * Every load the implement can make, ascending, in `loading.unit`. For a movement, only those it can
 * use: what comes in a pair for two hands, and rated balls for slams when the ratings are known.
 */
export function feasibleLoads(loading: Loading, use?: ImplementUse): number[] {
  if (loading.type === 'fixed') {
    const { loads, singles = [], slamRated } = loading;
    const pair = use?.implementCount === 2;
    const rated = use && isBallSlam(use) ? slamRated : undefined;
    return sorted(new Set(loads.filter((load) => !(pair && singles.includes(load)) && (rated?.includes(load) ?? true)).map(milli)));
  }
  if (loading.type === 'steps') {
    const [min, max, step] = [milli(loading.min), milli(loading.max), milli(loading.step)];
    return Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => (min + i * step) / 1000);
  }
  let totals = new Set([milli(loading.bar)]);
  for (const { weight, pairs } of loading.plates) {
    const next = new Set(totals);
    for (const total of totals) {
      for (let n = 1; n <= pairs; n++) {
        const loaded = total + 2 * n * milli(weight);
        if (loaded <= milli(5000)) next.add(loaded);
      }
    }
    totals = next;
  }
  return sorted(totals);
}

const sorted = (values: Set<number>) => [...values].sort((a, b) => a - b).map((value) => value / 1000);

export type LoadFit =
  /** In the implement's own unit, since that is what gets picked up. */
  | { feasible: true; load: Weight }
  | { feasible: false; reason: 'equipment_unavailable' | 'loading_unknown' | 'pair_unavailable' | 'not_slam_rated' | 'below_minimum' };

/** Absorbs conversion noise, so that an exact match in another unit is not rounded a step down. */
const EPSILON = 1e-6;

/** The heaviest load the implement can make that does not exceed `load`. Never rounds up. */
export function roundDownToIncrement(load: Weight, item: EquipmentItem | undefined, use?: ImplementUse): LoadFit {
  if (!item) return { feasible: false, reason: 'equipment_unavailable' };
  const { loading } = item;
  if (!loading) return { feasible: false, reason: 'loading_unknown' };
  const limit = convertWeight(load.value, load.unit, loading.unit) + EPSILON;
  const loads = feasibleLoads(loading, use);
  if (loads.length === 0) return { feasible: false, reason: use && isBallSlam(use) ? 'not_slam_rated' : 'pair_unavailable' };
  const value = loads.findLast((candidate) => candidate <= limit);
  return value === undefined
    ? { feasible: false, reason: 'below_minimum' }
    : { feasible: true, load: { value, unit: loading.unit } };
}
