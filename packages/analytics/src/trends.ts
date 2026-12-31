import { addDays, boxHeightCm, comparabilityKey, daysBetween, formatWeight, localDateInZone, roundForDisplay, setRole } from '@spark/domain';
import type { Exercise, ExerciseId, Id, Instant, LocalDate, WeightUnit } from '@spark/domain';
import type { AnalyticsSource, Dataset, DatasetSession, Observation } from './dataset';
import { findExercise, inWindow, prepare, restrict } from './dataset';
import { available, EXCLUSION_DETAILS, insufficient } from './envelope';
import type { Display, Exclusion, ExclusionReason, Metric, MissingCode, ProvenanceInput, SourceRef } from './envelope';
import type { ExerciseSummary } from './history';
import { summarizeExercise } from './history';
import { blockSpan, densityUnit, sessionDensity } from './pace';
import { exclude, explainEmpty, scopeLimitations } from './select';
import type { Series } from './series';
import { formatCount, unknownExercise } from './series';
import { estimatedStrengthSeries } from './strength';
import { sessionRef } from './summary';
import { moodSummary } from './trendsMood';
import type { MoodSummary } from './trendsMood';
import { longestRun, paceDecay } from './trendsPace';
import { backtestLine, countPairs, fitLine, mean, median, orderByChance, shortfall, TREND_RULES } from './trendsStats';
import type { Observed, PairCounts, Shortfall } from './trendsStats';

export type { MoodSummary } from './trendsMood';
export type { PairCounts } from './trendsStats';

export interface Trend {
  /** `none` means the sessions do not show a clear change, which is not proof that nothing changed. */
  direction: 'up' | 'down' | 'none';
  /** In the metric's unit. Null without a clear direction, so that noise is never quoted as a rate. */
  perWeek: number | null;
  from: LocalDate;
  to: LocalDate;
  sessions: number;
  /** Pairs of sessions in which the later one was higher, lower or equal. */
  pairs: PairCounts;
}

export interface TrendPoint {
  sessionId: Id;
  localDate: LocalDate;
  value: number;
  display: Display;
  /** Sets behind the value. */
  targetIds: Id[];
  /** A set had discomfort or a form breakdown. Shown, but not used in the trend. */
  flagged: boolean;
}

export interface TrendSeries {
  /** Oldest first, at most one per session. */
  points: TrendPoint[];
  /** Sessions with the movement but no comparable value. Draw a break, never a zero. */
  gaps: { sessionId: Id; localDate: LocalDate; reason: 'no_value' | 'different_work' | 'different_timing' }[];
}

/** Average miss of each method on the same held-back sessions, in the metric's unit. */
export interface Backtest {
  misses: Record<'trend' | 'carryForward' | 'recentAverage', { value: number; display: Display }>;
  largestTrendMiss: { value: number; display: Display };
  /** The trend line did clearly better than both baselines. Only then is there a forecast. */
  beatsBaselines: boolean;
  /** Days between a held-back session and the one before it, at most. Nothing further ahead was tested. */
  longestGapDays: number;
  /** Oldest first. Each prediction used only sessions from earlier dates. */
  holdouts: { sessionId: Id; localDate: LocalDate; actual: number; trend: number; carryForward: number; recentAverage: number }[];
}

export interface Forecast {
  /** When the next session would be, at the usual interval. */
  date: LocalDate;
  estimate: number;
  /** Average and largest miss of the same method in the backtest. */
  averageMiss: Display;
  largestMiss: Display;
  testedOn: number;
}

export interface StrengthTrend {
  trend: Metric<Trend>;
  backtest: Metric<Backtest>;
  forecast: Metric<Forecast>;
}

export interface MeasuredTrend {
  series: Metric<TrendSeries>;
  trend: Metric<Trend>;
}

export interface ExerciseTrends {
  /** Null when the exercise is not in the catalog. */
  exercise: ExerciseSummary | null;
  /** From estimated maxes, never from lifted ones. */
  strength: StrengthTrend;
  density: MeasuredTrend;
  pace: MeasuredTrend;
}

