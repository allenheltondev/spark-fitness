import {
  compareInstants,
  compareWeights,
  comparabilityKey,
  convertWeight,
  formatBoxHeight,
  formatLoad,
  formatWeight,
  isBallSlam,
  isSameBox,
  loadedImplement,
  roundDownToIncrement,
  roundForDisplay,
  setRole,
  slamRatingUnknown,
} from '@spark/domain';
import type {
  BoxHeight,
  Effort,
  EquipmentItem,
  Exercise,
  Id,
  Load,
  LocalDate,
  ResultFlag,
  TargetRequest,
  Weight,
  WeightUnit,
  WorkoutStep,
} from '@spark/domain';
import type { AnalyticsSource, Dataset, DatasetSession, Observation } from './dataset';
import { findExercise, prepare } from './dataset';
import { AnalyticsQueryError, available, insufficient } from './envelope';
import type { Display, Exclusion, Method, Metric, MissingCode, SourceRef } from './envelope';
import { compareLoads, formatReps, toPerformance } from './performance';
import type { Performance } from './performance';
import { explainEmpty, recordRule, scopeLimitations, select } from './select';
import { basisOf, loadDisplay, unknownExercise } from './series';
import { epleyFactor, rankEstimates } from './strength';

// --- Product rules, version 1. README.md explains each one. A change needs a new method version. ---

/** Reps left in reserve at each effort cap. Lower caps are too vague to turn into a load. */
export const RPE_RESERVE: ReadonlyMap<number, number> = new Map([
  [10, 0],
  [9.5, 0.5],
  [9, 1],
  [8.5, 1.5],
  [8, 2],
  [7.5, 2.5],
  [7, 3],
  [6.5, 3.5],
  [6, 4],
  [5.5, 4.5],
  [5, 5],
]);

export const TARGET_RULES = {
  /** Largest reserve in `RPE_RESERVE`. */
  maxReserve: 5,
  /** Reps plus reserve. Under 2 is an attempt at a max. Over 12, a set of 2 to 8 reps says too little. */
  effectiveReps: { min: 2, max: 12 },
  /** Taken off for each set after the first, up to the limit. */
  perExtraSet: 0.025,
  maxSetReduction: 0.1,
  /** Prescribed reps this close count as the same kind of work. */
  comparableReps: 2,
  /** Taken off the lowest missed load, by how many reps the set fell short. */
  missStep: { small: 0.05, large: 0.1, largeShortfall: 3 },
  /** Taken off a completed load whose effort left less in reserve than is now asked for. */
  effortStep: 0.05,
  /** Misses and flags this recent need a review. */
  recentDays: 28,
  /** Older evidence than this is stale: it is flagged, and `staleReduction` comes off the load. */
  staleDays: 42,
  staleReduction: 0.1,
} as const;

/** The most a rating can have left in reserve. Used only to lower a load, never to raise one. */
const EFFORT_RESERVE: Record<Effort, number> = { maxed: 0, hard: 2, solid: 4, easy: Infinity };

// --- Types ------------------------------------------------------------------------------------

export type TargetFlagCode =
  | 'recent_miss'
  | 'discomfort'
  | 'form_breakdown'
  | 'assisted'
  | 'stale_evidence'
  | 'below_bodyweight'
  | 'effort_above_target'
  | 'effort_not_modeled'
  | 'shorter_rest'
  | 'increments_unknown'
  | 'slam_rating_unknown'
  | 'effort_unknown'
  | 'unlogged_sets';

export interface TargetFlag {
  code: TargetFlagCode;
  /** Resolve a warning with the athlete before using the load. */
  severity: 'warning' | 'info';
  message: string;
  sources: SourceRef[];
}

/** One line of the working. `load` is the result after it, unrounded and in the candidate's unit. */
export interface TargetStep {
  code: 'estimate' | 'last_completed' | 'last_missed' | 'reserve' | 'extra_sets' | 'effort' | 'stale_evidence' | 'miss_cap' | 'flag_cap' | 'estimate_cap' | 'increment';
  detail: string;
  load: number;
  display: string;
}

export interface TargetScheme {
  sets: number;
  reps: number;
  restSeconds: number;
  /** Null when the caller gave the reserve itself. */
  targetRpe: number | null;
  /** The modeled reserve. Null when the effort cap is too low to model. */
  repsInReserve: number | null;
  /** The box the evidence is limited to. Null when none was named. */
  boxHeight: BoxHeight | null;
}

