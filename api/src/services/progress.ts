/**
 * The Progress screen's reads. Every figure comes from `@spark/analytics` with the same input the
 * coaching tools use, so the app and MCP agree. This module only picks the scope and bounds the size.
 */
import { createHash } from 'node:crypto';
import {
  achievedTotal,
  computeRecords,
  estimatedStrengthSeries,
  exerciseAnalytics,
  exerciseHistory,
  listRecords,
  prepare,
  progressSummary,
  projectedTotal,
  trendReport,
} from '@spark/analytics';
import type {
  AnalyticsInput,
  AthleteRecord,
  DateWindow,
  ExerciseAnalytics,
  ExerciseHistory,
  ProgressSummary,
  RecordPage,
  StrengthTotal,
  TrendReport,
} from '@spark/analytics';
import { InstantSchema, localDateInZone, phaseEndDate, phaseWeekNumber } from '@spark/domain';
import type { ExerciseId, Id, Load, LocalDate } from '@spark/domain';
import { z } from 'zod';
import { invalid, NotFoundError } from '../errors';
import { ranges } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';
import { PhaseHeaderSchema, type PhaseHeader } from './planState';
import { requireProfile } from './operations';
import { explainPrivateTotals, loadAnalyticsInput, type ReadOptions } from './sessionReads';
import { boundExclusions } from './targets';

/** Newest first. A phase lasts weeks, so this is years of them. */
const MAX_PHASES = 30;
const RECENT_RECORDS = 8;
const TREND_POINTS = 12;

export interface ProgressPhase {
  id: Id;
  name: string;
  startDate: LocalDate;
  endDate: LocalDate;
  /** Today falls inside it. */
  current: boolean;
  week: number | null;
  durationWeeks: number;
}

export interface TrendPoint {
  localDate: LocalDate;
  value: number;
}

export interface ProgressOverview extends ProgressSummary {
  /** What the totals and adherence cover. Null when there is no phase. */
  phase: ProgressPhase | null;
  phases: ProgressPhase[];
  /** Records that beat an earlier result, newest first. */
  records: AthleteRecord[];
  projected: StrengthTotal | null;
  achieved: StrengthTotal | null;
  /** Recent estimated strength of each exercise that has one, oldest first, for sparklines. */
  trends: { exercise: ExerciseId; points: TrendPoint[] }[];
}

export interface ExerciseProgressDetail extends ExerciseAnalytics {
  phases: ProgressPhase[];
  /** Null covers all history. */
  window: DateWindow | null;
}

export interface ProgressScope {
  phaseId?: Id | undefined;
}

export interface ExerciseProgressQuery extends ProgressScope {
  exercise: ExerciseId;
  pinReps?: number | undefined;
  pinLoad?: Load | undefined;
  from?: LocalDate | undefined;
  to?: LocalDate | undefined;
}

/** One period for a question: a phase or dates, not both. */
function resolveWindow(
  { phaseId, from, to }: Pick<ExerciseProgressQuery, 'phaseId' | 'from' | 'to'>,
  phases: ProgressPhase[],
): DateWindow | null {
  if (phaseId === undefined) return from || to ? { from, to } : null;
  const phase = findPhase(phases, phaseId);
  return { from: phase.startDate, to: phase.endDate };
}

function checkWindow({ phaseId, from, to }: Pick<ExerciseProgressQuery, 'phaseId' | 'from' | 'to'>): void {
  if (phaseId !== undefined && (from !== undefined || to !== undefined)) {
    throw invalid('phaseId', 'which_window', 'Name a phase or dates, not both', 'Send phaseId alone, or from and to');
  }
  if (from && to && to < from) throw invalid('to', 'date_range', 'The range ends before it starts', 'Use a date on or after `from`');
}

async function loadPhases(store: TenantStore, today: LocalDate): Promise<{ headers: PhaseHeader[]; phases: ProgressPhase[] }> {
  const headers = (await store.readAll(ranges.phases(), PhaseHeaderSchema))
    .map(({ data }) => data)
    .sort((a, b) => (a.startDate < b.startDate ? 1 : a.startDate > b.startDate ? -1 : a.id < b.id ? -1 : 1))
    .slice(0, MAX_PHASES);
  const phases = headers.map((header): ProgressPhase => {
    const { id, name, startDate, durationWeeks } = header;
    const endDate = phaseEndDate(header);
    const current = startDate <= today && today <= endDate;
    const week = phaseWeekNumber(header, today) ?? null;
    return { id, name, startDate, endDate, current, week, durationWeeks };
  });
  return { headers, phases };
}

async function load(store: TenantStore, now: Date, options: ReadOptions) {
  const [input, { timeZone }] = await Promise.all([loadAnalyticsInput(store, now, options), requireProfile(store)]);
  const today = localDateInZone(now, timeZone);
  return { input, timeZone, today, ...(await loadPhases(store, today)) };
}

function findPhase(phases: ProgressPhase[], phaseId: Id): ProgressPhase {
  const phase = phases.find(({ id }) => id === phaseId);
  if (!phase) throw new NotFoundError('Unknown phase');
  return phase;
}