export interface TrendReport {
  asOf: Instant;
  period: { from: LocalDate; to: LocalDate };
  /** Every trained lift that supports an estimate, by name. */
  lifts: { exercise: ExerciseSummary; trend: Metric<Trend> }[];
  /** Null unless one exercise was asked for. */
  exercise: ExerciseTrends | null;
  mood: Metric<MoodSummary>;
}

export interface TrendQuery {
  exercise?: ExerciseId | undefined;
  /** Whether the caller may see mood. */
  mood: boolean;
}

/** `get_trends`. Covers the 12 weeks up to today, or up to the end of `window`. */
export function trendReport(source: AnalyticsSource, query: TrendQuery): TrendReport {
  const scope = scopeOf(prepare(source));
  const { all, recent, period } = scope;
  const lifts = [...all.exercises.values()].filter(
    ({ id, strengthLift }) => strengthLift && all.sessions.some(({ observations }) => observations.some((o) => o.performed && o.exercise?.id === id)),
  );
  return {
    asOf: all.asOf,
    period,
    lifts: lifts
      .map((exercise) => ({ exercise: summarizeExercise(exercise), trend: strengthTrend(scope, exercise.id).trend }))
      .sort((a, b) => (a.exercise.name < b.exercise.name ? -1 : 1)),
    exercise: query.exercise === undefined ? null : exerciseTrends(scope, query.exercise),
    mood: moodSummary(recent, { shared: query.mood }),
  };
}

interface Scope {
  /** Everything in the chosen dates. Only the backtest looks this far back. */
  all: Dataset;
  /** Sessions within `period`. */
  recent: Dataset;
  period: { from: LocalDate; to: LocalDate };
  /** The period ends today, so a forecast makes sense. */
  current: boolean;
}

function scopeOf(all: Dataset): Scope {
  const zone = all.allSessions.at(-1)?.session.timeZone;
  const today = zone ? localDateInZone(all.asOf, zone) : all.asOf.slice(0, 10);
  const { from: earliest, to: latest } = all.window;
  const to = latest !== undefined && latest < today ? latest : today;
  const start = addDays(to, 1 - TREND_RULES.days);
  const from = earliest !== undefined && earliest > start ? earliest : start;
  return { all, period: { from, to }, current: to === today, recent: restrict(all, ({ localDate }) => inWindow(localDate, { from, to })) };
}

function exerciseTrends(scope: Scope, id: ExerciseId): ExerciseTrends {
  const { recent } = scope;
  const exercise = findExercise(recent, id);
  const missing = (method: 'density' | 'pace-decay'): MeasuredTrend => ({
    series: unknownExercise(method, recent, id),
    trend: unknownExercise('trend', recent, id),
  });
  return {
    exercise: exercise ? summarizeExercise(exercise) : null,
    strength: strengthTrend(scope, id),
    density: exercise ? densityTrend(scope, exercise) : missing('density'),
    pace: exercise ? paceTrend(scope, exercise) : missing('pace-decay'),
  };
}

// Trend estimates

interface Measure {
  /** What one point is, such as `estimated max`. */
  what: string;
  minChange: (points: readonly Observed[]) => number;
  describe: (direction: 'up' | 'down', perWeek: string) => string;
}

const relativeChange = (points: readonly Observed[]) => Math.abs(median(points.map(({ value }) => value))) * TREND_RULES.minChange;
const rate = (value: number, unit: string) => {
  const rounded = roundForDisplay(Math.abs(value));
  return rounded === 0 ? `less than 0.1 ${unit}` : `about ${rounded} ${unit}`;
};
const upOrDown = (direction: 'up' | 'down', perWeek: string) => `${direction === 'up' ? 'Up' : 'Down'} ${perWeek} a week`;