/** The last session with similar work: all of its sets, not only the best one. */
export interface TargetComparison {
  sessionId: Id;
  localDate: LocalDate;
  sets: { planned: number; completed: number; missed: number; skipped: number; /** Unknown, not missed. */ unlogged: number };
  /** Every planned set was performed for its full reps, clean. */
  completedAll: boolean;
  /** Shortest prescribed rest between two of these sets. Null for one set. */
  restSeconds: number | null;
  rest: 'same' | 'shorter' | 'longer' | null;
  performances: { plannedReps: number; performance: Performance; source: SourceRef }[];
}

export interface TargetCandidate {
  exercise: TargetRequest['exercise'];
  scheme: TargetScheme;
  /** `method` says whether this inverts an estimate or falls back to the last completed load. */
  candidate: Metric<number>;
  /** How the load came about, in order. The last step rounds down. Empty without a candidate. */
  steps: TargetStep[];
  /** The load in the implement's own unit, as picked up. Null without a candidate. */
  implementLoad: Weight | null;
  /** The estimate behind the load. Null for a fallback. */
  estimate: { value: number; display: string; localDate: LocalDate; ageDays: number; source: SourceRef } | null;
  comparison: TargetComparison | null;
  flags: TargetFlag[];
  /** True when any flag is a warning. */
  needsReview: boolean;
}

export interface TargetOptions {
  /** From the profile. Undefined when the athlete has not listed any. */
  equipment?: readonly EquipmentItem[] | undefined;
}

// --- Comparable work --------------------------------------------------------------------------

/** Prescribed rest from each of these steps to the next one, whatever is done in between. Shortest wins. */
export function shortestRest(steps: readonly WorkoutStep[], sets: readonly WorkoutStep[]): number | null {
  const gaps = sets.slice(1).map((next, i) => {
    const from = sets[i]!.index;
    return steps.reduce((sum, step) => (step.index >= from && step.index < next.index ? sum + step.restAfter.seconds : sum), 0);
  });
  return gaps.length === 0 ? null : Math.min(...gaps);
}

interface Comparable {
  day: DatasetSession;
  planned: WorkoutStep[];
  performed: Observation[];
  missed: Observation[];
  flagged: Observation[];
  /** Clean sets of at least the requested reps, heaviest first. */
  demonstrated: Observation[];
  skipped: number;
}

const byLoad = (a: Observation, b: Observation) => compareLoads(a.load, b.load);
const isWork = (step: WorkoutStep | null): step is WorkoutStep => step !== null && setRole(step.target) === 'work';
const hasFlags = ({ result }: Observation) => (result.flags?.length ?? 0) > 0;
/** Unknown reps count as falling well short. */
const shortfall = ({ step, result }: Observation) =>
  result.reps === undefined ? Infinity : (step?.target.reps ?? 0) - result.reps;

/** Sessions with a performed set of similar work, on the same box if it uses one, newest first. */
function comparableSessions(dataset: Dataset, exercise: Exercise, { reps, boxHeight }: TargetRequest): Comparable[] {
  const key = comparabilityKey(exercise);
  const similar = (step: WorkoutStep | null): step is WorkoutStep =>
    isWork(step) && step.target.reps !== undefined && Math.abs(step.target.reps - reps) <= TARGET_RULES.comparableReps;
  return dataset.sessions.toReversed().flatMap((day): Comparable[] => {
    const slots = day.observations.filter(({ step }) => similar(step));
    const performed = slots.filter((o) => o.performed && o.key === key && isSameBox(o.result.boxHeight, boxHeight));
    if (performed.length === 0) return [];
    const missed = performed.filter(
      (o) => o.step?.target.exercise === exercise.id && (o.result.status === 'partial' || shortfall(o) > 0),
    );
    // A slot counts when it was meant for this movement or done with it, but not when it was swapped away.
    const swapped = slots.filter((o) => o.performed && !performed.includes(o));
    const isMeant = ({ target }: WorkoutStep) => target.exercise === exercise.id && isSameBox(target.boxHeight, boxHeight);
    const isOwn = (step: WorkoutStep) => isMeant(step) && !swapped.some((o) => o.step === step);
    return [
      {
        day,
        planned: day.steps.filter((step) => similar(step) && (isOwn(step) || performed.some((o) => o.step === step))),
        performed,
        missed,
        flagged: performed.filter(hasFlags),
        demonstrated: performed
          .filter((o) => o.load && !missed.includes(o) && !hasFlags(o) && (o.result.reps ?? 0) >= reps)
          .sort((a, b) => byLoad(b, a)),
        skipped: slots.filter((o) => !o.performed && o.step && isMeant(o.step)).length,
      },
    ];
  });
}

