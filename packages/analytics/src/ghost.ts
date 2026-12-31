/**
 * Personal ghost races. A ghost is the athlete's own fastest clean run of one block on the same
 * course, compared set by set. Mood, readiness and notes are never read.
 */
import {
  comparabilityKey,
  compareInstants,
  convertWeight,
  boxHeightCm,
  flattenWorkout,
  movementFamily,
  isPerformed,
  resolveEffectiveResults,
  resultRef,
  setRole,
  toMeters,
} from '@spark/domain';
import type {
  ExerciseLookup,
  Id,
  Instant,
  LocalDate,
  Session,
  SetResult,
  SetTarget,
  Workout,
  WorkoutStep,
} from '@spark/domain';
import type { AnalyticsSource } from './dataset';
import { prepare } from './dataset';
import { available, EXCLUSION_DETAILS, insufficient } from './envelope';
import type { Exclusion, ExclusionReason, Metric, MissingCode, ProvenanceInput, SourceRef } from './envelope';
import { activeElapsedMs, formatLead, ghostLeadSeconds } from './pace';

/** Work at or above this effort, and prescribed singles, are never raced. */
export const GHOST_MAX_RPE = 9;

const RACE_LIMITATIONS = [
  'Compares time on the same prescribed work. Achieved reps or load above it may differ.',
  'Rest cut shorter than prescribed counts as the prescribed rest.',
];

export interface GhostRun {
  sessionId: Id;
  localDate: LocalDate;
  totalMs: number;
  /** Credited active time from the block's start to each set, in order. */
  splitsMs: number[];
}

export interface GhostRace {
  /** Positive is ahead of the ghost. */
  leadSeconds: number;
  /** Sets reached, and sets on the course. */
  checkpoint: number;
  checkpoints: number;
  /** Sets the ghost had done at this elapsed time. */
  ghostCheckpoint: number;
  elapsedMs: number;
  /** Lead when the latest set was done. Zero before the first. Steady between sets. */
  splitLeadSeconds: number;
  finished: boolean;
  outcome: 'ahead' | 'behind' | 'even';
}

export interface BlockGhost {
  blockId: Id;
  ghost: Metric<GhostRun>;
}

const blockSteps = (workout: Workout, blockId: Id) => flattenWorkout(workout).filter((step) => step.blockId === blockId);

/** Why a block has no ghost by design, or null. */
function notRaced(steps: readonly WorkoutStep[]): string | null {
  if (steps.every(({ target }) => setRole(target) === 'warmup')) return 'Warm-ups are not raced.';
  if (steps.some(({ target }) => movementFamily(target.exercise) === 'jump')) return 'Jumps are not raced. Land each one well.';
  if (steps.some(({ intervalSeconds }) => intervalSeconds !== undefined)) return 'Rounds start on the clock, so there is nothing to race.';
  if (steps.every(({ target }) => target.durationSeconds !== undefined)) return 'Timed work runs on the clock, so there is nothing to race.';
  if (steps.some(({ target }) => setRole(target) !== 'warmup' && (target.reps === 1 || (target.targetRpe ?? 0) >= GHOST_MAX_RPE))) {
    return 'Near-limit work is not raced. Take the rest you need.';
  }
  return null;
}

/** Two blocks with the same key prescribe the same work, so their times compare. */
function courseKey(steps: readonly WorkoutStep[], exercises: ExerciseLookup): string {
  return JSON.stringify(
    steps.map((step, i) => {
      const { target } = step;
      const exercise = exercises.get(target.exercise);
      const load = target.load;
      return [
        step.blockType,
        step.round,
        exercise ? comparabilityKey(exercise) : target.exercise,
        setRole(target),
        target.reps ?? null,
        target.durationSeconds ?? null,
        target.distance ? Math.round(toMeters(target.distance)) : null,
        ...(target.boxHeight ? [Math.round(boxHeightCm(target.boxHeight))] : []),
        load ? [Math.round(convertWeight(load.value, load.unit, 'kg') * 10), load.basis] : null,
        i === 0 ? 0 : steps[i - 1]!.restAfter.seconds,
        // Rest that is left of an interval is not prescribed rest, even when the estimate is equal.
        ...(step.intervalSeconds === undefined ? [] : ['every', step.intervalSeconds]),
      ];
    }),
  );
}

const movements = (steps: readonly WorkoutStep[]) => [...new Set(steps.map(({ target }) => target.exercise))].sort().join();

type Problem =
  | 'skipped'
  | 'partial'
  | 'substituted'
  | 'short'
  | 'assisted'
  | 'discomfort'
  | 'form_breakdown'
  | 'untimed'
  | 'out_of_order'
  | 'interleaved';