const SHORTFALLS: Record<Shortfall, string> = {
  too_few_sessions: `at least ${TREND_RULES.minSessions} of them`,
  span_too_short: `at least ${TREND_RULES.minSpanDays} days between the first and the last`,
  stale: `one from the last ${TREND_RULES.maxAgeDays} days`,
};
const RULE_LIMITATIONS = [
  'A clear trend means the order of the sessions is hard to explain by chance. It does not say why, or that it will go on.',
  'Good and bad weeks tend to come in runs, and a long run can still look like a trend. The rule is strict to make that rarer, so it also misses slow or recent changes.',
];

function trendOf(points: readonly Observed[], input: ProvenanceInput, period: Scope['period'], measure: Measure): Metric<Trend> {
  const problem = shortfall(points, period.to);
  if (problem) {
    const have = `${formatCount(points.length, 'session')} in this period ${points.length === 1 ? 'has' : 'have'} ${measure.what}`;
    return insufficient(input, problem, `${have}. A trend needs ${SHORTFALLS[problem]}.`);
  }
  const [from, to] = [points[0]!.localDate, points.at(-1)!.localDate];
  const { perDay } = fitLine(points);
  const pairs = countPairs(points);
  const clear =
    orderByChance(points.length, pairs) <= TREND_RULES.significance &&
    Math.sign(perDay) === Math.sign(pairs.higher - pairs.lower) &&
    Math.abs(perDay) * daysBetween(from, to) >= measure.minChange(points);
  const direction = !clear ? 'none' : perDay > 0 ? 'up' : 'down';
  const perWeek = clear ? perDay * 7 : null;
  const over = `over ${formatCount(points.length, 'session')}`;
  return available(input, { direction, perWeek, from, to, sessions: points.length, pairs }, {
    value: perWeek === null ? null : roundForDisplay(perWeek),
    text: direction === 'none' || perWeek === null ? `No clear change ${over}` : `${measure.describe(direction, rate(perWeek, input.unit ?? ''))} ${over}`,
  });
}

// Strength

const inPeriod = (exclusions: readonly Exclusion[], period: Scope['period']) =>
  exclusions.filter(({ source }) => inWindow(source.localDate, period));

const weight = (value: number, unit: WeightUnit) => ({ value, display: { value: roundForDisplay(value), text: formatWeight({ value, unit }) } });

function strengthTrend({ all, period, current }: Scope, id: ExerciseId): StrengthTrend {
  const series: Metric<Series> = estimatedStrengthSeries(all, { exercise: id });
  const { unit } = all;
  const base = { unit, basis: 'total' as const, asOf: all.asOf };
  if (series.status === 'insufficient' && (series.missing.code === 'unknown_exercise' || series.missing.code === 'unsupported_exercise')) {
    const { code, message } = series.missing;
    return {
      trend: insufficient({ ...base, method: 'trend' }, code, message),
      backtest: insufficient({ ...base, method: 'strength-backtest' }, code, message),
      forecast: insufficient({ ...base, method: 'strength-forecast' }, code, message),
    };
  }
  const points = series.value?.points ?? [];
  const recent = points.filter(({ localDate }) => inWindow(localDate, period));
  const input = {
    ...base,
    sampleSize: recent.length,
    sourceIds: recent.map(({ source }) => source),
    exclusions: inPeriod(series.exclusions, period),
    limitations: [...series.limitations, ...RULE_LIMITATIONS],
  };
  const trend = trendOf(recent, { ...input, method: 'trend' }, period, {
    what: 'an estimated max',
    minChange: relativeChange,
    describe: (direction, perWeek) => `Estimated max ${upOrDown(direction, perWeek).toLowerCase()}`,
  });
  const backtest = strengthBacktest(points, { ...base, method: 'strength-backtest', limitations: series.limitations }, unit);
  return { trend, backtest, forecast: strengthForecast(recent, { ...input, method: 'strength-forecast' }, { trend, backtest, period, current, unit }) };
}