function compare(dataset: Dataset, { day, planned, performed, missed, flagged, skipped }: Comparable, restSeconds: number): TargetComparison {
  const shortest = shortestRest(day.steps, planned);
  const failed = new Set([...missed, ...flagged]);
  const completed = performed.filter((o) => !failed.has(o)).length;
  return {
    sessionId: day.session.id,
    localDate: day.session.localDate,
    sets: {
      planned: planned.length,
      completed: performed.length - missed.length,
      missed: missed.length,
      skipped,
      unlogged: planned.length - performed.length - skipped,
    },
    completedAll: completed === planned.length,
    restSeconds: shortest,
    rest: shortest === null ? null : restSeconds === shortest ? 'same' : restSeconds < shortest ? 'shorter' : 'longer',
    performances: performed.map((o) => ({
      plannedReps: o.step?.target.reps ?? 0,
      performance: toPerformance(dataset, o),
      source: o.source,
    })),
  };
}

// --- Working ----------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const ageDays = (dataset: Dataset, { performedAt }: Observation) =>
  Math.max(0, Math.floor((Date.parse(dataset.asOf) - Date.parse(performedAt)) / DAY_MS));
const isRecent = (dataset: Dataset, observation: Observation) => ageDays(dataset, observation) <= TARGET_RULES.recentDays;
const isStale = (dataset: Dataset, observation: Observation) => ageDays(dataset, observation) > TARGET_RULES.staleDays;
const percent = (fraction: number) => `${roundForDisplay(fraction * 100)}%`;
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
export const setReduction = (extraSets: number) => Math.min(TARGET_RULES.maxSetReduction, Math.max(0, extraSets) * TARGET_RULES.perExtraSet);
const missStep = (observation: Observation) =>
  shortfall(observation) >= TARGET_RULES.missStep.largeShortfall ? TARGET_RULES.missStep.large : TARGET_RULES.missStep.small;

/** The athlete's latest body weight, in their unit. Absent when unknown or private to the caller. */
export function currentBodyWeight(dataset: Dataset): number | undefined {
  const reading = dataset.bodyWeights.findLast(({ measuredAt }) => compareInstants(measuredAt, dataset.asOf) <= 0);
  return reading && convertWeight(reading.weight.value, reading.weight.unit, dataset.unit);
}

class Missing extends Error {
  constructor(
    readonly code: MissingCode,
    message: string,
    /** What the load would have come from, so that its age is still flagged. */
    readonly evidence?: Observation,
  ) {
    super(message);
  }
}

/** Every load of this movement the athlete has performed, in the dataset's unit. */
function usedLoads(dataset: Dataset, exercise: Exercise): number[] {
  const key = comparabilityKey(exercise);
  return dataset.allSessions.flatMap(({ observations }) => observations).flatMap((o) => (o.performed && o.key === key && o.load ? [o.load.value] : []));
}

interface Share {
  load: Load;
  /** The whole reduction would have passed the least load the athlete can use. */
  floored: boolean;
}

/** Carries a load through the steps. Every step can only lower it. */
class Working {
  readonly steps: TargetStep[] = [];
  readonly sources: Observation[] = [];
  load: Load;
  /** Some reduction could not be taken in full. */
  floored = false;
  /** The least a bodyweight movement can be loaded: bodyweight, or the most assistance logged. */
  private readonly floor: number;
  private readonly bodyWeight: number | undefined;

  constructor(
    dataset: Dataset,
    exercise: Exercise,
    code: TargetStep['code'],
    detail: string,
    load: Load,
    source: Observation,
  ) {
    this.bodyWeight = currentBodyWeight(dataset);
    this.floor = load.basis === 'bodyweight' ? Math.min(0, ...usedLoads(dataset, exercise)) : 0;
    this.load = load;
    this.sources.push(source);
    this.record(code, detail);
  }

  get least() {
    return this.floor === 0 ? 'bodyweight' : `${formatLoad({ ...this.load, value: this.floor })}, the most assistance logged`;
  }

  record(code: TargetStep['code'], detail: string, floored = false) {
    if (floored) {
      this.floored = true;
      detail += `, but the load cannot go below ${this.least}`;
    }
    this.steps.push({ code, detail, load: this.load.value, display: formatLoad(this.load) });
  }

