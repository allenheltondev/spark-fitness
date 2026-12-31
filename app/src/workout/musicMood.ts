import { flattenWorkout, type SetTarget, type Workout, type WorkoutStep } from '@spark/domain';
import type { MusicMood } from '../musicSlot';

const MOODS: Record<SetTarget['energy'], MusicMood> = {
  chill: 'easy',
  excited: 'working',
  determined: 'working',
  ember: 'all-out',
  ignition: 'all-out',
};
const HARDEST_FIRST: readonly MusicMood[] = ['all-out', 'working', 'easy'];

type Step = Pick<WorkoutStep, 'blockId' | 'targetId'> & { target: Pick<SetTarget, 'role' | 'energy'> };

/**
 * From the effort the coach programmed, never from how a set went. A warm-up set is easy. Every other set
 * takes the mood of the hardest one in its block, so that music does not change from set to set.
 */
export function musicMood(steps: readonly Step[], { blockId, target }: Step): MusicMood {
  if (target.role === 'warmup') return 'easy';
  const moods = steps.filter((step) => step.blockId === blockId && step.target.role !== 'warmup').map((step) => MOODS[step.target.energy]);
  return HARDEST_FIRST.find((mood) => moods.includes(mood))!;
}

/** What the workout opens with. */
export function openingMood(workout: Workout): MusicMood {
  const steps = flattenWorkout(workout);
  return steps[0] ? musicMood(steps, steps[0]) : 'working';
}

/** The mood of the next set, if it is another one than that of the set just done. */
export function moodChange(steps: readonly Step[], lastTargetId: string | undefined, next: Step): MusicMood | undefined {
  const last = steps.find(({ targetId }) => targetId === lastTargetId);
  if (!last) return undefined;
  const mood = musicMood(steps, next);
  return mood === musicMood(steps, last) ? undefined : mood;
}
