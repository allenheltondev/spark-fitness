import type { ClipManifest, ClipDefinition, Motion } from './manifest';
import { ENERGIES, type Energy } from './types';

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

/** Atlas-free clips that move the static SVG poses. */
export const POSED_MANIFEST: ClipManifest = {
  version: 1,
  clips: [
    posed('chill-sip', 'Sipping a drink', 'chill', 'breathe', 3200, 3, 6000),
    posed('chill-sway', 'Swaying', 'chill', 'shake', 2800, 1, 8000),
    posed('excited-bounce', 'Bouncing', 'excited', 'bounce', 900, 3, 3000),
    posed('excited-wiggle', 'Wiggling', 'excited', 'shake', 700, 1, 5000),
    posed('determined-brace', 'Bracing', 'determined', 'strain', 1600, 3, 4000),
    posed('determined-breath', 'Taking a breath', 'determined', 'breathe', 2200, 2, 4000),
    posed('ember-burn', 'Throwing fiery punches', 'ember', 'flicker', 1100, 3, 3000),
    posed('ember-pace', 'Pacing', 'ember', 'shake', 1400, 1, 6000),
    posed('ignition-blaze', 'Blazing', 'ignition', 'flicker', 700, 3, 2000),
    posed('ignition-rumble', 'Rumbling', 'ignition', 'shake', 450, 2, 4000),
  ],
};

/** Default cell dimensions for full-size illustrated sheets. */
export const SPRITE_SHEET = { frameWidth: 242, frameHeight: 264, columns: 4 } as const;

type SpriteOptions = Pick<ClipDefinition, 'states' | 'frames' | 'fps'> &
  Partial<Pick<ClipDefinition, 'moment' | 'prop' | 'emotions' | 'loop' | 'interruptible' | 'weight' | 'cooldownMs' | 'fallback'>>;

function sprite(id: string, label: string, options: SpriteOptions): ClipDefinition {
  return {
    id,
    label,
    atlas: { src: `/sprites/${id}.png`, ...SPRITE_SHEET },
    // Frames share the static pose's canvas, so its bottom centre is the anchor.
    anchor: { x: 0.5, y: 1 },
    durationMs: Math.round((options.frames / options.fps) * 1000),
    loop: true,
    interruptible: true,
    weight: 24,
    cooldownMs: 0,
    fallback: 'static',
    ...options,
  };
}

const ALL: Energy[] = [...ENERGIES];
const LIFTING = { states: ['determined'] as Energy[], emotions: ['neutral' as const, 'focused' as const] };
const RARE = { weight: 1, cooldownMs: 90_000, loop: false };

/** The product manifest. Every clip falls back, eventually, to the static pose. */
export const DEFAULT_MANIFEST: ClipManifest = {
  version: 1,
  clips: [
    sprite('idle', 'Waving hello', { states: ['chill'], emotions: ['neutral', 'happy'], frames: 16, fps: 12 }),
    sprite('excited', 'Bouncing', { states: ['excited'], emotions: ['neutral', 'happy'], frames: 16, fps: 18 }),
    sprite('determined', 'Bracing with golden Grit', { ...LIFTING, frames: 16, fps: 15 }),
    sprite('ember', 'Throwing fiery punches', { states: ['ember'], emotions: ['neutral', 'focused'], frames: 16, fps: 18 }),
    sprite('ignition', 'Blazing through cracked armor', { states: ['ignition'], emotions: ['neutral', 'focused'], frames: 16, fps: 16 }),
    sprite('ignition-barbell', 'Pressing a barbell overhead', {
      states: ['ignition'], emotions: ['neutral', 'focused'], prop: 'barbell', frames: 16, fps: 14,
    }),
    sprite('ember-kettlebell', 'Lifting a kettlebell', {
      states: ['ember'], emotions: ['neutral', 'focused'], prop: 'kettlebell', frames: 16, fps: 14,
    }),
    sprite('lift-barbell', 'Pulling a barbell', { ...LIFTING, prop: 'barbell', frames: 10, fps: 12 }),
    sprite('lift-dumbbell', 'Curling dumbbells', { ...LIFTING, prop: 'dumbbell', frames: 10, fps: 12 }),
    sprite('lift-kettlebell', 'Squatting with a kettlebell', { ...LIFTING, prop: 'kettlebell', frames: 8, fps: 11 }),
    sprite('water-break', 'Taking a water break', { moment: 'water-break', states: ALL, emotions: ['happy'], frames: 16, fps: 12 }),
    sprite('celebration', 'Celebrating', { moment: 'celebration', states: ALL, emotions: ['proud'], frames: 16, fps: 16, loop: false }),
    sprite('record-sneeze', 'New record: Spark sneezes his armor off', {
      moment: 'record',
      states: ALL,
      emotions: ['proud'],
      frames: 16,
      fps: 12,
      loop: false,
      interruptible: false,
      fallback: 'celebration',
    }),
    sprite('rest-hammock', 'Dozing in a hammock', { moment: 'rest-day', states: ['chill'], emotions: ['sleepy'], frames: 8, fps: 6 }),
    sprite('rest-coffee', 'Having a slow coffee', { moment: 'rest-day', states: ['chill'], emotions: ['happy'], frames: 12, fps: 8 }),
    sprite('rest-nap', 'Napping', { moment: 'rest-day', states: ['chill'], emotions: ['sleepy'], frames: 20, fps: 8 }),
    sprite('rest-hammock-side-eye', 'A sleepy side-eye from the hammock', { moment: 'sleep-tap', states: ['chill'], emotions: ['neutral'], frames: 8, fps: 8, loop: false }),
    sprite('rest-nap-side-eye', 'A sleepy side-eye', { moment: 'sleep-tap', states: ['chill'], emotions: ['neutral'], frames: 16, fps: 14, loop: false }),
    sprite('rare-hiccup', 'Hiccuping up a tiny spark', { ...RARE, states: ['chill'], emotions: ['neutral', 'happy'], frames: 8, fps: 12, fallback: 'idle' }),
    sprite('rare-wink', 'Winking', { ...RARE, states: ['excited'], emotions: ['neutral', 'happy'], frames: 8, fps: 12, fallback: 'excited' }),
    sprite('rare-flex', 'Flexing', { ...RARE, states: ['determined'], emotions: ['neutral', 'focused'], frames: 8, fps: 12, fallback: 'determined' }),
  ],
};