  /** A share of a bodyweight movement is a share of the whole weight moved, so that needs a body weight, unless there is nothing left to take off. */
  scaled(load: Load, factor: number): Share {
    if (factor === 1) return { load, floored: false };
    if (load.basis !== 'bodyweight') return { load: { ...load, value: load.value * factor }, floored: false };
    if (load.value <= this.floor) return { load, floored: true };
    if (this.bodyWeight === undefined) {
      throw new Missing(
        'body_weight_unavailable',
        'The last result calls for a lighter load. Working that out for a bodyweight movement needs the athlete’s body weight, which is not available here. Use fewer reps, or ask the athlete.',
        this.sources[0],
      );
    }
    const value = (this.bodyWeight + load.value) * factor - this.bodyWeight;
    return { load: { ...load, value: Math.min(load.value, Math.max(this.floor, value)) }, floored: value < this.floor };
  }

  scale(code: TargetStep['code'], detail: string, factor: number) {
    if (factor === 1) return;
    const { load, floored } = this.scaled(this.load, factor);
    this.load = load;
    this.record(code, detail, floored);
  }

  cap(code: TargetStep['code'], detail: string, { load: limit, floored }: Share, source: Observation) {
    // A floored cap asked for less than any load, so it holds even when nothing is left to lower.
    if (compareWeights(limit, this.load) >= 0 && !floored) return;
    this.load = limit;
    if (!this.sources.includes(source)) this.sources.push(source);
    this.record(code, detail, floored);
  }
}

const describe = ({ load, result }: Observation) => `${load ? `${formatLoad(load)} × ` : ''}${result.reps ?? 'unknown reps'}`;
const lowest = (observations: readonly Observation[]) => observations.filter(({ load }) => load).sort(byLoad)[0];

/** Strength shown long ago may have faded. A share of the load, so it comes before the caps, which are loads of their own. */
function takeOffStale(dataset: Dataset, working: Working, evidence: Observation) {
  if (!isStale(dataset, evidence)) return;
  const { staleReduction } = TARGET_RULES;
  working.scale('stale_evidence', `${percent(staleReduction)} off because the evidence is ${ageDays(dataset, evidence)} days old`, 1 - staleReduction);
}

/** A miss or a flag in similar work holds the load down, whichever way it was worked out. */
function applyCaps(working: Working, { missed, flagged }: Comparable) {
  const miss = lowest(missed);
  if (miss?.load) {
    const step = missStep(miss);
    const detail = `At most ${percent(step)} below the ${describe(miss)} missed on ${miss.source.localDate}`;
    working.cap('miss_cap', detail, working.scaled(miss.load, 1 - step), miss);
  }
  const flag = lowest(flagged);
  if (flag?.load) {
    working.cap('flag_cap', `No heavier than the ${describe(flag)} flagged on ${flag.source.localDate}`, { load: flag.load, floored: false }, flag);
  }
}

function fromEstimate(dataset: Dataset, exercise: Exercise, request: TargetRequest, reserve: number, last: Comparable | undefined) {
  const { metric, top } = rankEstimates(dataset, exercise.id, 'latest');
  if (metric.status !== 'available' || !top) return { exclusions: metric.exclusions, metric };
  const { best } = top;
  const { reps, sets } = request;
  const total = (value: number): Load => ({ value, unit: dataset.unit, basis: 'total' });
  const working = new Working(dataset, exercise, 'estimate', `Estimated from ${describe(best)} on ${best.source.localDate}`, total(metric.value), best);
  working.load = total(metric.value / epleyFactor(reps + reserve));
  working.record('reserve', `${formatReps(reps)} with ${reserve} in reserve, as ${reps + reserve} reps in the inverted estimate`);
  const reduction = setReduction(sets - 1);
  working.scale('extra_sets', `${percent(reduction)} off for ${plural(sets - 1, 'more set')}, because one set does not show that the rest will follow`, 1 - reduction);
  takeOffStale(dataset, working, best);
  if (last && last.performed.some((o) => isRecent(dataset, o))) applyCaps(working, last);
  return { exclusions: metric.exclusions, metric, working, best };
}

