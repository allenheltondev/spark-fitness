import { estimateWorkoutMinutes, getExercise, type Equipment, type Workout } from '@spark/domain';

/** The coach's figure when there is one, matching the calendar; otherwise derived from the targets. */
export function estimateMinutes(workout: Workout): number {
  return workout.estimatedMinutes ?? estimateWorkoutMinutes(workout);
}

/** Everything to have at hand, including what the movements themselves need. */
export function requiredEquipment(workout: Workout): Equipment[] {
  const needed = new Set(workout.equipment);
  for (const block of workout.blocks) {
    for (const movement of block.movements) getExercise(movement.exercise)?.equipment.forEach((item) => needed.add(item));
  }
  return [...needed];
}
