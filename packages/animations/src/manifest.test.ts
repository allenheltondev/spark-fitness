import { describe, expect, it } from 'vitest';
import { DEFAULT_MANIFEST, POSED_MANIFEST } from './clips';
import { validateManifest, type ClipDefinition } from './manifest';
import { ENERGIES } from './types';

const clip: ClipDefinition = {
  id: 'a',
  label: 'A',
  atlas: { src: 'a.png', frameWidth: 10, frameHeight: 10, columns: 4 },
  frames: 8,
  fps: 8,
  anchor: { x: 0.5, y: 1 },
  states: ['chill'],
  durationMs: 1000,
  interruptible: true,
  weight: 1,
  cooldownMs: 0,
  fallback: 'static',
};
const errorsFor = (...clips: unknown[]) => {
  const result = validateManifest({ version: 1, clips });
  return result.ok ? [] : result.errors;
};

describe('validateManifest', () => {
  it('accepts the built-in manifest, which covers every energy', () => {
    for (const manifest of [DEFAULT_MANIFEST, POSED_MANIFEST]) {
      expect(validateManifest(manifest).ok).toBe(true);
      for (const energy of ENERGIES) {
        expect(manifest.clips.some((c) => c.states.includes(energy))).toBe(true);
      }
    }
  });

  it('accepts a sprite clip and a fallback chain', () => {
    expect(errorsFor(clip, { ...clip, id: 'b', fallback: 'a' })).toEqual([]);
  });

  it('rejects the wrong envelope', () => {
    expect(validateManifest({ clips: [] }).ok).toBe(false);
    expect(validateManifest(null).ok).toBe(false);
  });

  it.each<[string, Partial<Record<keyof ClipDefinition, unknown>>, RegExp]>([
    ['frames', { frames: 0 }, /frames/],
    ['fps', { fps: -1 }, /fps/],
    ['anchor', { anchor: { x: 2, y: 0 } }, /anchor/],
    ['states', { states: ['furious'] }, /states/],
    ['duration', { durationMs: 9000 }, /frames \/ fps/],
    ['interruptible', { interruptible: 'yes' }, /interruptible/],
    ['weight', { weight: 0 }, /weight/],
    ['cooldown', { cooldownMs: -5 }, /cooldownMs/],
    ['atlas', { atlas: { src: 'a.png' } }, /atlas/],
    ['moment', { moment: 'lunch' }, /moment/],
    ['prop', { prop: 'anvil' }, /prop/],
    ['emotions', { emotions: [] }, /emotions/],
    ['fallback target', { fallback: 'missing' }, /does not exist/],
    ['fallback cycle', { fallback: 'a' }, /cycle/],
  ])('rejects a bad %s', (_name, change, message) => {
    expect(errorsFor({ ...clip, ...change }).join('\n')).toMatch(message);
  });

  it('rejects duplicate ids', () => {
    expect(errorsFor(clip, clip).join()).toMatch(/duplicate/);
  });
});