/** The last load the athlete completed cleanly for this many reps, or less after a miss. */
function fromHistory(dataset: Dataset, exercise: Exercise, request: TargetRequest, reserve: number | null, sessions: readonly Comparable[]) {
  const [last] = sessions;
  const miss = last && lowest(last.missed);
  const session = miss ? last : sessions.find(({ demonstrated }) => demonstrated.length > 0);
  if (!last || !session) return undefined;
  const { sets, reps } = request;

  let working: Working;
  let evidence: Observation;
  let shown: number;
  if (miss?.load) {
    evidence = miss;
    shown = last.performed.length;
    working = new Working(dataset, exercise, 'last_missed', `Missed ${describe(miss)} of ${miss.step?.target.reps} on ${miss.source.localDate}`, miss.load, miss);
    applyCaps(working, last);
  } else {
    // The load held for as many sets as are asked for: that many sets were this heavy or heavier.
    evidence = session.demonstrated[Math.min(sets, session.demonstrated.length) - 1]!;
    shown = session.demonstrated.length;
    const detail = `Completed ${describe(evidence)} on ${evidence.source.localDate}`;
    working = new Working(dataset, exercise, 'last_completed', detail, evidence.load!, evidence);
  }
  const reduction = setReduction(sets - shown);
  working.scale('extra_sets', `${percent(reduction)} off for ${plural(sets - shown, 'more set')} than that day`, 1 - reduction);

  // The hardest rating among the sets relied on.
  const relied = session.demonstrated.slice(0, sets);
  const left = Math.min(...relied.flatMap(({ result }) => (result.effort ? [EFFORT_RESERVE[result.effort]] : [])));
  const tooHard = !miss && (reserve ?? TARGET_RULES.maxReserve) > left;
  if (tooHard) working.scale('effort', `${percent(TARGET_RULES.effortStep)} off because it was rated harder than the effort now asked for`, 1 - TARGET_RULES.effortStep);
  takeOffStale(dataset, working, evidence);
  if (!miss) applyCaps(working, last);

  if (exercise.strengthLift) {
    const { metric, top } = rankEstimates(dataset, exercise.id, 'best');
    if (metric.status === 'available' && top) {
      const limit = metric.value / epleyFactor(reps + (reserve ?? TARGET_RULES.maxReserve));
      working.cap('estimate_cap', `No heavier than the best estimate allows for ${formatReps(reps)}`, { load: { ...working.load, value: limit }, floored: false }, top.best);
    }
  }
  return { working, evidence, tooHard };
}

// --- Increments -------------------------------------------------------------------------------

/** Absorbs conversion noise only. */
const EPSILON = 1e-6;

interface Rounded {
  /** In the dataset's unit. */
  load: Load;
  implement: Weight;
  detail: string;
  /** Loads came from the log because the profile has none. */
  assumed: boolean;
}

/** Everything the movement needs that the profile does not list. Empty when no equipment is recorded. */
export function missingEquipment(exercise: Exercise, equipment: TargetOptions['equipment']) {
  return equipment ? exercise.equipment.filter((need) => !equipment.some((item) => item.equipment === need)) : [];
}

function roundDown(dataset: Dataset, exercise: Exercise, raw: Load, equipment: TargetOptions['equipment']): Rounded {
  const missing = missingEquipment(exercise, equipment);
  if (missing.length > 0) {
    throw new Missing('equipment_unavailable', `${exercise.name} needs ${missing.join(' and ')}, which the athlete’s equipment does not list. Add it to the profile or choose another movement.`);
  }
  const implement = loadedImplement(exercise);
  const item = equipment?.find((entry) => entry.equipment === implement);
  if (item?.loading) {
    const fit = roundDownToIncrement(raw, item, exercise);
    if (!fit.feasible) {
      if (fit.reason === 'not_slam_rated') {
        throw new Missing('equipment_unavailable', 'None of the athlete’s medicine balls is rated for slams. Choose a throw instead.');
      }
      if (fit.reason === 'pair_unavailable') {
        throw new Missing('equipment_unavailable', `${exercise.name} needs two of the same weight, and the athlete has one of each. Choose a movement with one ${item.equipment}.`);
      }
      throw new Missing('below_minimum', `The evidence supports less than the lightest load the athlete’s ${item.equipment} can make. Use a lighter implement or another movement.`);
    }
    const value = convertWeight(fit.load.value, fit.load.unit, raw.unit);
    return { load: { ...raw, value }, implement: fit.load, detail: `Down to a load the ${item.equipment} can make`, assumed: false };
  }
  // Loads the athlete has used are known to exist. Bodyweight alone always does.
  const used = usedLoads(dataset, exercise);
  if (raw.basis === 'bodyweight') used.push(0);
  const value = Math.max(...used.filter((load) => load <= raw.value + EPSILON));
  if (value === -Infinity) {
    throw new Missing('increments_unknown', `The available loads for ${exercise.name} are not recorded, and none the athlete has used is light enough. Add the increments to the profile.`);
  }
  return {
    load: { ...raw, value },
    implement: { value, unit: raw.unit },
    detail: 'Down to a load the athlete has used, because the available increments are not recorded',
    assumed: value !== 0 || raw.basis !== 'bodyweight',
  };
}

