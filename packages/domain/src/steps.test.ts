import { describe, expect, it } from 'vitest';
import { findStep, fixtures, flattenWorkout, stepPosition } from './index';

const summary = (blockId: string, steps: ReturnType<typeof flattenWorkout>) =>
  steps.filter((s) => s.blockId === blockId).map((s) => [s.targetId, s.round, s.restAfter.kind, s.restAfter.seconds]);

describe('flattenWorkout', () => {
  const steps = flattenWorkout(fixtures.buildAthleticWorkout());

  it('runs solo sets in order with their own rest', () => {
    expect(summary('warmup', steps)).toEqual([
      ['band-1', 1, 'set', 30],
      ['band-2', 2, 'block', 30],
    ]);
  });

  it('alternates superset movements, then rests after the round', () => {
    expect(summary('pair', steps)).toEqual([
      ['incline-1', 1, 'transition', 15],
      ['pullup-1', 1, 'round', 90],
      ['incline-2', 2, 'transition', 15],
      ['pullup-2', 2, 'round', 90],
      ['incline-3', 3, 'transition', 15],
      ['pullup-3', 3, 'block', 90],
    ]);
  });

  it('runs every circuit station each round and ends without rest', () => {
    expect(summary('circuit', steps)).toEqual([
      ['ropes-1', 1, 'transition', 10],
      ['swing-1', 1, 'transition', 10],
      ['erg-1', 1, 'round', 60],
      ['ropes-2', 2, 'transition', 10],
      ['swing-2', 2, 'transition', 10],
      ['erg-2', 2, 'none', 0],
    ]);
    expect(steps.map((s) => s.index)).toEqual(steps.map((_, i) => i));
    expect(steps.filter((s) => s.endsBlock).map((s) => s.targetId)).toEqual(['band-2', 'pullup-3', 'erg-2']);
  });

  it('uses the longer of set rest and block rest', () => {
    const workout = fixtures.buildAthleticWorkout();
    const first = workout.blocks[1]?.movements[0]?.sets[0];
    if (!first) throw new Error('fixture changed');
    first.restSeconds = 40;
    expect(flattenWorkout(workout)[2]?.restAfter).toEqual({ kind: 'transition', seconds: 40 });
  });

  it('refuses a workout with a missing set', () => {
    const workout = fixtures.buildAthleticWorkout();
    workout.blocks[0]?.movements[0]?.sets.pop();
    expect(() => flattenWorkout(workout)).toThrow(/no set for round 2/);
  });

  it('finds a step by position and rejects one that does not fit', () => {
    const step = steps[5];
    if (!step) throw new Error('fixture changed');
    expect(findStep(steps, stepPosition(step))).toBe(step);
    expect(findStep(steps, { ...stepPosition(step), round: 3 })).toBeUndefined();
  });
});
