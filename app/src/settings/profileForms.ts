import {
  AthleteProfileSchema,
  SCHEMA_VERSION,
  validateSchema,
  type AthleteProfile,
  type Availability,
  type Equipment,
  type EquipmentItem,
  type LengthUnit,
  type Loading,
  type ValidationIssue,
  type Weekday,
  type WeightUnit,
} from '@spark/domain';
import type { ProfileInput } from '../api';
import { toNumber } from './fields';

/** The server applies the same schema. Checking first gives the answer without a round trip. */
export function profileIssues(payload: unknown): ValidationIssue[] {
  return validateSchema(AthleteProfileSchema, { ...(payload as ProfileInput), schemaVersion: SCHEMA_VERSION, revision: 1 }).issues;
}

export const EQUIPMENT_NAMES: Record<Equipment, string> = {
  barbell: 'Barbell',
  rack: 'Squat rack',
  bench: 'Bench',
  dumbbells: 'Dumbbells',
  kettlebell: 'Kettlebells',
  'medicine-ball': 'Medicine ball',
  'battle-ropes': 'Battle ropes',
  'pull-up-bar': 'Pull-up bar',
  'dip-bars': 'Dip bars',
  'cable-machine': 'Cable machine',
  'resistance-band': 'Resistance bands',
  rower: 'Rower',
  treadmill: 'Treadmill',
  bike: 'Bike',
  sled: 'Sled',
  'jump-rope': 'Jump rope',
  box: 'Box',
  tire: 'Tire',
};

export type LoadingType = Loading['type'] | 'none';

/** What the inputs hold. Every loading type keeps its own fields, so switching type loses nothing. */
export interface EquipmentDraft {
  equipment: Equipment;
  type: LoadingType;
  unit: WeightUnit;
  min: string;
  max: string;
  step: string;
  bar: string;
  plates: { weight: string; pairs: string }[];
  loads: string;
  singles: string;
  heights: string;
  heightUnit: LengthUnit;
  note: string;
}

const DEFAULT_TYPE: Partial<Record<Equipment, LoadingType>> = {
  barbell: 'plates',
  dumbbells: 'steps',
  kettlebell: 'fixed',
  'cable-machine': 'steps',
  'medicine-ball': 'fixed',
  sled: 'steps',
};

export function newEquipment(equipment: Equipment, unit: WeightUnit): EquipmentDraft {
  const bar = unit === 'kg' ? '20' : '45';
  return {
    equipment,
    type: DEFAULT_TYPE[equipment] ?? 'none',
    unit,
    min: '',
    max: '',
    step: '',
    bar,
    plates: [],
    loads: '',
    singles: '',
    heights: '',
    heightUnit: unit === 'kg' ? 'cm' : 'in',
    note: '',
  };
}

export function toDraft({ equipment, loading, heights, note }: EquipmentItem, preferred: WeightUnit): EquipmentDraft {
  const draft = {
    ...newEquipment(equipment, loading?.unit ?? preferred),
    type: loading?.type ?? ('none' as const),
    note: note ?? '',
    ...(heights && { heights: heights.values.join(', '), heightUnit: heights.unit }),
  };
  if (loading?.type === 'steps') {
    return { ...draft, min: String(loading.min), max: String(loading.max), step: String(loading.step) };
  }
  if (loading?.type === 'plates') {
    const plates = loading.plates.map(({ weight, pairs }) => ({ weight: String(weight), pairs: String(pairs) }));
    return { ...draft, bar: String(loading.bar), plates };
  }
  if (loading?.type === 'fixed') return { ...draft, loads: loading.loads.join(', '), singles: loading.singles?.join(', ') ?? '' };
  return draft;
}

const numbers = (text: string) => text.split(/[\s,;]+/).filter(Boolean).map(Number);

/** May be invalid; `profileIssues` says how. */
export function fromDraft(draft: EquipmentDraft): EquipmentItem {
  const { equipment, type, unit } = draft;
  const heights = numbers(draft.heights);
  const more = {
    ...(heights.length > 0 && { heights: { unit: draft.heightUnit, values: heights } }),
    ...(draft.note.trim() && { note: draft.note.trim() }),
  };
  if (type === 'none') return { equipment, ...more };
  const singles = numbers(draft.singles);
  const loading =
    type === 'steps'
      ? { type, unit, min: toNumber(draft.min), max: toNumber(draft.max), step: toNumber(draft.step) }
      : type === 'plates'
        ? {
            type,
            unit,
            bar: toNumber(draft.bar),
            plates: draft.plates.map(({ weight, pairs }) => ({ weight: toNumber(weight), pairs: toNumber(pairs) })),
          }
        : { type, unit, loads: numbers(draft.loads), ...(singles.length > 0 && { singles }) };
  return { equipment, loading: loading as Loading, ...more };
}

export const WEEKDAYS: readonly (readonly [Weekday, string])[] = [
  ['mon', 'Monday'],
  ['tue', 'Tuesday'],
  ['wed', 'Wednesday'],
  ['thu', 'Thursday'],
  ['fri', 'Friday'],
  ['sat', 'Saturday'],
  ['sun', 'Sunday'],
];

export interface AvailabilityDraft {
  sessionMinutes: string;
  days: Partial<Record<Weekday, { from: string; to: string }>>;
}

export function availabilityDraft(availability: AthleteProfile['availability']): AvailabilityDraft {
  return {
    sessionMinutes: availability?.sessionMinutes?.toString() ?? '',
    days: Object.fromEntries(availability?.days.map(({ day, from = '', to = '' }) => [day, { from, to }]) ?? []),
  };
}

/** Days are listed Monday first. */
export function availabilityOf({ sessionMinutes, days }: AvailabilityDraft): Availability {
  const minutes = toNumber(sessionMinutes);
  return {
    ...(minutes !== undefined && { sessionMinutes: minutes }),
    days: WEEKDAYS.flatMap(([day]) => {
      const window = days[day];
      return window ? [{ day, ...(window.from && { from: window.from }), ...(window.to && { to: window.to }) }] : [];
    }),
  };
}
