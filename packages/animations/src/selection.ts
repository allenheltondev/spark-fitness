import type { ClipDefinition, ClipManifest } from './manifest';
import type { Energy } from './types';

export type Random = () => number;

/** Mulberry32 over an FNV-1a hash of the seed. Returns values in [0, 1). */
export function createRandom(seed: string | number): Random {
  let state = 0x811c9dc5;
  for (const char of String(seed)) state = Math.imul(state ^ char.charCodeAt(0), 0x01000193);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ClipSelector {
  /** Weighted pick among clips for this energy that are off cooldown. */
  next(energy: Energy, nowMs: number): ClipDefinition | undefined;
  reset(): void;
}

export function createClipSelector(manifest: ClipManifest, seed: string | number): ClipSelector {
  let random = createRandom(seed);
  const selectedAt = new Map<string, number>();
  return {
    next(energy, nowMs) {
      const ready = manifest.clips.filter((clip) => {
        const last = selectedAt.get(clip.id);
        return clip.states.includes(energy) && (last === undefined || nowMs - last >= clip.cooldownMs);
      });
      let roll = random() * ready.reduce((sum, clip) => sum + clip.weight, 0);
      const clip = ready.find((candidate) => (roll -= candidate.weight) < 0) ?? ready.at(-1);
      if (clip) selectedAt.set(clip.id, nowMs);
      return clip;
    },
    reset() {
      random = createRandom(seed);
      selectedAt.clear();
    },
  };
}
