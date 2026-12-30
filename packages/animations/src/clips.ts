import type { ClipManifest, ClipDefinition, Motion } from './manifest';
import type { Energy } from './types';

const posed = (
  id: string,
  label: string,
  energy: Energy,
  motion: Motion,
  durationMs: number,
  weight: number,
  cooldownMs: number,
): ClipDefinition => ({
  id,
  label,
  motion,
  frames: 1,
  fps: 1,
  anchor: { x: 0.5, y: 0.9 },
  states: [energy],
  durationMs,
  loop: true,
  interruptible: true,
  weight,
  cooldownMs,
  fallback: 'static',
});

/** Clips that move the static SVG poses until sprite atlases replace them (issue #12). */
export const DEFAULT_MANIFEST: ClipManifest = {
  version: 1,
  clips: [
    posed('chill-sip', 'Sipping a drink', 'chill', 'breathe', 3200, 3, 6000),
    posed('chill-sway', 'Swaying', 'chill', 'shake', 2800, 1, 8000),
    posed('excited-bounce', 'Bouncing', 'excited', 'bounce', 900, 3, 3000),
    posed('excited-wiggle', 'Wiggling', 'excited', 'shake', 700, 1, 5000),
    posed('determined-brace', 'Bracing', 'determined', 'strain', 1600, 3, 4000),
    posed('determined-breath', 'Taking a breath', 'determined', 'breathe', 2200, 2, 4000),
    posed('ember-burn', 'Smouldering', 'ember', 'flicker', 1100, 3, 3000),
    posed('ember-pace', 'Pacing', 'ember', 'shake', 1400, 1, 6000),
    posed('ignition-blaze', 'Blazing', 'ignition', 'flicker', 700, 3, 2000),
    posed('ignition-rumble', 'Rumbling', 'ignition', 'shake', 450, 2, 4000),
  ],
};
