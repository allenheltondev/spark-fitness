import { fixtures } from '@spark/domain';
import { expect, it } from 'vitest';
import { musicMood, openingMood } from './musicMood';

it.each([
  ['chill', undefined, 'easy'],
  ['excited', 'work', 'working'],
  ['determined', undefined, 'working'],
  ['ember', 'work', 'all-out'],
  ['ignition', undefined, 'all-out'],
  ['ignition', 'warmup', 'easy'],
] as const)('hears %s %s as %s', (energy, role, mood) => {
  expect(musicMood({ energy, role })).toBe(mood);
});

it('opens with the first set, not the hardest', () => {
  expect(openingMood(fixtures.buildStrengthWorkout())).toBe('easy');
});
