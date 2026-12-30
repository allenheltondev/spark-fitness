import { describe, expect, it } from 'vitest';
import { DEFAULT_MANIFEST } from './clips';
import type { ClipDefinition, ClipManifest } from './manifest';
import { createClipSelector, createRandom } from './selection';
import type { Energy } from './types';

const run = (seed: string, energy: Energy = 'chill', count = 20) => {
  const selector = createClipSelector(DEFAULT_MANIFEST, seed);
  return Array.from({ length: count }, (_, i) => selector.next(energy, i * 10_000)?.id);
};
const base = DEFAULT_MANIFEST.clips[0]!;
const manifest = (...clips: Partial<ClipDefinition>[]): ClipManifest => ({
  version: 1,
  clips: clips.map((c) => ({ ...base, cooldownMs: 0, states: ['chill'], ...c })),
});

describe('seeded selection', () => {
  it('reproduces a sequence for a seed and differs between seeds', () => {
    expect(run('a')).toEqual(run('a'));
    expect(run('a')).not.toEqual(run('b'));
  });

  it('keeps the random stream in [0, 1)', () => {
    const random = createRandom(42);
    for (let i = 0; i < 1000; i++) {
      const value = random();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('only selects clips for the energy', () => {
    expect(run('x', 'ember').every((id) => id?.startsWith('ember'))).toBe(true);
  });

  it('follows weights', () => {
    const selector = createClipSelector(manifest({ id: 'often', weight: 9 }, { id: 'rare', weight: 1 }), 'w');
    const picks = Array.from({ length: 2000 }, (_, i) => selector.next('chill', i)?.id);
    const share = picks.filter((id) => id === 'often').length / picks.length;
    expect(share).toBeGreaterThan(0.86);
    expect(share).toBeLessThan(0.94);
  });

  it('honours cooldowns, returning nothing when every clip is cooling', () => {
    const selector = createClipSelector(
      manifest({ id: 'a', cooldownMs: 100 }, { id: 'b', cooldownMs: 100 }),
      's',
    );
    const first = selector.next('chill', 0)?.id;
    const second = selector.next('chill', 50)?.id;
    expect(second).not.toBe(first);
    expect(selector.next('chill', 60)).toBeUndefined();
    expect(selector.next('chill', 100)?.id).toBe(first);
  });

  it('reset restarts the sequence and clears cooldowns', () => {
    const selector = createClipSelector(DEFAULT_MANIFEST, 'r');
    const first = [selector.next('chill', 0)?.id, selector.next('chill', 1)?.id];
    selector.reset();
    expect([selector.next('chill', 0)?.id, selector.next('chill', 1)?.id]).toEqual(first);
  });
});
