import { flattenWorkout, getExercise, toMeters, type Equipment, type SetTarget, type Workout } from '@spark/domain';

/** Rough pacing assumptions, only for work the prescription does not time. */
export const SECONDS_PER_REP = 3;
export const SECONDS_PER_METER = 0.5;

const workSeconds = (target: SetTarget) =>
  target.durationSeconds ??
  (target.distance ? toMeters(target.distance) * SECONDS_PER_METER : (target.reps ?? 0) * SECONDS_PER_REP);

/** Work plus prescribed rest over the canonical step order. Ignores setup time. */
export function estimateSeconds(workout: Workout): number {
  return flattenWorkout(workout).reduce((total, step) => total + workSeconds(step.target) + step.restAfter.seconds, 0);
}

/** The coach's figure when there is one, matching the calendar; otherwise derived from the targets. */
export function estimateMinutes(workout: Workout): number {
  return workout.estimatedMinutes ?? Math.max(1, Math.round(estimateSeconds(workout) / 60));
}

/** Everything to have at hand, including what the movements themselves need. */
export function requiredEquipment(workout: Workout): Equipment[] {
  const needed = new Set(workout.equipment);
  for (const block of workout.blocks) {
    for (const movement of block.movements) getExercise(movement.exercise)?.equipment.forEach((item) => needed.add(item));
  }
  return [...needed];
}
