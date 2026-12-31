import { z } from 'zod';
import { mutationSchema } from './execution';
import { convertWeight, roundForDisplay, WeightUnitSchema } from './load';
import type { Weight, WeightUnit } from './load';
import { customIssue, IdSchema, InstantSchema, LocalDateSchema, RevisionSchema, SchemaVersionSchema } from './primitives';
import type { Id, Instant, LocalDate, TimeZone } from './primitives';
import { LengthUnitSchema } from './profile';
import type { LengthUnit } from './profile';
import { compareInstants, localDateInZone } from './time';

export const MetricKindSchema = z.enum(['body-weight', 'waist', 'chest', 'hips', 'arm', 'thigh']);
export type MetricKind = z.infer<typeof MetricKindSchema>;

export const MetricUnitSchema = z.enum([...WeightUnitSchema.options, ...LengthUnitSchema.options]);
export type MetricUnit = z.infer<typeof MetricUnitSchema>;

export const isWeightKind = (kind: MetricKind): boolean => kind === 'body-weight';

/** Exact by definition of the international inch. */
export const CM_PER_IN = 2.54;

/** Unrounded. */
export function convertLength(value: number, from: LengthUnit, to: LengthUnit): number {
  if (from === to) return value;
  return from === 'in' ? value * CM_PER_IN : value / CM_PER_IN;
}

const fields = {
  kind: MetricKindSchema,
  value: z.number().gt(0).max(1500),
  unit: MetricUnitSchema,
  observedOn: LocalDateSchema.describe('The athlete’s local date of the measurement'),
};

function unitFitsKind({ kind, unit }: { kind: MetricKind; unit: MetricUnit }, ctx: z.RefinementCtx) {
  const units: readonly string[] = isWeightKind(kind) ? WeightUnitSchema.options : LengthUnitSchema.options;
  if (!units.includes(unit)) {
    ctx.addIssue(customIssue('unit_mismatch', `This unit does not measure ${kind}`, `Use ${units.join(' or ')}`, ['unit']));
  }
}

/**
 * One revision of one measurement, value and unit exactly as entered. Revisions never change: a
 * correction adds the next one, and `voided` removes the entry while keeping what was observed.
 */
export const BodyMetricSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: IdSchema,
    revision: RevisionSchema,
    ...fields,
    recordedAt: InstantSchema,
    voided: z.literal(true).optional(),
  })
  .superRefine(unitFitsKind);
export type BodyMetric = z.infer<typeof BodyMetricSchema>;

export const MetricInputSchema = z.strictObject({ id: IdSchema, ...fields }).superRefine(unitFitsKind);
export type MetricInput = z.infer<typeof MetricInputSchema>;

/** The kind of an entry never changes. The service checks the unit against it. */
export const MetricCorrectionSchema = z
  .strictObject({ value: fields.value, unit: fields.unit, observedOn: fields.observedOn })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, 'Name at least one field to correct');
export type MetricCorrection = z.infer<typeof MetricCorrectionSchema>;

export const LogMetricSchema = mutationSchema(MetricInputSchema);
export type LogMetric = z.infer<typeof LogMetricSchema>;
export const CorrectMetricSchema = mutationSchema(MetricCorrectionSchema);
export type CorrectMetric = z.infer<typeof CorrectMetricSchema>;
export const VoidMetricSchema = mutationSchema(z.strictObject({}));
export type VoidMetric = z.infer<typeof VoidMetricSchema>;

/** The next revision. Does not modify `previous`. */
export function correctMetric(previous: BodyMetric, changes: MetricCorrection, recordedAt: Instant): BodyMetric {
  const { voided: _, ...kept } = previous;
  return BodyMetricSchema.parse({ ...kept, ...changes, revision: previous.revision + 1, recordedAt });
}

export function voidMetric(previous: BodyMetric, recordedAt: Instant): BodyMetric {
  return BodyMetricSchema.parse({ ...previous, revision: previous.revision + 1, recordedAt, voided: true });
}

/**
 * The revision of each entry that counts as of an instant (inclusive; omit it for the current view).
 * Voided entries are absent. Entry IDs are unique across kinds.
 */
export function resolveEffectiveMetrics(observations: readonly BodyMetric[], asOf?: Instant): Map<Id, BodyMetric> {
  const latest = new Map<Id, BodyMetric>();
  for (const observation of observations) {
    if (asOf !== undefined && compareInstants(observation.recordedAt, asOf) > 0) continue;
    const current = latest.get(observation.id);
    if (!current || observation.revision > current.revision) latest.set(observation.id, observation);
  }
  for (const [id, observation] of latest) if (observation.voided) latest.delete(id);
  return latest;
}

/** Newest observation date first; the later entry wins a shared date. */
export function compareByObservation(a: BodyMetric, b: BodyMetric): number {
  return b.observedOn.localeCompare(a.observedOn) || compareInstants(b.recordedAt, a.recordedAt) || b.id.localeCompare(a.id);
}

/** The body weight that applied on a date: the newest effective reading on or before it. */
export function latestBodyWeight(
  observations: readonly BodyMetric[],
  { on, asOf }: { on: LocalDate; asOf?: Instant },
): BodyMetric | undefined {
  return [...resolveEffectiveMetrics(observations, asOf).values()]
    .filter((metric) => isWeightKind(metric.kind) && metric.observedOn <= on)
    .sort(compareByObservation)[0];
}

/**
 * For display only. An entry shown in its own unit is returned exactly as typed; a converted one is
 * rounded. Stored values are never converted, so switching units back loses nothing.
 */
export function metricInUnit(
  metric: Pick<BodyMetric, 'value' | 'unit'>,
  units: { weight: WeightUnit; length: LengthUnit },
): { value: number; unit: MetricUnit } {
  const { value, unit } = metric;
  if (unit === 'lb' || unit === 'kg') {
    if (unit === units.weight) return { value, unit };
    return { value: roundForDisplay(convertWeight(value, unit, units.weight)), unit: units.weight };
  }
  if (unit === units.length) return { value, unit };
  return { value: roundForDisplay(convertLength(value, unit, units.length)), unit: units.length };
}

/** First instant of a calendar date on the athlete's wall clock. */
export function startOfLocalDay(date: LocalDate, timeZone: TimeZone): Instant {
  const utcMidnight = Date.parse(`${date}T00:00:00Z`);
  // Zones are within 14 hours of UTC, and offsets move in quarter hours.
  for (let ms = utcMidnight - 14 * 3_600_000; ; ms += 900_000) {
    if (localDateInZone(new Date(ms), timeZone) >= date) return new Date(ms).toISOString();
  }
}

/** Effective body weights in the shape `@spark/analytics` takes as `bodyWeights`. */
export function bodyWeightReadings(
  observations: readonly BodyMetric[],
  timeZone: TimeZone,
): { weight: Weight; measuredAt: Instant }[] {
  return [...resolveEffectiveMetrics(observations).values()]
    .filter((metric) => isWeightKind(metric.kind))
    .sort((a, b) => compareByObservation(b, a))
    .map(({ value, unit, observedOn }) => ({
      weight: { value, unit: unit as WeightUnit },
      measuredAt: startOfLocalDay(observedOn, timeZone),
    }));
}
