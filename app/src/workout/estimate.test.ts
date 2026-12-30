import { fixtures, type SetTarget, type Workout } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { estimateMinutes, estimateSeconds, requiredEquipment } from './estimate';
import { summarizeTargets } from './format';

const target = (id: string, spec: Partial<SetTarget>): SetTarget => ({
  id,
  exercise: 'push-up.standard.bodyweight',
  restSeconds: 0,
  energy: 'chill',
  ...spec,
});

const workout: Workout = {
  schemaVersion: 1,
  id: 'w',
  name: 'Synthetic',
  equipment: [],
  blocks: [
    {
      id: 'a',
      type: 'solo',
      rounds: 2,
      movements: [
        { id: 'm', exercise: 'push-up.standard.bodyweight', sets: [target('1', { reps: 10, restSeconds: 60 }), target('2', { durationSeconds: 45, restSeconds: 60 })] },
      ],
    },
    {
      id: 'b',
      type: 'solo',
      rounds: 1,
      movements: [{ id: 'n', exercise: 'row.steady.rower', sets: [target('3', { distance: { value: 1, unit: 'km' }, restSeconds: 90 })] }],
    },
  ],
};

describe('duration', () => {
  it('adds work and rest, with no rest after the last step', () => {
    // 30 + 60, 45 + 60, 500 + 0
    expect(estimateSeconds(workout)).toBe(695);
    expect(estimateMinutes(workout)).toBe(12);
  });

  it('prefers the coach’s figure', () => {
    expect(estimateMinutes({ ...workout, estimatedMinutes: 40 })).toBe(40);
  });
});

it('lists declared equipment and what movements need, once each', () => {
  expect(requiredEquipment({ ...workout, equipment: ['box', 'rower'] })).toEqual(['box', 'rower']);
  expect(requiredEquipment(workout)).toEqual(['rower']);
});

it('summarizes each kind of measure and bodyweight loads', () => {
  const [, pair, circuit] = fixtures.buildAthleticWorkout().blocks;
  expect(summarizeTargets(pair!.movements[1]!)).toBe('5 / 6 / 8 reps · Bodyweight + 10 lb to Bodyweight − 20 lb');
  expect(summarizeTargets(circuit!.movements[0]!)).toBe('30 s / 40 s');
  expect(summarizeTargets(circuit!.movements[2]!)).toBe('200 m / 250 m');
});
