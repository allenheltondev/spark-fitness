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
  restAfter: { kind: RestKind; seconds: number };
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
          restAfter: endsWorkout ? { kind: 'none', seconds: 0 } : restAfter(block, target, endsRound, endsBlock),
        });
      });
    }
  });
  return steps;
}

function restAfter(block: Block, target: SetTarget, endsRound: boolean, endsBlock: boolean): WorkoutStep['restAfter'] {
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
