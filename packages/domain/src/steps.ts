import { toMeters } from './measure';
import type { Block, BlockType, Movement, SetTarget, Workout } from './workout';

/** Why the rest after a step exists. `none` marks the end of the workout. */
export type RestKind = 'set' | 'transition' | 'round' | 'block' | 'none';

/** Where an athlete is in a workout. Rounds count from 1. */
export interface StepPosition {
  blockId: string;
  round: number;
  movementId: string;
  targetId: string;
}

export interface WorkoutStep extends StepPosition {
  index: number;
  blockIndex: number;
  blockType: BlockType;
  movementIndex: number;
  rounds: number;
  target: SetTarget;
  endsRound: boolean;
  endsBlock: boolean;
  /** In an interval block, the rest after a round is an estimate. The real one depends on how long the work takes. */
  restAfter: { kind: RestKind; seconds: number };
  /** Set in a block whose rounds start on a clock. */
  intervalSeconds?: number;
}

/** Rough pacing, used only for work the prescription does not time. */
export const SECONDS_PER_REP = 3;
export const SECONDS_PER_METER = 0.5;

export const workSeconds = ({ durationSeconds, distance, reps }: SetTarget): number =>
  durationSeconds ?? (distance ? toMeters(distance) * SECONDS_PER_METER : (reps ?? 0) * SECONDS_PER_REP);

/** One round without the rest that follows it: `timed` counts only what is prescribed in seconds. */
export function roundSeconds(block: Block, round: number): { timed: number; estimated: number } {
  let timed = 0;
  let estimated = 0;
  block.movements.forEach((movement: Movement, index) => {
    const target = movement.sets[round - 1];
    if (!target) return;
    const inside = block.type === 'solo' || index === block.movements.length - 1 ? 0 : Math.max(target.restSeconds, block.transitionSeconds);
    timed += (target.durationSeconds ?? 0) + inside;
    estimated += workSeconds(target) + inside;
  });
  return { timed, estimated };
}

/**
 * Canonical execution order: blocks in order, then rounds, then movements within a round.
 *
 * Set rest and block rest run at the same time, so the longer one applies. Round rest also
 * follows the last round, as recovery before the next block. Nothing follows the final step.
 */
export function flattenWorkout(workout: Workout): WorkoutStep[] {
  const steps: WorkoutStep[] = [];
  workout.blocks.forEach((block, blockIndex) => {
    for (let round = 1; round <= block.rounds; round += 1) {
      block.movements.forEach((movement: Movement, movementIndex) => {
        const target = movement.sets[round - 1];
        if (!target) throw new Error(`Movement ${movement.id} has no set for round ${round}`);
        const endsRound = movementIndex === block.movements.length - 1;
        const endsBlock = endsRound && round === block.rounds;
        const endsWorkout = endsBlock && blockIndex === workout.blocks.length - 1;
        steps.push({
          index: steps.length,
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          round,
          rounds: block.rounds,
          movementId: movement.id,
          movementIndex,
          targetId: target.id,
          target,
          endsRound,
          endsBlock,
          restAfter: endsWorkout ? { kind: 'none', seconds: 0 } : restAfter(block, target, round, endsRound, endsBlock),
          ...(block.intervalSeconds !== undefined && { intervalSeconds: block.intervalSeconds }),
        });
      });
    }
  });
  return steps;
}

function restAfter(block: Block, target: SetTarget, round: number, endsRound: boolean, endsBlock: boolean): WorkoutStep['restAfter'] {
  if (block.intervalSeconds !== undefined && endsRound && !endsBlock) {
    const left = block.intervalSeconds - roundSeconds(block, round).estimated;
    return { kind: block.type === 'solo' ? 'set' : 'round', seconds: Math.max(0, Math.round(left)) };
  }
  if (block.type === 'solo') return { kind: endsBlock ? 'block' : 'set', seconds: target.restSeconds };
  const blockRest = endsRound ? block.roundRestSeconds : block.transitionSeconds;
  return {
    kind: endsBlock ? 'block' : endsRound ? 'round' : 'transition',
    seconds: Math.max(target.restSeconds, blockRest),
  };
}

/** The step a position names, or undefined when the position does not fit this workout. */
export function findStep(steps: readonly WorkoutStep[], position: StepPosition): WorkoutStep | undefined {
  return steps.find(
    (step) =>
      step.targetId === position.targetId &&
      step.blockId === position.blockId &&
      step.movementId === position.movementId &&
      step.round === position.round,
  );
}

export function stepPosition({ blockId, round, movementId, targetId }: StepPosition): StepPosition {
  return { blockId, round, movementId, targetId };
}