function strengthBacktest(points: Series['points'], base: ProvenanceInput, unit: WeightUnit): Metric<Backtest> {
  const held = backtestLine(points);
  const input = {
    ...base,
    sampleSize: held.length,
    sourceIds: held.map(({ point }) => point.source),
    limitations: [
      ...(base.limitations ?? []),
      'Each session was predicted from earlier dates only. Later corrections to those sets are included.',
      'Tests one session ahead, for this movement and this athlete only.',
    ],
  };
  if (held.length < TREND_RULES.minHoldouts) {
    return insufficient(
      input,
      'backtest_too_short',
      `${formatCount(held.length, 'session')} could be predicted from enough earlier ones. A fair test needs ${TREND_RULES.minHoldouts}.`,
    );
  }
  const miss = (method: 'trend' | 'carryForward' | 'recentAverage') => mean(held.map((h) => Math.abs(h[method] - h.point.value)));
  const [trend, carryForward, recentAverage] = [miss('trend'), miss('carryForward'), miss('recentAverage')];
  const beatsBaselines = trend < TREND_RULES.maxErrorRatio * Math.min(carryForward, recentAverage);
  const value: Backtest = {
    misses: { trend: weight(trend, unit), carryForward: weight(carryForward, unit), recentAverage: weight(recentAverage, unit) },
    largestTrendMiss: weight(Math.max(...held.map((h) => Math.abs(h.trend - h.point.value))), unit),
    beatsBaselines,
    longestGapDays: Math.max(...held.map(({ daysAhead }) => daysAhead)),
    holdouts: held.map(({ point, trend, carryForward, recentAverage }) => ({
      sessionId: point.sessionId,
      localDate: point.localDate,
      actual: point.value,
      trend,
      carryForward,
      recentAverage,
    })),
  };
  const { misses } = value;
  return available(input, value, {
    value: misses.trend.display.value,
    text: `Over ${formatCount(held.length, 'past session')} the trend line missed by ${misses.trend.display.text} on average, repeating the last result by ${misses.carryForward.display.text}, and the average of the last ${TREND_RULES.averageOf} by ${misses.recentAverage.display.text}`,
  });
}

function strengthForecast(
  recent: readonly Observed[],
  base: ProvenanceInput,
  { trend, backtest, period, current, unit }: Pick<StrengthTrend, 'trend' | 'backtest'> & Pick<Scope, 'period' | 'current'> & { unit: WeightUnit },
): Metric<Forecast> {
  const input = {
    ...base,
    limitations: [
      ...(base.limitations ?? []),
      'A forecast of an estimated max, not a lift to attempt.',
      'Spark has not tested how often forecasts come true, so it gives no probability.',
    ],
  };
  const withheld = (code: MissingCode, message: string) => insufficient(input, code, message);
  if (!current) return withheld('not_current', 'These dates have passed. A forecast needs dates that include today.');
  if (trend.status === 'insufficient') return withheld(trend.missing.code, trend.missing.message);
  if (trend.value.direction === 'none') return withheld('no_clear_trend', 'Without a clear trend, the last result is the best guide.');
  if (backtest.status === 'insufficient') return withheld(backtest.missing.code, backtest.missing.message);
  if (!backtest.value.beatsBaselines) {
    return withheld('not_better_than_baseline', 'On past sessions the trend line was not clearly better than a simple guess from recent results, so there is no forecast.');
  }
  const dates = [...new Set(recent.map(({ localDate }) => localDate))];
  const last = dates.at(-1)!;
  const usual = Math.round(median(dates.slice(1).map((date, i) => daysBetween(dates[i]!, date))));
  const next = addDays(last, usual);
  const date = next < period.to ? period.to : next;
  if (daysBetween(last, date) > backtest.value.longestGapDays) {
    return withheld('beyond_tested_range', 'The last session is further back than any forecast that was tested. Log one more session first.');
  }
  const estimate = weight(fitLine(recent).at(date), unit);
  return available(
    input,
    {
      date,
      estimate: estimate.value,
      averageMiss: backtest.value.misses.trend.display,
      largestMiss: backtest.value.largestTrendMiss.display,
      testedOn: backtest.value.holdouts.length,
    },
    { value: estimate.display.value, text: `About ${estimate.display.text}` },
  );
}

// Density and pace

