import { describe, expect, it } from 'vitest';
import {
  AthleteProfileSchema,
  bodyWeightReadings,
  BodyMetricSchema,
  convertLength,
  convertWeight,
  correctMetric,
  EquipmentItemSchema,
  feasibleLoads,
  getExercise,
  fixtures,
  latestBodyWeight,
  lengthUnitOf,
  MetricInputSchema,
  metricInUnit,
  resolveEffectiveMetrics,
  roundDownToIncrement,
  slamRatingUnknown,
  roundForDisplay,
  startOfLocalDay,
  validateSchema,
  voidMetric,
  type BodyMetric,
  type EquipmentItem,
} from './index';

const profile = fixtures.ATHLETE_AURORA.profile;
const barbell: EquipmentItem = {
  equipment: 'barbell',
  loading: { type: 'plates', unit: 'lb', bar: 45, plates: [{ weight: 45, pairs: 2 }, { weight: 10, pairs: 1 }, { weight: 2.5, pairs: 1 }] },
};
const dumbbells: EquipmentItem = { equipment: 'dumbbells', loading: { type: 'steps', unit: 'kg', min: 5, max: 30, step: 2.5 } };

describe('profile', () => {
  it('still parses profiles written before the extension', () => {
    expect(AthleteProfileSchema.parse(profile)).toEqual(profile);
    expect(lengthUnitOf(profile)).toBe('in');
    expect(lengthUnitOf({ preferredUnit: 'kg' })).toBe('cm');
  });

  it('accepts equipment, availability and private text, and rejects what it does not know', () => {
    const full = {
      ...profile,
      preferredLengthUnit: 'cm',
      equipment: [barbell, dumbbells, { equipment: 'rack' }],
      availability: { sessionMinutes: 60, days: [{ day: 'mon', from: '06:00', to: '07:30' }, { day: 'sat' }] },
      goals: 'Fictional goal',
    };
    expect(AthleteProfileSchema.parse(full)).toEqual(full);
    for (const extra of [{ photos: [] }, { wearable: 'none' }]) {
      expect(AthleteProfileSchema.safeParse({ ...profile, ...extra }).success).toBe(false);
    }
  });

  it('takes a birth year, a height as entered and a formula choice, and rejects impossible ones', () => {
    const personal = { birthYear: 1987, height: { value: 5 * 12 + 7.5, unit: 'in' }, strengthSex: 'undisclosed' };
    expect(AthleteProfileSchema.parse({ ...profile, ...personal })).toMatchObject(personal);
    const paths = (extra: object) => validateSchema(AthleteProfileSchema, { ...profile, ...extra }).issues.map(({ path }) => path);
    expect(paths({ birthYear: 87 })).toEqual(['birthYear']);
    expect(paths({ height: { value: 170, unit: 'in' } })).toEqual(['height.value']);
    expect(paths({ height: { value: 5.7, unit: 'cm' } })).toEqual(['height.value']);
    expect(paths({ strengthSex: 'other' })).toEqual(['strengthSex']);
  });

  it('validates time zones, windows and duplicates with field paths', () => {
    for (const timeZone of ['Mars/Olympus', '+05:00', 'EST']) {
      expect(AthleteProfileSchema.safeParse({ ...profile, timeZone }).success).toBe(false);
    }
    const result = validateSchema(AthleteProfileSchema, {
      ...profile,
      equipment: [barbell, barbell],
      availability: { days: [{ day: 'mon', from: '08:00', to: '07:00' }, { day: 'tue', from: '08:00' }] },
    });
    expect(result.issues.map(({ path }) => path)).toEqual(['equipment[1]', 'availability.days[0].to', 'availability.days[1].to']);
  });
});

