import { fixtures, flattenWorkout } from '@spark/domain';
import { expect, it } from 'vitest';
import { moodChange, musicChange, musicMood, openingMood } from './musicMood';

it.each([
  ['chill', undefined, 'easy'],
  ['excited', 'work', 'working'],
  ['determined', undefined, 'working'],
  ['ember', 'work', 'all-out'],
  ['ignition', undefined, 'all-out'],
  ['ignition', 'warmup', 'easy'],
] as const)('hears %s %s as %s', (energy, role, mood) => {
  const step = { blockId: 'b', targetId: 't', target: { energy, role } };
  expect(musicMood([step], step)).toBe(mood);
});

const strength = flattenWorkout(fixtures.buildStrengthWorkout());
/** The sets that a change comes before, when every set is done in order. */
const changes = (steps: typeof strength) =>
  steps.flatMap((next, index) => {
    const mood = moodChange(steps, steps[index - 1]?.targetId, next);
    return mood ? [`${next.targetId}: ${mood}`] : [];
  });

it('opens with the warm-up, then changes once per block and not from set to set', () => {
  expect(openingMood(fixtures.buildStrengthWorkout())).toBe('easy');
  expect(changes(strength)).toEqual(['squat-2: all-out', 'bench-1: working']);
  expect(changes(flattenWorkout(fixtures.buildAthleticWorkout()))).toEqual(['incline-1: all-out']);
});

it('compares with the set just done, in whatever order', () => {
  const step = (id: string) => strength.find(({ targetId }) => targetId === id)!;
  expect(moodChange(strength, 'bench-1', step('squat-3'))).toBe('all-out');
  expect(moodChange(strength, undefined, step('squat-2'))).toBeUndefined();
});

it('names a change the same each time, and during a set only when no rest came before it', () => {
  const step = (id: string) => strength.find(({ targetId }) => targetId === id)!;
  const change = (resting: boolean, steps = strength) => musicChange('s', steps, 'squat-1', step('squat-2'), resting);
  expect(change(true)).toEqual({ key: 's squat-1 squat-2', mood: 'all-out', resting: true });
  expect(change(false)).toBeUndefined();
  const restless = strength.map((each) => ({ ...each, restAfter: { kind: 'none' as const, seconds: 0 } }));
  expect(change(false, restless)).toEqual({ key: 's squat-1 squat-2', mood: 'all-out', resting: false });
  expect(musicChange('s', strength, 'squat-2', step('squat-3'), true)).toBeUndefined();
});
