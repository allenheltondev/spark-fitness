import { flattenWorkout, workSeconds } from './steps';
import type { Workout } from './workout';

/** Work plus prescribed rest in canonical step order. Leaves out setup time, so it reads low. */
export function estimateWorkoutSeconds(workout: Workout): number {
  return flattenWorkout(workout).reduce((total, { target, restAfter }) => total + workSeconds(target) + restAfter.seconds, 0);
}

/** From the targets alone, whatever `estimatedMinutes` says. At least 1. */
export function estimateWorkoutMinutes(workout: Workout): number {
  return Math.max(1, Math.round(estimateWorkoutSeconds(workout) / 60));
}