interface Candidate {
  side: DatasetSession;
  /** Sessions with another shape or timing are not compared. */
  shape: string;
  timing: 'blocks' | 'session';
  value: number;
  display: Display;
  sources: SourceRef[];
}

const FLAG_REASONS = { discomfort: 'discomfort', 'form-breakdown': 'form_breakdown' } as const;

/** Finished sessions with the movement, measured and compared with the latest one that has a value. */
function measuredTrend(
  { recent, period }: Scope,
  exercise: Exercise,
  spec: {
    method: 'density' | 'pace-decay';
    unit: string;
    what: string;
    limitations: string[];
    measure: (side: DatasetSession) => { candidate: Candidate | null; exclusions: Exclusion[]; limitations?: string[] };
    trend: Measure;
  },
): MeasuredTrend {
  const key = comparabilityKey(exercise);
  const exclusions: Exclusion[] = [];
  const limitations = new Set(spec.limitations);
  const setsOf = (side: DatasetSession) =>
    side.observations.filter((o) => o.performed && o.key === key && o.step && setRole(o.step.target) !== 'warmup');
  const wholeSession = (side: DatasetSession, reason: ExclusionReason): Exclusion => ({
    reason,
    detail: EXCLUSION_DETAILS[reason],
    source: sessionRef(side.session),
  });

  const measured = recent.sessions
    .filter((side) => setsOf(side).length > 0)
    .map((side) => {
      if (side.status !== 'completed') {
        // Still under way is pending, not left out.
        if (side.status === 'abandoned') exclusions.push(wholeSession(side, 'not_finished'));
        return { side, candidate: null };
      }
      const { candidate, exclusions: left, limitations: extra = [] } = spec.measure(side);
      exclusions.push(...left);
      for (const text of extra) limitations.add(text);
      return { side, candidate };
    });
  const reference = measured.findLast(({ candidate }) => candidate)?.candidate;

  const value: TrendSeries = { points: [], gaps: [] };
  const used: SourceRef[] = [];
  const unflagged: { point: TrendPoint; sources: SourceRef[] }[] = [];
  const flags: Exclusion[] = [];
  for (const { side, candidate } of measured) {
    const { id: sessionId, localDate } = side.session;
    const differs =
      candidate?.timing !== reference?.timing ? 'different_timing' : candidate?.shape !== reference?.shape ? 'different_work' : null;
    if (!candidate || differs) {
      if (candidate && differs) exclusions.push(wholeSession(side, differs));
      if (side.status !== 'active') value.gaps.push({ sessionId, localDate, reason: candidate && differs ? differs : 'no_value' });
      continue;
    }
    const flagged = setsOf(side).flatMap((set: Observation) =>
      (['discomfort', 'form-breakdown'] as const).filter((flag) => set.result.flags?.includes(flag)).map((flag) => exclude(FLAG_REASONS[flag], set)),
    );
    const point: TrendPoint = {
      sessionId,
      localDate,
      value: candidate.value,
      display: candidate.display,
      targetIds: candidate.sources.flatMap(({ targetId }) => targetId ?? []),
      flagged: flagged.length > 0,
    };
    value.points.push(point);
    used.push(...candidate.sources);
    if (point.flagged) flags.push(...flagged);
    else unflagged.push({ point, sources: candidate.sources });
  }

  const flaggedCount = value.points.length - unflagged.length;
  const shared = { unit: spec.unit, asOf: recent.asOf };
  const seriesInput = {
    ...shared,
    method: spec.method,
    sampleSize: used.length,
    sourceIds: used,
    exclusions,
    limitations: [
      ...limitations,
      ...(flaggedCount > 0 ? [`Includes ${formatCount(flaggedCount, 'session')} with discomfort or form breakdown, which the trend leaves out.`] : []),
    ],
  };
  const latest = value.points.at(-1);
  const series: Metric<TrendSeries> = latest
    ? available(seriesInput, value, {
        value: latest.display.value,
        text: `Latest ${latest.display.text} on ${latest.localDate}, ${formatCount(value.points.length, 'session')}`,
      })
    : insufficient(seriesInput, 'no_qualifying_sets', explainEmpty(exercise, spec.what, exclusions));
  const trend = trendOf(
    unflagged.map(({ point }) => point),
    {
      ...shared,
      method: 'trend',
      sampleSize: unflagged.length,
      sourceIds: unflagged.flatMap(({ sources }) => sources),
      exclusions: [...exclusions, ...flags],
      limitations: [...limitations, ...RULE_LIMITATIONS],
    },
    period,
    spec.trend,
  );
  return { series, trend };
}