// --- Flags ------------------------------------------------------------------------------------

const FLAG_TEXT: Record<ResultFlag, { code: TargetFlagCode; text: string }> = {
  discomfort: { code: 'discomfort', text: 'Discomfort was reported' },
  'form-breakdown': { code: 'form_breakdown', text: 'Form broke down' },
  assisted: { code: 'assisted', text: 'Reps were assisted' },
};

function reviewFlags(
  dataset: Dataset,
  exercise: Exercise,
  request: TargetRequest,
  sessions: readonly Comparable[],
  comparison: TargetComparison | null,
  evidence: Observation | undefined,
): TargetFlag[] {
  const flags: TargetFlag[] = [];
  const flag = (code: TargetFlagCode, severity: TargetFlag['severity'], message: string, sources: readonly Observation[]) =>
    void flags.push({ code, severity, message, sources: sources.map(({ source }) => source) });
  const dates = (sources: readonly Observation[]) => [...new Set(sources.map(({ source }) => source.localDate))].join(', ');
  const [last] = sessions;

  // The latest similar session counts however old it is, because nothing since has answered it.
  const missed = sessions.flatMap((session) => session.missed.filter((o) => session === last || isRecent(dataset, o)));
  if (missed.length > 0) {
    flag('recent_miss', 'warning', `Fell short on similar work: ${missed.map((o) => `${describe(o)} of ${o.step?.target.reps} on ${o.source.localDate}`).join('; ')}. Ask why before adding load.`, missed);
  }
  const key = comparabilityKey(exercise);
  const work = dataset.sessions.flatMap(({ observations }) => observations).filter((o) => o.performed && o.key === key && isWork(o.step));
  for (const [name, { code, text }] of Object.entries(FLAG_TEXT)) {
    const sources = work.filter((o) => o.result.flags?.includes(name as ResultFlag) && (isRecent(dataset, o) || last?.performed.includes(o)));
    if (sources.length > 0) flag(code, 'warning', `${text} on ${dates(sources)}. Ask about it before adding load.`, sources);
  }
  if (evidence && isStale(dataset, evidence)) {
    flag('stale_evidence', 'warning', `The evidence is ${ageDays(dataset, evidence)} days old, from ${evidence.source.localDate}. Confirm it still holds.`, [evidence]);
  }
  if (last && comparison) {
    if (comparison.rest === 'shorter') {
      flag('shorter_rest', 'warning', `Similar work on ${comparison.localDate} had ${comparison.restSeconds} s of rest, more than the ${request.restSeconds} s asked for.`, last.performed);
    }
    const unrated = last.performed.filter(({ result }) => !result.effort);
    if (unrated.length > 0) {
      flag('effort_unknown', 'info', `Effort was not rated on ${plural(unrated.length, 'similar set')} on ${comparison.localDate}. It is unknown, not maximal.`, unrated);
    }
    if (comparison.sets.unlogged > 0) {
      flag('unlogged_sets', 'info', `${plural(comparison.sets.unlogged, 'similar set')} on ${comparison.localDate} ${comparison.sets.unlogged === 1 ? 'has' : 'have'} no log. That is unknown, not missed.`, []);
    }
  }
  return flags;
}

// --- Candidate --------------------------------------------------------------------------------

/** The modeled reserve, or null when the cap is below what the table covers. */
export function reserveOf({ targetRpe, repsInReserve }: Pick<TargetRequest, 'targetRpe' | 'repsInReserve'>): number | null {
  if (targetRpe !== undefined) return RPE_RESERVE.get(targetRpe) ?? null;
  return repsInReserve !== undefined && repsInReserve <= TARGET_RULES.maxReserve ? repsInReserve : null;
}

export interface WorkedTarget {
  target: TargetCandidate;
  /** What the evidence supports before increments. Kept even when no load can be made. */
  raw: Load | null;
}

