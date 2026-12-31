import { estimateWorkoutMinutes, fixtures } from '@spark/domain';
import { expect, it } from 'vitest';
import { estimateMinutes, requiredEquipment } from './estimate';
import { summarizeTargets } from './format';

const workout = fixtures.buildStrengthWorkout();

it('prefers the coach’s duration, and otherwise takes the shared estimate', () => {
  const { estimatedMinutes: _, ...untimed } = workout;
  expect(estimateMinutes({ ...workout, estimatedMinutes: 40 })).toBe(40);
  expect(estimateMinutes(untimed)).toBe(estimateWorkoutMinutes(untimed));
});

it('lists declared equipment and what movements need, once each', () => {
  const own = requiredEquipment({ ...workout, equipment: [] });
  expect(own).toContain('barbell');
  expect(new Set(own).size).toBe(own.length);
  expect(requiredEquipment({ ...workout, equipment: ['box', 'barbell'] })).toEqual(['box', 'barbell', ...own.filter((item) => item !== 'barbell')]);
});

it('summarizes each kind of measure and bodyweight loads', () => {
  const [, pair, circuit] = fixtures.buildAthleticWorkout().blocks;
  expect(summarizeTargets(pair!.movements[1]!)).toBe('5 / 6 / 8 reps · Bodyweight + 10 lb to Bodyweight − 20 lb');
  expect(summarizeTargets(circuit!.movements[0]!)).toBe('30 s / 40 s');
  expect(summarizeTargets(circuit!.movements[2]!)).toBe('200 m / 250 m');
});
