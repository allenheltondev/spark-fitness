import type { SparkProp } from './art/SparkPose';
import { EMOTIONS, ENERGIES, type Emotion, type Energy } from './types';

export const MOTIONS = ['breathe', 'bounce', 'strain', 'flicker', 'shake'] as const;
export type Motion = (typeof MOTIONS)[number];

/** Situations with their own clips. Clips without a moment are the ambient ones played during training. */
export const MOMENTS = ['water-break', 'celebration', 'record', 'rest-day', 'sleep-tap'] as const;
export type Moment = (typeof MOMENTS)[number];

export type ClipProp = Exclude<SparkProp, 'none'>;
const CLIP_PROPS: readonly ClipProp[] = ['barbell', 'dumbbell', 'kettlebell'];

/** A grid of equal frames, read left to right, top to bottom. */
export interface Atlas {
  src: string;
  frameWidth: number;
  frameHeight: number;
  columns: number;
}

export interface ClipDefinition {
  id: string;
  /** Short description used for the screen-reader and reduced-motion cue. */
  label: string;
  /** Sprite art. Without it the clip moves the static pose using `motion`. */
  atlas?: Atlas;
  motion?: Motion;
  frames: number;
  fps: number;
  /** Point of the frame, as fractions of its size, that sits on a stage anchor. */
  anchor: { x: number; y: number };
  /** Energies the clip may play for. */
  states: Energy[];
  moment?: Moment;
  /** Equipment drawn into the art. Omit for a neutral pose. */
  prop?: ClipProp;
  /** Moods the baked-in face can stand for. Omit if any mood will do. */
  emotions?: Emotion[];
  durationMs: number;
  loop?: boolean;
  interruptible: boolean;
  /** Relative selection weight. */
  weight: number;
  /** Time after selection during which the clip is not selected again. */
  cooldownMs: number;
  /** Another clip id to use if the atlas cannot load, or `static` for the static pose. */
  fallback: string;
}

export interface ClipManifest {
  version: 1;
  clips: ClipDefinition[];
}

export type ManifestResult = { ok: true; manifest: ClipManifest } | { ok: false; errors: string[] };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;
const isCount = (value: unknown): value is number => isPositive(value) && Number.isInteger(value);
const isFraction = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1;

function clipErrors(clip: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const check = (ok: boolean, message: string) => {
    if (!ok) errors.push(message);
  };
  const { atlas, anchor, states, motion, frames, fps, durationMs, cooldownMs } = clip;
  check(isText(clip.id) && clip.id !== 'static', 'id must be a non-empty string other than "static"');
  check(isText(clip.label), 'label is required');
  check(isCount(frames), 'frames must be a positive integer');
  check(isPositive(fps), 'fps must be positive');
  check(isPositive(durationMs), 'durationMs must be positive');
  check(isObject(anchor) && isFraction(anchor.x) && isFraction(anchor.y), 'anchor x and y must be between 0 and 1');
  check(
    Array.isArray(states) && states.length > 0 && states.every((s) => ENERGIES.includes(s as Energy)),
    'states must list at least one known energy',
  );
  check(clip.moment === undefined || MOMENTS.includes(clip.moment as Moment), 'unknown moment');
  check(clip.prop === undefined || CLIP_PROPS.includes(clip.prop as ClipProp), 'unknown prop');
  check(
    clip.emotions === undefined ||
      (Array.isArray(clip.emotions) && clip.emotions.length > 0 && clip.emotions.every((e) => EMOTIONS.includes(e as Emotion))),
    'emotions must list known emotions',
  );
  check(typeof clip.interruptible === 'boolean', 'interruptible must be a boolean');
  check(clip.loop === undefined || typeof clip.loop === 'boolean', 'loop must be a boolean');
  check(isPositive(clip.weight), 'weight must be positive');
  check(typeof cooldownMs === 'number' && cooldownMs >= 0, 'cooldownMs must be zero or more');
  check(isText(clip.fallback), 'fallback is required');
  check(motion === undefined || MOTIONS.includes(motion as Motion), 'unknown motion');
  if (atlas !== undefined) {
    check(
      isObject(atlas) &&
        isText(atlas.src) &&
        isCount(atlas.frameWidth) &&
        isCount(atlas.frameHeight) &&
        isCount(atlas.columns),
      'atlas needs src, frameWidth, frameHeight and columns',
    );
    if (isCount(frames) && isPositive(fps) && isPositive(durationMs)) {
      check(Math.abs(durationMs - (frames / fps) * 1000) <= 1000 / fps, 'durationMs must match frames / fps');
    }
  }
  return errors;
}

export function validateManifest(input: unknown): ManifestResult {
  if (!isObject(input) || input.version !== 1 || !Array.isArray(input.clips)) {
    return { ok: false, errors: ['manifest must be { version: 1, clips: [...] }'] };
  }
  const errors: string[] = [];
  const clips = new Map<string, Record<string, unknown>>();
  input.clips.forEach((clip: unknown, index) => {
    if (!isObject(clip)) {
      errors.push(`clips[${index}]: must be an object`);
      return;
    }
    const name = isText(clip.id) ? clip.id : `clips[${index}]`;
    errors.push(...clipErrors(clip).map((message) => `${name}: ${message}`));
    if (!isText(clip.id)) return;
    if (clips.has(clip.id)) errors.push(`${name}: duplicate id`);
    clips.set(clip.id, clip);
  });
  for (const [id, clip] of clips) {
    const seen = new Set([id]);
    let next = clip.fallback;
    while (isText(next) && next !== 'static') {
      const target = clips.get(next);
      if (!target || seen.has(next)) {
        errors.push(`${id}: fallback ${target ? 'forms a cycle' : `"${next}" does not exist`}`);
        break;
      }
      seen.add(next);
      next = target.fallback;
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, manifest: input as unknown as ClipManifest };
}