const CALLED_OFF: Record<Problem, string> = {
  skipped: 'A set was skipped.',
  partial: 'A set was cut short.',
  substituted: 'A movement was swapped.',
  short: 'A set came in under the prescription.',
  assisted: 'A set was assisted.',
  discomfort: 'You reported discomfort. Stop or ease off as you need.',
  form_breakdown: 'Form broke down. Slow down and reset.',
  untimed: 'A set has no time.',
  out_of_order: 'Sets were done out of order.',
  interleaved: 'Another block was trained during this one.',
};

/** Unsafe or short work never counts, and ends the race. */
function problemWith(target: SetTarget, result: SetResult): Problem | null {
  if (result.flags?.includes('discomfort')) return 'discomfort';
  if (result.flags?.includes('form-breakdown')) return 'form_breakdown';
  if (result.status === 'skipped') return 'skipped';
  if (result.status === 'partial') return 'partial';
  if (result.flags?.includes('assisted')) return 'assisted';
  if (result.exercise !== target.exercise) return 'substituted';
  const under = (actual: number | undefined, planned: number | undefined) =>
    planned !== undefined && (actual === undefined || actual < planned - 1e-6);
  if (under(result.reps, target.reps) || under(result.durationSeconds, target.durationSeconds)) return 'short';
  if (target.distance && under(result.distance && toMeters(result.distance), toMeters(target.distance))) return 'short';
  if (target.boxHeight && under(result.boxHeight && boxHeightCm(result.boxHeight), boxHeightCm(target.boxHeight) - 0.05)) return 'short';
  const { load } = target;
  if (load && !(load.basis === 'bodyweight' && load.value === 0 && !result.load)) {
    const actual = result.load;
    if (actual?.basis !== load.basis || under(convertWeight(actual.value, actual.unit, load.unit), load.value - 0.05)) return 'short';
  }
  return null;
}

interface Run {
  startedAt: Instant | undefined;
  splitsMs: number[];
  /** When the latest counted set was done. */
  reachedAt: Instant | undefined;
  problem: Problem | null;
  problemResult: SetResult | null;
  sources: SetResult[];
  complete: boolean;
  /** Every set of the block has a result, timed or not. */
  logged: boolean;
}

/** `results` are the effective ones of one session. */
function runOf(session: Session, steps: readonly WorkoutStep[], results: readonly SetResult[]): Run {
  const byTarget = new Map(results.map((result) => [result.targetId, result]));
  const startedAt = session.blockStarts?.find((start) => start.blockId === steps[0]?.blockId)?.startedAt;
  const run: Run = {
    startedAt,
    splitsMs: [],
    reachedAt: undefined,
    problem: null,
    problemResult: null,
    sources: [],
    complete: false,
    logged: steps.every((step) => byTarget.has(step.targetId)),
  };
  const fail = (problem: Problem, result: SetResult) => Object.assign(run, { problem, problemResult: result });
  // A flag anywhere in the block ends the race at once, whichever set carries it.
  for (const step of steps) {
    const result = byTarget.get(step.targetId);
    const problem = result && problemWith(step.target, result);
    if (problem) return fail(problem, result);
  }
  let previous = startedAt;
  for (const [i, step] of steps.entries()) {
    const result = byTarget.get(step.targetId);
    if (!result) {
      // A later set done first means the course was not followed.
      const later = steps.slice(i + 1).find(({ targetId }) => byTarget.has(targetId));
      return later ? fail('out_of_order', byTarget.get(later.targetId)!) : run;
    }
    if (previous === undefined) return run;
    const at = result.completedAt;
    if (at === undefined) return fail('untimed', result);
    if (compareInstants(at, previous) < 0) return fail('out_of_order', result);
    const gap = activeElapsedMs({ startedAt: previous, until: at, pauses: session.pauses });
    const rest = i === 0 ? 0 : steps[i - 1]!.restAfter.seconds * 1000;
    run.splitsMs.push((run.splitsMs.at(-1) ?? 0) + Math.max(gap, rest));
    run.sources.push(result);
    run.reachedAt = previous = at;
  }
  const own = new Set(steps.map(({ targetId }) => targetId));
  const interleaved = results.find(
    (result) =>
      !own.has(result.targetId) &&
      isPerformed(result) &&
      result.completedAt !== undefined &&
      compareInstants(result.completedAt, startedAt!) > 0 &&
      compareInstants(result.completedAt, previous!) < 0,
  );
  if (interleaved) return fail('interleaved', interleaved);
  run.complete = run.splitsMs.length === steps.length;
  return run;
}