/** The public result with the unrounded load behind it. Use `targetCandidate` outside this package. */
export function workTarget(dataset: Dataset, request: TargetRequest, { equipment }: TargetOptions = {}): WorkedTarget {
  const { sets, reps, restSeconds, targetRpe, repsInReserve, boxHeight } = request;
  if ((targetRpe === undefined) === (repsInReserve === undefined)) {
    throw new AnalyticsQueryError('targetRpe', 'Send exactly one of targetRpe and repsInReserve');
  }
  const reserve = reserveOf(request);
  const scheme: TargetScheme = { sets, reps, restSeconds, targetRpe: targetRpe ?? null, repsInReserve: reserve, boxHeight: boxHeight ?? null };
  const exercise = findExercise(dataset, request.exercise);
  const empty = { exercise: request.exercise, scheme, steps: [], implementLoad: null, estimate: null, comparison: null, flags: [], needsReview: false };
  if (!exercise) return { target: { ...empty, candidate: unknownExercise('target-carry-forward', dataset, request.exercise) }, raw: null };

  if (boxHeight && !exercise.equipment.includes('box')) {
    throw new AnalyticsQueryError('boxHeight', `${exercise.id} does not use a box. Remove boxHeight`);
  }

  const sessions = comparableSessions(dataset, exercise, request);
  const comparison = sessions[0] ? compare(dataset, sessions[0], restSeconds) : null;
  const provenance = { unit: basisOf(exercise) && dataset.unit, basis: basisOf(exercise), asOf: dataset.asOf };
  let method: Method = exercise.strengthLift ? 'target-epley-inverse' : 'target-carry-forward';
  let exclusions: Exclusion[] = [];
  let evidence: Observation | undefined;
  let raw: Load | null = null;
  let tooHard = false;

  const finish = (candidate: Metric<number>, extra: Partial<TargetCandidate> = {}, more: TargetFlag[] = []): WorkedTarget => {
    const flags = [...reviewFlags(dataset, exercise, request, sessions, comparison, evidence), ...more];
    if (tooHard && evidence) {
      const message = `The completed sets on ${evidence.source.localDate} were rated harder than the effort now asked for, so the load is lower.`;
      flags.push({ code: 'effort_above_target', severity: 'warning', message, sources: [evidence.source] });
    }
    if (reserve === null) {
      const message = `Spark models up to ${TARGET_RULES.maxReserve} reps in reserve, which is RPE 5. The effort asked for is lower, so check the load by feel.`;
      flags.push({ code: 'effort_not_modeled', severity: 'warning', message, sources: [] });
    }
    const needsReview = flags.some(({ severity }) => severity === 'warning');
    return { target: { ...empty, comparison, ...extra, candidate, flags, needsReview }, raw };
  };

  try {
    if (exercise.loadBasis === 'none') throw new Missing('unsupported_exercise', `${exercise.name} has no load to choose. Prescribe it by time, distance or reps.`);
    if (reps + (reserve ?? TARGET_RULES.maxReserve) < TARGET_RULES.effectiveReps.min) {
      throw new Missing('max_attempt', 'One rep with less than one in reserve is an attempt at a max. Spark proposes no load for that. Ask for more reps or an effort of RPE 9 or less.');
    }

    let working: Working | undefined;
    let estimate: TargetCandidate['estimate'] = null;
    let sampleSize = 0;
    let noEstimate = `Strength estimates support barbell bench, squat and deadlift only, not ${exercise.name}.`;
    if (exercise.strengthLift) {
      const within = reserve !== null && reps + reserve <= TARGET_RULES.effectiveReps.max;
      const found = within ? fromEstimate(dataset, exercise, request, reserve, sessions[0]) : undefined;
      noEstimate = !within
        ? `An estimate covers at most ${TARGET_RULES.effectiveReps.max} reps including reserve, at RPE 5 or above.`
        : found?.metric.status === 'insufficient'
          ? found.metric.missing.message
          : '';
      exclusions = found?.exclusions ?? [];
      if (found?.working) {
        ({ working, best: evidence } = found);
        sampleSize = found.metric.sampleSize;
        estimate = {
          value: found.metric.value,
          display: found.metric.display.text,
          localDate: found.best.source.localDate,
          ageDays: ageDays(dataset, found.best),
          source: found.best.source,
        };
      }
    }
    if (!working) {
      method = 'target-carry-forward';
      const performed = sessions.flatMap((session) => session.performed);
      exclusions = [
        ...exclusions,
        ...select(dataset, exercise, recordRule, (o) => performed.includes(o)).exclusions.filter(({ source }) => performed.some((o) => o.source === source)),
      ].filter((item, i, all) => all.findIndex((other) => other.source === item.source && other.reason === item.reason) === i);
      const found = fromHistory(dataset, exercise, request, reserve, sessions);
      if (!found) throw noEvidence(dataset, exercise, request, sessions, noEstimate, exclusions);
      ({ working, evidence, tooHard } = found);
      sampleSize = performed.length;
    }

    raw = working.load;
    const rounded = roundDown(dataset, exercise, raw, equipment);
    working.load = rounded.load;
    working.record('increment', rounded.detail);
    const limitations = [
      'A load to consider with the athlete, not an instruction. It never allows for a max attempt.',
      ...(estimate
        ? [reserveText(scheme), ...(sets > 1 ? [`Comes from one set, which does not guarantee ${sets} sets of ${reps}.`] : [])]
        : [`Fallback: it carries forward the last completed load, or less, because no strength estimate applies. ${noEstimate}`]),
      ...scopeLimitations(dataset, exercise),
    ];
    const input = { ...provenance, method, sampleSize, sourceIds: working.sources.map(({ source }) => source), exclusions, limitations };
    const unrated = isBallSlam(exercise) && (equipment?.some(slamRatingUnknown) ?? true);
    const more: TargetFlag[] = [];
    if (rounded.assumed) {
      more.push({ code: 'increments_unknown', severity: 'warning', message: `The available loads for ${exercise.name} are not recorded. This is one the athlete has used. Add the increments to the profile.`, sources: [] });
    }
    if (unrated) {
      more.push({ code: 'slam_rating_unknown', severity: 'warning', message: 'Which medicine balls can be slammed is not recorded. Ask before prescribing this, and add slamRated to the profile.', sources: [] });
    }
    if (working.floored) {
      const message = `The full reduction would go below ${working.least}, so it could not be applied. Ask for fewer reps per set, or use an assisted variant.`;
      more.push({ code: 'below_bodyweight', severity: 'warning', message, sources: working.sources.map(({ source }) => source) });
    }
    return finish(available(input, rounded.load.value, display(rounded, dataset.unit)), { steps: working.steps, implementLoad: rounded.implement, estimate }, more);
  } catch (error) {
    if (!(error instanceof Missing)) throw error;
    evidence ??= error.evidence;
    return finish(insufficient({ ...provenance, method, exclusions, limitations: scopeLimitations(dataset, exercise) }, error.code, error.message));
  }
}