describe('increments', () => {
  it('lists what each kind of loading can make', () => {
    expect(feasibleLoads(dumbbells.loading!).slice(0, 4)).toEqual([5, 7.5, 10, 12.5]);
    expect(feasibleLoads(barbell.loading!).slice(0, 5)).toEqual([45, 50, 65, 70, 135]);
    expect(feasibleLoads({ type: 'fixed', unit: 'kg', loads: [24, 16, 24] })).toEqual([16, 24]);
    expect(feasibleLoads({ type: 'steps', unit: 'lb', min: 0, max: 1, step: 0.3 })).toEqual([0, 0.3, 0.6, 0.9]);
  });

  it('rounds down, never up, across units', () => {
    expect(roundDownToIncrement({ value: 134, unit: 'lb' }, barbell)).toEqual({ feasible: true, load: { value: 70, unit: 'lb' } });
    expect(roundDownToIncrement({ value: 135, unit: 'lb' }, barbell)).toMatchObject({ load: { value: 135 } });
    // 22.5 kg expressed in pounds is exactly reachable, so it must not drop a step.
    const same = { value: convertWeight(22.5, 'kg', 'lb'), unit: 'lb' as const };
    expect(roundDownToIncrement(same, dumbbells)).toEqual({ feasible: true, load: { value: 22.5, unit: 'kg' } });
  });

  it('says why no load is feasible', () => {
    expect(roundDownToIncrement({ value: 40, unit: 'lb' }, barbell)).toEqual({ feasible: false, reason: 'below_minimum' });
    expect(roundDownToIncrement({ value: 4, unit: 'kg' }, dumbbells)).toEqual({ feasible: false, reason: 'below_minimum' });
    const bells: EquipmentItem = { equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads: [15, 30, 55], singles: [55] } };
    expect(roundDownToIncrement({ value: 60, unit: 'lb' }, bells)).toMatchObject({ load: { value: 55 } });
    expect(roundDownToIncrement({ value: 60, unit: 'lb' }, bells, getExercise('carry.farmer.kettlebell'))).toMatchObject({ load: { value: 30 } });
    const odd: EquipmentItem = { equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads: [55], singles: [55] } };
    expect(roundDownToIncrement({ value: 60, unit: 'lb' }, odd, getExercise('carry.farmer.kettlebell'))).toEqual({ feasible: false, reason: 'pair_unavailable' });
    expect(EquipmentItemSchema.safeParse({ ...odd, loading: { ...odd.loading, singles: [40] } }).success).toBe(false);
    const balls = (slamRated?: number[]): EquipmentItem => ({
      equipment: 'medicine-ball',
      loading: { type: 'fixed', unit: 'lb', loads: [10, 25, 35], ...(slamRated && { slamRated }) },
    });
    const slam = getExercise('slam.overhead.medicine-ball');
    const at = { value: 40, unit: 'lb' } as const;
    expect(roundDownToIncrement(at, balls([10, 25]), slam)).toMatchObject({ load: { value: 25 } });
    expect(roundDownToIncrement(at, balls([10, 25]), getExercise('throw.scoop.medicine-ball'))).toMatchObject({ load: { value: 35 } });
    expect(roundDownToIncrement(at, balls([]), slam)).toEqual({ feasible: false, reason: 'not_slam_rated' });
    expect([slamRatingUnknown(balls()), slamRatingUnknown(balls([]))]).toEqual([true, false]);
    expect(EquipmentItemSchema.safeParse(balls([15])).success).toBe(false);
    const heights = { unit: 'in', values: [12, 18] };
    expect([EquipmentItemSchema.safeParse({ equipment: 'box', heights }).success, EquipmentItemSchema.safeParse({ equipment: 'bench', heights }).success]).toEqual([true, false]);
    expect(roundDownToIncrement({ value: 100, unit: 'lb' }, undefined)).toEqual({ feasible: false, reason: 'equipment_unavailable' });
    expect(roundDownToIncrement({ value: 100, unit: 'lb' }, { equipment: 'sled' })).toEqual({ feasible: false, reason: 'loading_unknown' });
  });

  it('rejects impossible loading definitions', () => {
    const item = (loading: object) => validateSchema(AthleteProfileSchema, { ...profile, equipment: [{ equipment: 'barbell', loading }] });
    expect(item({ type: 'steps', unit: 'lb', min: 10, max: 5, step: 5 }).ok).toBe(false);
    expect(item({ type: 'steps', unit: 'lb', min: 0, max: 5000, step: 0.125 }).ok).toBe(false);
    expect(item({ type: 'plates', unit: 'lb', bar: 45, plates: [{ weight: 0.3, pairs: 1 }] }).ok).toBe(false);
  });
});