const sourceOf = (session: Session, result: SetResult): SourceRef => ({
  ref: resultRef(result),
  sessionId: session.id,
  localDate: session.localDate,
  targetId: result.targetId,
  resultId: result.id,
  revision: result.revision,
  performedAt: result.completedAt ?? null,
});

/** `4:05`. */
export function formatSplit(ms: number): string {
  const whole = Math.round(ms / 1000);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function runMetric(input: ProvenanceInput, session: Session, run: Run): Metric<GhostRun> {
  const totalMs = run.splitsMs.at(-1)!;
  const value = { sessionId: session.id, localDate: session.localDate, totalMs, splitsMs: run.splitsMs };
  return available(
    { ...input, sampleSize: run.sources.length, sourceIds: run.sources.map((result) => sourceOf(session, result)) },
    value,
    { value: Math.round(totalMs / 1000), text: formatSplit(totalMs) },
  );
}

/**
 * The ghost of every block of a workout: the fastest complete, clean, timed run of the same course in
 * earlier sessions. Ties keep the earliest. After discomfort or a form breakdown on the latest attempt
 * there is no race.
 */
export function ghostBenchmarks(
  source: AnalyticsSource,
  query: { workout: Workout; excludeSessionId?: Id | undefined; before?: Instant | undefined },
): BlockGhost[] {
  const data = prepare(source);
  const base = { method: 'ghost-benchmark' as const, unit: 's', asOf: data.asOf };
  const earlier = data.allSessions
    .filter(
      ({ session }) =>
        session.id !== query.excludeSessionId &&
        (query.before === undefined || compareInstants(session.startedAt, query.before) < 0),
    )
    .map(({ session, steps, results }) => {
      const effective = [...resolveEffectiveResults(results, data.asOf).values()];
      const blocks = session.prescription.blocks.map(({ id }) => {
        const own = steps.filter((step) => step.blockId === id);
        return { key: courseKey(own, data.exercises), movements: movements(own), steps: own };
      });
      return { session, effective, blocks };
    });

  return query.workout.blocks.map(({ id: blockId }) => {
    const steps = blockSteps(query.workout, blockId);
    const none = (code: MissingCode, message: string): BlockGhost => ({ blockId, ghost: insufficient(base, code, message) });
    const reason = notRaced(steps);
    if (reason) return none('not_raced', reason);

    const key = courseKey(steps, data.exercises);
    const attempts = earlier.flatMap(({ session, effective, blocks }) =>
      blocks
        .filter((block) => block.key === key)
        .map((block) => ({ session, run: runOf(session, block.steps, effective) }))
        .filter(({ run }) => run.splitsMs.length > 0 || run.problem !== null || run.logged),
    );
    const latest = attempts.at(-1);
    if (latest?.run.problem === 'discomfort' || latest?.run.problem === 'form_breakdown') {
      return none('review_required', 'No race today: the last run of this block reported discomfort or a form breakdown.');
    }
    let best: (typeof attempts)[number] | undefined;
    for (const attempt of attempts) {
      const time = (run: Run) => Math.round(run.splitsMs.at(-1)! / 1000);
      if (attempt.run.complete && (!best || time(attempt.run) < time(best.run))) best = attempt;
    }
    if (best) return { blockId, ghost: runMetric({ ...base, limitations: RACE_LIMITATIONS }, best.session, best.run) };

    if (attempts.length > 0 && attempts.every(({ run }) => run.startedAt === undefined)) {
      return none('no_block_timing', 'Earlier runs were saved without block timing, so there is no ghost yet.');
    }
    if (attempts.length > 0) return none('no_qualifying_sets', 'No earlier run of this block was finished cleanly.');
    const same = movements(steps);
    if (earlier.some(({ blocks }) => blocks.some((block) => block.movements === same))) {
      return none('course_changed', 'New course: the reps, load or rest changed since last time.');
    }
    return none('no_observations', 'First run of this course.');
  });
}

interface RaceQuery {
  session: Session;
  /** The effective results of the session. */
  results: readonly SetResult[];
  blockId: Id;
  now: Instant;
}

/** Why this session's block can no longer be raced, with the set that says so. */
function calledOff(run: Run, { session, results }: RaceQuery, steps: readonly WorkoutStep[]) {
  if (run.problem) return { problem: run.problem, result: run.problemResult! };
  // Pain or lost form on a movement earlier today also ends any race that repeats it.
  const moves = new Set(steps.map(({ target }) => target.exercise));
  for (const result of results) {
    const flag = result.flags?.find((f) => f === 'discomfort' || f === 'form-breakdown');
    if (flag && result.sessionId === session.id && moves.has(result.exercise)) {
      return { problem: flag === 'discomfort' ? ('discomfort' as const) : ('form_breakdown' as const), result };
    }
  }
  return null;
}

function exclusionOf(session: Session, problem: Problem, result: SetResult): Exclusion[] {
  if (!(problem in EXCLUSION_DETAILS)) return [];
  const reason = problem as ExclusionReason;
  return [{ reason, detail: EXCLUSION_DETAILS[reason], source: sourceOf(session, result) }];
}

/** This session's own run of a block, once every set is done cleanly. */
export function ghostRun(query: RaceQuery): Metric<GhostRun> {
  const base = { method: 'ghost-benchmark' as const, unit: 's', asOf: query.now };
  const steps = blockSteps(query.session.prescription, query.blockId);
  const reason = notRaced(steps);
  if (reason) return insufficient(base, 'not_raced', reason);
  const run = runOf(query.session, steps, query.results);
  const off = calledOff(run, query, steps);
  if (off) {
    return insufficient(
      { ...base, exclusions: exclusionOf(query.session, off.problem, off.result) },
      'race_called_off',
      CALLED_OFF[off.problem],
    );
  }
  if (run.startedAt === undefined) return insufficient(base, 'no_block_timing', 'This block has no recorded start.');
  if (!run.complete) return insufficient(base, 'checkpoint_not_reached', 'Not every set of this block is done.');
  return runMetric({ ...base, limitations: RACE_LIMITATIONS }, query.session, run);
}

/**
 * Where the athlete stands against the ghost right now. The lead is set at each finished set. Between
 * sets it holds, and only shrinks once the ghost's own next set is overdue. Once the block is
 * complete it compares totals. Pauses stop both.
 */
export function ghostRace(query: RaceQuery & { ghost: Metric<GhostRun> }): Metric<GhostRace> {
  const base = { method: 'ghost-race' as const, unit: 's', asOf: query.now, limitations: RACE_LIMITATIONS };
  const { session, ghost, now } = query;
  if (ghost.status !== 'available') return insufficient(base, ghost.missing.code, ghost.missing.message);
  const steps = blockSteps(session.prescription, query.blockId);
  const run = runOf(session, steps, query.results);
  const off = calledOff(run, query, steps);
  if (off) {
    return insufficient(
      { ...base, exclusions: exclusionOf(session, off.problem, off.result) },
      'race_called_off',
      CALLED_OFF[off.problem],
    );
  }
  const best = ghost.value;
  // A ghost fetched for an earlier version of the workout.
  if (best.splitsMs.length !== steps.length) return insufficient(base, 'course_changed', 'New course: the sets changed.');
  if (run.startedAt === undefined) return insufficient(base, 'checkpoint_not_reached', 'The race starts when the block does.');

  const checkpoint = run.splitsMs.length;
  const finished = run.complete;
  const elapsedMs = finished
    ? run.splitsMs.at(-1)!
    : (run.splitsMs.at(-1) ?? 0) + activeElapsedMs({ startedAt: run.reachedAt ?? run.startedAt, until: now, pauses: session.pauses });
  const splitLeadSeconds =
    checkpoint === 0 ? 0 : ghostLeadSeconds(best.splitsMs[checkpoint - 1]!, run.splitsMs[checkpoint - 1]!);
  const leadSeconds = finished
    ? splitLeadSeconds
    : Math.min(splitLeadSeconds, ghostLeadSeconds(best.splitsMs[checkpoint]!, elapsedMs));
  const whole = Math.round(leadSeconds);
  const outcome = whole > 0 ? 'ahead' : whole < 0 ? 'behind' : 'even';
  const text = !finished
    ? formatLead(leadSeconds)
    : whole === 0
      ? 'Tied your best'
      : whole > 0
        ? `New best by ${formatSplit(leadSeconds * 1000)}`
        : `${formatSplit(-leadSeconds * 1000)} behind your best`;
  return available(
    {
      ...base,
      sampleSize: run.sources.length + ghost.sampleSize,
      sourceIds: [...ghost.sourceIds, ...run.sources.map((result) => sourceOf(session, result))],
    },
    {
      leadSeconds,
      checkpoint,
      checkpoints: steps.length,
      ghostCheckpoint: best.splitsMs.filter((split) => split <= elapsedMs).length,
      elapsedMs,
      splitLeadSeconds,
      finished,
      outcome,
    },
    { value: whole, text },
  );
}