const reserveText = ({ targetRpe, repsInReserve }: TargetScheme) =>
  targetRpe === null ? `Allows for ${repsInReserve} reps in reserve, as asked.` : `Allows for ${repsInReserve} reps in reserve, Spark’s figure for RPE ${targetRpe}.`;

function display({ load, implement }: Rounded, unit: WeightUnit): Display {
  const shown = loadDisplay(load);
  return implement.unit === unit ? shown : { ...shown, text: `${shown.text} (${formatWeight(implement)})` };
}

function noEvidence(dataset: Dataset, exercise: Exercise, { reps, boxHeight }: TargetRequest, sessions: readonly Comparable[], noEstimate: string, exclusions: readonly Exclusion[]): Missing {
  const key = comparabilityKey(exercise);
  const range = `${Math.max(1, reps - TARGET_RULES.comparableReps)} to ${reps + TARGET_RULES.comparableReps}`;
  const unlock = `Log a clean working set of at least ${formatReps(reps)}, prescribed at ${range} reps${exercise.strengthLift ? ', or one of 2 to 8 reps rated Hard or Maxed' : ''}.`;
  const done = dataset.sessions.flatMap(({ observations }) => observations.filter((o) => o.performed && o.key === key));
  const history = done.some((o) => isSameBox(o.result.boxHeight, boxHeight));
  if (!history && done.length > 0) {
    const message = boxHeight
      ? `No ${exercise.name} is logged on a ${formatBoxHeight(boxHeight)}, and a load from another height does not carry over. ${unlock}`
      : `${exercise.name} is logged on known box heights, and this names none. Send boxHeight.`;
    return new Missing('no_observations', message);
  }
  if (!history) return new Missing('no_observations', `No ${exercise.name} is logged, so there is nothing to base a load on. ${unlock}`);
  if (sessions.some(({ flagged }) => flagged.length > 0)) {
    return new Missing('review_required', `The only similar sets of ${exercise.name} were flagged for discomfort, form or assistance. Ask the athlete about them. ${unlock}`);
  }
  if (exercise.strengthLift) return new Missing('no_qualifying_sets', `${noEstimate || explainEmpty(exercise, 'similar set', exclusions)} No similar set was completed either. ${unlock}`);
  return new Missing('unsupported_exercise', `${noEstimate} No similar set was completed either. ${unlock}`);
}

/**
 * A load to consider for one movement and set scheme, with its evidence and what to review. Inverts the
 * latest strength estimate, or falls back to the last completed load. Insufficient rather than a guess.
 */
export function targetCandidate(source: AnalyticsSource, request: TargetRequest, options: TargetOptions = {}): TargetCandidate {
  return workTarget(prepare(source), request, options).target;
}