describe('units', () => {
  it('returns the entered number after a round trip', () => {
    for (let tenths = 1; tenths <= 5000; tenths += 7) {
      const value = tenths / 10;
      expect(roundForDisplay(convertWeight(convertWeight(value, 'lb', 'kg'), 'kg', 'lb'))).toBe(value);
      expect(roundForDisplay(convertLength(convertLength(value, 'in', 'cm'), 'cm', 'in'))).toBe(value);
    }
  });

  it('converts for display only, and shows an entry in its own unit exactly as typed', () => {
    const entry = { value: 181.25, unit: 'lb' as const };
    expect(metricInUnit(entry, { weight: 'kg', length: 'cm' })).toEqual({ value: 82.2, unit: 'kg' });
    expect(metricInUnit(entry, { weight: 'lb', length: 'in' })).toEqual(entry);
    expect(metricInUnit({ value: 32, unit: 'in' }, { weight: 'kg', length: 'cm' })).toEqual({ value: 81.3, unit: 'cm' });
    expect(entry.value).toBe(181.25);
  });
});

const reading = (id: string, observedOn: string, value: number, recordedAt = `${observedOn}T12:00:00.000Z`): BodyMetric =>
  BodyMetricSchema.parse({ schemaVersion: 1, id, revision: 1, kind: 'body-weight', value, unit: 'lb', observedOn, recordedAt });

describe('body metrics', () => {
  it('matches units to kinds and rejects unknown kinds and fields', () => {
    const input = { id: 'm-1', kind: 'waist', value: 32, unit: 'in', observedOn: '2026-01-05' };
    expect(MetricInputSchema.parse(input)).toEqual(input);
    for (const change of [{ unit: 'lb' }, { kind: 'neck' }, { photo: 'x' }, { value: 0 }]) {
      expect(MetricInputSchema.safeParse({ ...input, ...change }).success).toBe(false);
    }
  });

  it('resolves corrections and voids as of an instant', () => {
    const first = reading('w-1', '2026-01-05', 181);
    const fixed = correctMetric(first, { value: 180 }, '2026-01-07T00:00:00.000Z');
    const gone = voidMetric(fixed, '2026-01-09T00:00:00.000Z');
    const all = [gone, first, fixed];
    expect(first.value).toBe(181);
    expect(resolveEffectiveMetrics(all, '2026-01-06T00:00:00.000Z').get('w-1')?.value).toBe(181);
    expect(resolveEffectiveMetrics(all, '2026-01-08T00:00:00.000Z').get('w-1')).toMatchObject({ value: 180, revision: 2 });
    expect(resolveEffectiveMetrics(all).size).toBe(0);
  });

  it('finds the body weight that applied on a date', () => {
    const all = [reading('w-2', '2026-01-10', 179), reading('w-1', '2026-01-05', 181)];
    expect(latestBodyWeight(all, { on: '2026-01-09' })?.id).toBe('w-1');
    expect(latestBodyWeight(all, { on: '2026-01-10' })?.id).toBe('w-2');
    expect(latestBodyWeight(all, { on: '2026-01-04' })).toBeUndefined();
    expect(latestBodyWeight(all, { on: '2026-01-31', asOf: '2026-01-06T00:00:00.000Z' })?.id).toBe('w-1');
  });

  it('dates analytics readings from the start of the athlete’s day, across DST', () => {
    expect(startOfLocalDay('2026-01-05', 'America/Chicago')).toBe('2026-01-05T06:00:00.000Z');
    expect(startOfLocalDay('2026-06-05', 'Europe/London')).toBe('2026-06-04T23:00:00.000Z');
    expect(startOfLocalDay('2026-01-05', 'Pacific/Kiritimati')).toBe('2026-01-04T10:00:00.000Z');
    const all = [reading('w-2', '2026-01-10', 179), reading('w-1', '2026-01-05', 181)];
    expect(bodyWeightReadings(all, 'UTC').map(({ weight }) => weight.value)).toEqual([181, 179]);
  });
});
