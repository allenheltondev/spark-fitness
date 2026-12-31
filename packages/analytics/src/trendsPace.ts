import type { Exercise } from '@spark/domain';
import { boxHeightCm, comparabilityKey, setRole } from '@spark/domain';
import type { DatasetSession, Observation } from './dataset';
import type { Exclusion, ExclusionReason } from './envelope';
import { activeElapsedMs } from './pace';
import { loadKey } from './performance';
import { exclude } from './select';
import { mean, TREND_RULES } from './trendsStats';

/** Matching rounds of one movement, one after another in one block. */
export interface PaceRun {
  /** What was done, loads aside. Sessions compare only when it is the same. */
  shape: string;
  sets: Observation[];
  /** Milliseconds from the end of each set to the end of the next, rest included and pauses removed. */
  cycles: number[];
}

/**
 * How much longer the later half of the rounds took than the earlier half, in percent. Positive is
 * slower. With an odd count the middle round belongs to neither half.
 */
export function paceDecay(cycles: readonly number[]): number {
  const half = Math.floor(cycles.length / 2);
  const early = mean(cycles.slice(0, half));
  return ((mean(cycles.slice(-half)) - early) / early) * 100;
}

/** The longest run of matching rounds, the first one on a tie, and the sets that broke one. */
export function longestRun(side: DatasetSession, exercise: Exercise): { run: PaceRun | null; exclusions: Exclusion[] } {
  const key = comparabilityKey(exercise);
  const bySet = new Map(side.observations.map((observation) => [observation.step, observation]));
  const exclusions: Exclusion[] = [];
  const runs: PaceRun[] = [];
  let current: (PaceRun & { work: string }) | null = null;
  let previous: Observation | null = null;

  for (const step of side.steps) {
    if (step.target.exercise !== exercise.id || setRole(step.target) === 'warmup') continue;
    const set = bySet.get(step);
    const reason: ExclusionReason | null = !set
      ? null
      : !set.performed
        ? 'skipped'
        : set.key !== key
          ? 'substituted'
          : set.result.flags?.includes('assisted')
            ? 'assisted'
            : set.result.completedAt === undefined
              ? 'set_time_unknown'
              : null;
    if (!set || reason) {
      if (set && reason) exclusions.push(exclude(reason, set));
      current = previous = null;
      continue;
    }
    const before: Observation | null = previous;
    previous = set;
    if (before?.step?.blockIndex !== step.blockIndex || before.step.movementId !== step.movementId) {
      current = null;
      continue;
    }
    // Everything between the two sets has to match: the other movements of a round, and every rest.
    const from = before.step.index;
    const round = side.steps.slice(from + 1, step.index + 1).map((other) => ({ other, done: bySet.get(other) }));
    const describe = (withLoad: boolean) =>
      JSON.stringify(
        round.map(({ other, done }) => [
          done?.performed ? done.key : null,
          done?.result.reps,
          done?.result.durationSeconds,
          done?.result.distance,
          done?.result.boxHeight && Math.round(boxHeightCm(done.result.boxHeight)),
          side.steps[other.index - 1]!.restAfter.seconds,
          other.intervalSeconds,
          ...(withLoad ? [done?.load && loadKey(done.load)] : []),
        ]),
      );
    const work = describe(true);
    const cycle = activeElapsedMs({
      startedAt: before.performedAt,
      until: set.performedAt,
      pauses: side.session.pauses,
    });
    if (cycle < TREND_RULES.minCycleSeconds * 1000) {
      exclusions.push(exclude('set_time_unreliable', set));
      current = null;
      continue;
    }
    if (current && current.work === work) {
      current.sets.push(set);
      current.cycles.push(cycle);
      continue;
    }
    if (current) exclusions.push(exclude('work_varied', set));
    current = { work, shape: describe(false), sets: [before, set], cycles: [cycle] };
    runs.push(current);
  }

  let run: PaceRun | null = null;
  for (const { shape, sets, cycles } of runs) if (!run || cycles.length > run.cycles.length) run = { shape, sets, cycles };
  if (!run || run.sets.length < TREND_RULES.minRounds) return { run: null, exclusions };
  return { run: { ...run, shape: `${run.cycles.length} × ${run.shape}` }, exclusions };
}
