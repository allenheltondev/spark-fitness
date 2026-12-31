import { expect, it } from 'vitest';
import { estimateWorkoutMinutes, estimateWorkoutSeconds } from './duration';
import type { SetTarget, Workout } from './workout';

const target = (id: string, exercise: string, spec: Partial<SetTarget>): SetTarget => ({ id, exercise, restSeconds: 60, energy: 'chill', ...spec });

it('adds work and rest, with no rest after the last step, and ignores the stated time', () => {
  const push = 'push-up.standard.bodyweight';
  const row = 'row.steady.rower';
  const workout: Workout = {
    schemaVersion: 1,
    id: 'w',
    name: 'Synthetic',
    equipment: ['rower'],
    estimatedMinutes: 40,
    blocks: [
      { id: 'a', type: 'solo', rounds: 2, movements: [{ id: 'm', exercise: push, sets: [target('1', push, { reps: 10 }), target('2', push, { durationSeconds: 45 })] }] },
      { id: 'b', type: 'solo', rounds: 1, movements: [{ id: 'n', exercise: row, sets: [target('3', row, { distance: { value: 1, unit: 'km' } })] }] },
    ],
  };
  // 30 + 60, 45 + 60, 500 + 0
  expect(estimateWorkoutSeconds(workout)).toBe(695);
  expect(estimateWorkoutMinutes(workout)).toBe(12);
});
