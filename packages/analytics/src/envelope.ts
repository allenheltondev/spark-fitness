import type { Id, Instant, LoadBasis, LocalDate } from '@spark/domain';

/** Every method and its current version. Change a formula or an inclusion rule: bump its version. */
export const METHODS = {
  'effective-observations': 'effective-observations-v1',
  'last-comparable': 'last-comparable-v1',
  'latest-performance': 'latest-performance-v1',
  'pinned-reps': 'pinned-reps-v1',
  'pinned-load': 'pinned-load-v1',
  'best-single': 'best-single-v1',
  epley: 'epley-v1',
  'lifted-record': 'lifted-record-v1',
  'projected-total': 'projected-total-v1',
  'achieved-total': 'achieved-total-v1',
  dots: 'dots-v1',
  density: 'density-v2',
  'ghost-lead': 'ghost-lead-v1',
  'ghost-benchmark': 'ghost-benchmark-v1',
  'ghost-race': 'ghost-race-v1',
  'session-exceptions': 'session-exceptions-v1',
  adherence: 'adherence-v1',
  'target-epley-inverse': 'target-epley-inverse-v2',
  'target-carry-forward': 'target-carry-forward-v2',
  trend: 'trend-v2',
  'strength-backtest': 'strength-backtest-v1',
  'strength-forecast': 'strength-forecast-v2',
  'pace-decay': 'pace-decay-v1',
  'mood-pairs': 'mood-pairs-v1',
} as const;
export type Method = keyof typeof METHODS;

/** Points back to one stored observation, or to a whole session when the set fields are null. */
export interface SourceRef {
  /** `session/result@revision` from the domain's `resultRef`, or the session ID. */
  ref: string;
  sessionId: Id;
  localDate: LocalDate;
  targetId: Id | null;
  resultId: Id | null;
  revision: number | null;
  performedAt: Instant | null;
}

export const EXCLUSION_DETAILS = {
  skipped: 'The set was skipped',
  substituted: 'A different movement was performed',
  different_box: 'Done on another box height than planned, or the height is unknown',
  unknown_target: 'The set matches no prescribed target, so its role is unknown',
  warmup: 'Warm-up set',
  assisted: 'Assisted reps',
  discomfort: 'Discomfort was reported',
  form_breakdown: 'Form broke down',
  load_unknown: 'No load was recorded',
  no_load: 'The recorded load is zero',
  basis_mismatch: 'The load basis does not match the movement',
  reps_unknown: 'No rep count was recorded',
  no_reps: 'No rep was completed',
  single: 'A single is a measured result, not an estimate',
  reps_out_of_range: 'Estimates use sets of 2 to 8 reps',
  effort_unknown: 'Effort was not rated',
  effort_below_hard: 'Effort was rated below Hard',
  body_weight_unknown: 'Body weight on that date is unknown',
  implement_count_unknown: 'The number of implements is unknown',
  assistance_exceeds_body_weight: 'Assistance exceeds body weight',
  not_finished: 'The session was not finished',
  different_work: 'The session prescribed different work from the latest one',
  different_timing: 'The session was timed by block and the latest one was not, or the other way round',
  set_time_unknown: 'No time was recorded for the set',
  set_time_unreliable: 'The set was logged within 10 seconds of the one before, so its time is not real',
  work_varied: 'The work or the prescribed rest differed from the round before',
  too_few_rounds: 'Fewer than 3 matching rounds in a row',
  mood_one_sided: 'Only one of the two mood ratings was given',
} as const;
export type ExclusionReason = keyof typeof EXCLUSION_DETAILS;

/** One reason one set was left out. A set with two problems appears twice. */
export interface Exclusion {
  reason: ExclusionReason;
  detail: string;
  source: SourceRef;
}

export type MissingCode =
  | 'unknown_exercise'
  | 'unsupported_exercise'
  | 'unknown_session'
  | 'no_observations'
  | 'no_qualifying_sets'
  | 'no_comparable'
  | 'basis_mismatch'
  | 'incomplete_total'
  | 'no_elapsed_time'
  | 'checkpoint_not_reached'
  | 'checkpoint_mismatch'
  | 'no_block_timing'
  | 'course_changed'
  | 'not_raced'
  | 'race_called_off'
  | 'no_schedule'
  | 'max_attempt'
  | 'review_required'
  | 'body_weight_unavailable'
  | 'sex_not_given'
  | 'sex_undisclosed'
  | 'equipment_unavailable'
  | 'increments_unknown'
  | 'below_minimum'
  | 'too_few_sessions'
  | 'span_too_short'
  | 'stale'
  | 'not_current'
  | 'no_clear_trend'
  | 'backtest_too_short'
  | 'not_better_than_baseline'
  | 'beyond_tested_range'
  | 'too_few_answers'
  | 'private';

export interface MissingData {
  code: MissingCode;
  message: string;
}

/** Already rounded. Render `text` as is; `value` is the number behind it, null for composite values. */
export interface Display {
  value: number | null;
  text: string;
}

export interface Provenance {
  method: Method;
  methodVersion: string;
  /** Such as `lb`, `reps`, `s` or `lb·reps/min`. Null when the value carries its own units. */
  unit: string | null;
  /** Set when `unit` is a load. A per-hand figure is one implement, never a total. */
  basis: LoadBasis | null;
  asOf: Instant;
  /** Qualifying observations considered, which can exceed the sources behind the final value. */
  sampleSize: number;
  /** The observations that determine the value. */
  sourceIds: SourceRef[];
  exclusions: Exclusion[];
  limitations: string[];
}

export type AvailableMetric<T> = Provenance & { status: 'available'; value: T; display: Display };
export type InsufficientMetric = Provenance & {
  status: 'insufficient';
  value: null;
  display: null;
  missing: MissingData;
};
/** The one result shape for the UI, API and MCP. Plain JSON with explicit nulls. */
export type Metric<T> = AvailableMetric<T> | InsufficientMetric;

export type ProvenanceInput = Pick<Provenance, 'method' | 'asOf'> & Partial<Omit<Provenance, 'methodVersion'>>;

function provenance(input: ProvenanceInput): Provenance {
  return {
    method: input.method,
    methodVersion: METHODS[input.method],
    unit: input.unit ?? null,
    basis: input.basis ?? null,
    asOf: input.asOf,
    sampleSize: input.sampleSize ?? 0,
    sourceIds: input.sourceIds ?? [],
    exclusions: input.exclusions ?? [],
    limitations: input.limitations ?? [],
  };
}

export function available<T>(input: ProvenanceInput, value: T, display: Display): AvailableMetric<T> {
  return { status: 'available', value, display, ...provenance(input) };
}

export function insufficient(input: ProvenanceInput, code: MissingCode, message: string): InsufficientMetric {
  return { status: 'insufficient', value: null, display: null, missing: { code, message }, ...provenance(input) };
}

/** A caller passed an unusable argument. `field` names it for transport error messages. */
export class AnalyticsQueryError extends RangeError {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = 'AnalyticsQueryError';
  }
}