/** The named phase, else the current one, else the latest that has started. */
export async function getProgressOverview(
  store: TenantStore,
  scope: ProgressScope,
  now: Date,
  options: ReadOptions = {},
): Promise<ProgressOverview> {
  const { input, timeZone, today, headers, phases } = await load(store, now, options);
  const phase =
    scope.phaseId === undefined
      ? (phases.find(({ current }) => current) ?? phases.find(({ startDate }) => startDate <= today) ?? null)
      : findPhase(phases, scope.phaseId);
  const header = headers.find(({ id }) => id === phase?.id);
  const data = prepare(input);
  const summary = progressSummary(data, { timeZone, phases: header ? [header] : [] });
  const records = computeRecords(data)
    .filter(({ previous }) => previous !== null)
    .sort(compareRecency)
    .slice(0, RECENT_RECORDS);
  return bound(
    {
      ...summary,
      phase,
      phases,
      records,
      projected: header ? projectedTotal(data, { phase: header }) : null,
      achieved: phase ? achievedTotal(data, { window: { from: phase.startDate, to: phase.endDate } }) : null,
      trends: summary.exercises.flatMap(({ exercise }) => {
        if (!exercise.supportsEstimate) return [];
        const series = estimatedStrengthSeries(data, { exercise: exercise.id });
        const points = series.value?.points.slice(-TREND_POINTS).map(({ localDate, value }) => ({ localDate, value }));
        return points ? [{ exercise: exercise.id, points }] : [];
      }),
    },
    options,
  );
}

const performedAt = ({ metric }: AthleteRecord) => metric.sourceIds[0]?.performedAt ?? '';
const compareRecency = (a: AthleteRecord, b: AthleteRecord) =>
  performedAt(a) < performedAt(b) ? 1 : performedAt(a) > performedAt(b) ? -1 : a.id < b.id ? -1 : 1;

/** `exerciseAnalytics` for all history, a phase's dates, or an explicit window. */
export async function getExerciseProgress(
  store: TenantStore,
  query: ExerciseProgressQuery,
  now: Date,
  options: ReadOptions = {},
): Promise<ExerciseProgressDetail> {
  const { exercise, pinReps, pinLoad } = query;
  checkWindow(query);
  const { input, phases } = await load(store, now, options);
  const window = resolveWindow(query, phases);
  const scoped: AnalyticsInput = { ...input, ...(window && { window }) };
  return bound({ ...exerciseAnalytics(scoped, { exercise, pinReps, pinLoad }), phases, window }, options);
}

export interface TrendsQuery extends ProgressScope {
  /** Adds strength, density and pace of one exercise. */
  exercise?: ExerciseId | undefined;
  from?: LocalDate | undefined;
  to?: LocalDate | undefined;
}

/** `trendReport` for the 12 weeks to today, or within a phase or dates. Every transport returns it as is. Mood needs `sensitive`. */
export async function getTrends(store: TenantStore, query: TrendsQuery, now: Date, options: ReadOptions = {}): Promise<TrendReport> {
  checkWindow(query);
  const { input, phases } = await load(store, now, options);
  const window = resolveWindow(query, phases);
  return bound(trendReport({ ...input, ...(window && { window }) }, { exercise: query.exercise, mood: options.sensitive === true }), options);
}

export interface ProgressPageRequest {
  /** The verified subject. A cursor works only for it. */
  subject: string;
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface ExerciseHistoryRequest extends ProgressPageRequest {
  exercise: ExerciseId;
  order?: 'asc' | 'desc' | undefined;
}

export async function getProgressHistory(
  store: TenantStore,
  { subject, exercise, order = 'desc', limit = 10, cursor }: ExerciseHistoryRequest,
  now: Date,
  options: ReadOptions = {},
): Promise<ExerciseHistory> {
  checkLimit(limit, 50);
  const page = openCursor([subject, 'history', exercise, order], cursor, now);
  const input = await loadAnalyticsInput(store, new Date(page.asOf), options);
  const result = exerciseHistory(input, { exercise, order, limit, cursor: page.after });
  return bound({ ...result, nextCursor: page.next(result.nextCursor) }, options);
}

export async function getProgressRecords(
  store: TenantStore,
  { subject, exercise, limit = 25, cursor }: ProgressPageRequest & { exercise?: ExerciseId | undefined },
  now: Date,
  options: ReadOptions = {},
): Promise<RecordPage> {
  checkLimit(limit, 100);
  const page = openCursor([subject, 'records', exercise ?? null], cursor, now);
  const input = await loadAnalyticsInput(store, new Date(page.asOf), options);
  const result = listRecords(input, { exercise, limit, cursor: page.after });
  return bound({ ...result, nextCursor: page.next(result.nextCursor) }, options);
}

function checkLimit(limit: number, max: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw invalid('limit', 'invalid_value', `limit must be from 1 to ${max}`, 'Use a smaller page');
  }
}

const CursorSchema = z.strictObject({ q: z.string(), at: InstantSchema, k: z.string().min(1) });

/** Like the store's cursors: a position and a digest of athlete and query. Also keeps the first page's `asOf`. */
function openCursor(scope: readonly unknown[], cursor: string | undefined, now: Date) {
  const q = createHash('sha256').update(JSON.stringify(scope)).digest('base64url');
  const position = cursor === undefined ? undefined : readCursor(cursor);
  if (cursor !== undefined && (position?.q !== q || position.at > now.toISOString())) {
    throw invalid('cursor', 'cursor', 'The cursor does not belong to this query', 'Start again without a cursor');
  }
  const asOf = position?.at ?? now.toISOString();
  return {
    asOf,
    after: position?.k,
    next: (k: string | null) => (k ? Buffer.from(JSON.stringify({ q, at: asOf, k })).toString('base64url') : null),
  };
}

function readCursor(cursor: string) {
  try {
    return CursorSchema.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString())).data;
  } catch {
    return undefined;
  }
}

/** Private totals are explained, and each metric keeps only its newest exclusions and says how many it dropped. */
function bound<T>(result: T, options: ReadOptions): T {
  return boundExclusions(explainPrivateTotals(result, options));
}
