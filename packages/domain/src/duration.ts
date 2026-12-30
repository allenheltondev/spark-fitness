import { toMeters } from './measure';
import { flattenWorkout } from './steps';
import type { SetTarget, Workout } from './workout';

/** Rough pacing, used only for work the prescription does not time. */
export const SECONDS_PER_REP = 3;
export const SECONDS_PER_METER = 0.5;

const workSeconds = ({ durationSeconds, distance, reps }: SetTarget): number =>
  durationSeconds ?? (distance ? toMeters(distance) * SECONDS_PER_METER : (reps ?? 0) * SECONDS_PER_REP);

/** Work plus prescribed rest in canonical step order. Leaves out setup time, so it reads low. */
export function estimateWorkoutSeconds(workout: Workout): number {
  return flattenWorkout(workout).reduce((total, { target, restAfter }) => total + workSeconds(target) + restAfter.seconds, 0);
}

/** From the targets alone, whatever `estimatedMinutes` says. At least 1. */
export function estimateWorkoutMinutes(workout: Workout): number {
  return Math.max(1, Math.round(estimateWorkoutSeconds(workout) / 60));
}
