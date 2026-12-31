import { addDays, compareInstants, convertWeight, localDateInZone, roundForDisplay } from '@spark/domain';
import type { LocalDate, TimeZone, WeightUnit } from '@spark/domain';
import type { AnalyticsSource } from './dataset';
import { prepare } from './dataset';
import { available, insufficient } from './envelope';
import type { Metric, MissingCode, ProvenanceInput } from './envelope';
import { estimatedTotal } from './strength';

export const SCORE_RULES = {
  /** Estimates count from this many days, today included. */
  liftDays: 84,
  /** A body weight counts for this many days, today included. */
  bodyWeightDays: 42,
} as const;

/** Published by the BVDK, and the same as OpenPowerlifting's. Constant term first. Weights in kg. */
const DOTS = {
  male: { terms: [-307.75076, 24.0900756, -0.1918759221, 0.0007391293, -0.000001093], min: 40, max: 210 },
  female: { terms: [-57.96288, 13.6175032, -0.1126655495, 0.0005158568, -0.0000010706], min: 40, max: 150 },
} as const;

/**
 * DOTS v1: total × 500 / polynomial(body weight), both in kg, unrounded. The one place this formula
 * lives. A body weight outside the formula's bounds counts as the nearest bound, as published.
 */
export function dotsScore(sex: keyof typeof DOTS, bodyWeightKg: number, totalKg: number): number {
  const { terms, min, max } = DOTS[sex];
  const weight = Math.min(max, Math.max(min, bodyWeightKg));
  return (totalKg * 500) / terms.reduceRight((sum, term) => sum * weight + term, 0);
}

export interface StrengthScore {
  score: Metric<number>;
  /** What went in, unrounded and in the athlete's unit. Null without a score. */
  inputs: { total: number; bodyWeight: number; unit: WeightUnit; weighedOn: LocalDate } | null;
}

/** Estimated total of the three lifts relative to body weight. Needs private data, so it is private too. */
export function strengthScore(source: AnalyticsSource, { timeZone }: { timeZone: TimeZone }): StrengthScore {
  const dataset = prepare(source);
  const { unit, asOf, strengthSex: sex, window } = dataset;
  const base = { method: 'dots' as const, unit: 'points', asOf };
  const missing = (code: MissingCode, message: string, input: ProvenanceInput = base): StrengthScore => ({
    score: insufficient(input, code, message),
    inputs: null,
  });
  // First, so that a caller who may not see it cannot tell what is filled in.
  if (sex === undefined) return missing('private', 'The strength score uses body weight and sex, which are not shared with this caller.');
  if (sex === null) return missing('sex_not_given', 'The formula differs by sex, and the profile does not say which one to use.');
  if (sex === 'undisclosed') return missing('sex_undisclosed', 'The formula differs by sex, and the athlete chose not to say which one to use.');

  const today = localDateInZone(asOf, timeZone);
  const to = window.to !== undefined && window.to < today ? window.to : today;
  const earliest = addDays(to, 1 - SCORE_RULES.liftDays);
  const from = window.from !== undefined && window.from > earliest ? window.from : earliest;

  const reading = dataset.bodyWeights.findLast(
    ({ measuredAt }) => compareInstants(measuredAt, asOf) <= 0 && localDateInZone(measuredAt, timeZone) <= to,
  );
  const weighedOn = reading && localDateInZone(reading.measuredAt, timeZone);
  // The window limits every input, so a weigh-in before it does not carry over.
  if (!weighedOn || (window.from !== undefined && weighedOn < window.from)) {
    const period = window.from === undefined ? '' : ` from ${window.from} through ${to}`;
    return missing('body_weight_unavailable', `No body weight is logged${period}.`);
  }
  if (weighedOn <= addDays(to, -SCORE_RULES.bodyWeightDays)) {
    return missing('stale', `The latest body weight is from ${weighedOn}. The score needs one from the last ${SCORE_RULES.bodyWeightDays} days.`);
  }

  const { total, components } = estimatedTotal(dataset, { from, to });
  const input = {
    ...base,
    sampleSize: total.sampleSize,
    sourceIds: total.sourceIds,
    exclusions: total.exclusions,
    limitations: [
      'Built from estimated maxes made on different days, not a competition total, so do not compare it with meet results.',
      `Uses estimates from ${from} through ${to} and the body weight from ${weighedOn}.`,
      'The published formula covers 40 to 210 kg for men and 40 to 150 kg for women. Outside that, the nearest limit is used.',
      'Does not adjust for age or height.',
    ],
  };
  if (total.status === 'insufficient') {
    const lifts = components.filter(({ metric }) => metric.status === 'insufficient').map(({ lift }) => lift);
    return missing('incomplete_total', `No estimated max for ${lifts.join(' or ')} from ${from} through ${to}.`, input);
  }
  const toKg = (value: number, entered: WeightUnit) => convertWeight(value, entered, 'kg');
  const value = dotsScore(sex, toKg(reading.weight.value, reading.weight.unit), toKg(total.value, unit));
  return {
    score: available(input, value, { value: roundForDisplay(value), text: `${roundForDisplay(value)} points` }),
    inputs: { total: total.value, bodyWeight: convertWeight(reading.weight.value, reading.weight.unit, unit), unit, weighedOn },
  };
}