const scopeNotes = (dataset: Dataset, exercise: Exercise) =>
  scopeLimitations(dataset, exercise).filter((text) => !text.startsWith('Loads are'));

function densityTrend(scope: Scope, exercise: Exercise): MeasuredTrend {
  const { recent } = scope;
  return measuredTrend(scope, exercise, {
    method: 'density',
    unit: densityUnit(recent.unit),
    what: 'finished session with a loaded working set',
    limitations: [
      'Only sessions timed the same way and with the same movements, set counts, box heights and round interval in that time as the latest one are compared. Reps and loads may differ.',
      ...scopeNotes(recent, exercise),
    ],
    measure: (side) => {
      const metric = sessionDensity(recent, { sessionId: side.session.id, exercise: exercise.id });
      const sets = new Set(metric.sourceIds.map(({ targetId }) => targetId));
      const blocks = new Set(side.steps.filter(({ targetId }) => sets.has(targetId)).map(({ blockId }) => blockId));
      // As in `sessionDensity`: without a time for every block, it divides by the whole session.
      const timing = [...blocks].every((blockId) => blockSpan(side, blockId)) ? 'blocks' : 'session';
      const steps = timing === 'blocks' ? side.steps.filter(({ blockId }) => blocks.has(blockId)) : side.steps;
      const shape = JSON.stringify(
        steps.map((step) => {
          const box = side.observations.find((o) => o.step === step)?.result.boxHeight;
          return [step.target.exercise, setRole(step.target), step.intervalSeconds, box && Math.round(boxHeightCm(box))];
        }),
      );
      return {
        candidate: metric.status === 'available' ? { side, shape, timing, value: metric.value, display: metric.display, sources: metric.sourceIds } : null,
        exclusions: metric.exclusions,
        limitations: metric.limitations,
      };
    },
    trend: { what: 'a comparable density', minChange: relativeChange, describe: upOrDown },
  });
}

function paceDisplay(value: number): Display {
  const whole = Math.round(Math.abs(value));
  if (whole === 0) return { value: 0, text: 'Even' };
  return { value: value > 0 ? whole : -whole, text: `${whole}% ${value > 0 ? 'slower' : 'faster'}` };
}

function paceTrend(scope: Scope, exercise: Exercise): MeasuredTrend {
  return measuredTrend(scope, exercise, {
    method: 'pace-decay',
    unit: '%',
    what: `finished session with ${TREND_RULES.minRounds} matching, timed rounds`,
    limitations: [
      'A round runs from logging one set to logging the next, so it includes rest and any delay in logging.',
      'Only sessions with the same reps, rounds and prescribed rest as the latest one are compared. Loads may differ.',
      ...scopeNotes(scope.recent, exercise),
    ],
    measure: (side) => {
      const { run, exclusions } = longestRun(side, exercise);
      if (!run) {
        const source = sessionRef(side.session);
        return { candidate: null, exclusions: [...exclusions, { reason: 'too_few_rounds', detail: EXCLUSION_DETAILS.too_few_rounds, source }] };
      }
      const value = paceDecay(run.cycles);
      return {
        candidate: { side, shape: run.shape, timing: 'blocks', value, display: paceDisplay(value), sources: run.sets.map(({ source }) => source) },
        exclusions,
      };
    },
    trend: {
      what: 'a comparable pace',
      minChange: () => TREND_RULES.minPacePoints,
      describe: (direction, perWeek) => `Slowing ${direction === 'up' ? 'more' : 'less'}, by ${perWeek.replace('%', 'points')} a week`,
    },
  });
}
