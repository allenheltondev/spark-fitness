import type { Atlas, ClipDefinition, ClipManifest, Motion } from './manifest';

export type AtlasLoader = (atlas: Atlas, frames: number) => Promise<void>;

/** Playback is relative to the grid, so a device may hold the same sheet at another resolution, from before or after an update. */
function fitsGrid({ naturalWidth, naturalHeight }: HTMLImageElement, atlas: Atlas, frames: number) {
  const width = atlas.frameWidth * atlas.columns;
  const height = atlas.frameHeight * Math.ceil(frames / atlas.columns);
  return naturalWidth > 0 && Math.abs((naturalWidth * height) / width - naturalHeight) < 1;
}

export const loadImageAtlas: AtlasLoader = (atlas, frames) =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () =>
      fitsGrid(image, atlas, frames)
        ? resolve()
        : reject(new Error(`Sprite atlas dimensions do not match the frame grid`));
    image.onerror = () => reject(new Error(`Sprite atlas failed to load: ${atlas.src}`));
    image.src = atlas.src;
  });

const MOTION_KEYFRAMES: Record<Motion, Keyframe[]> = {
  breathe: [{ transform: 'scale(1)' }, { transform: 'scale(1.03, 0.97)' }, { transform: 'scale(1)' }],
  bounce: [
    { transform: 'translateY(0) scale(1.05, 0.93)' },
    { transform: 'translateY(-9%) scale(0.97, 1.04)' },
    { transform: 'translateY(0) scale(1.05, 0.93)' },
  ],
  strain: [
    { transform: 'translateY(0) scale(1)' },
    { transform: 'translateY(2%) scale(1.04, 0.95)' },
    { transform: 'translateY(0) scale(1)' },
  ],
  flicker: [{ transform: 'scale(1)' }, { transform: 'scale(0.98, 1.035)' }, { transform: 'scale(1)' }],
  shake: [
    { transform: 'rotate(0deg)' },
    { transform: 'rotate(-3deg)' },
    { transform: 'rotate(3deg)' },
    { transform: 'rotate(0deg)' },
  ],
};

export function atlasKeyframes(clip: ClipDefinition & { atlas: Atlas }): Keyframe[] {
  const { columns } = clip.atlas;
  const rows = Math.ceil(clip.frames / columns);
  const percent = (index: number, count: number) => (count > 1 ? (index / (count - 1)) * 100 : 0);
  const at = (frame: number) =>
    `${percent(frame % columns, columns)}% ${percent(Math.floor(frame / columns), rows)}%`;
  const keyframes: Keyframe[] = Array.from({ length: clip.frames }, (_, frame) => ({
    backgroundPosition: at(frame),
    offset: frame / clip.frames,
    easing: 'steps(1, end)',
  }));
  keyframes.push({ backgroundPosition: at(clip.frames - 1), offset: 1 });
  return keyframes;
}

export interface PlayTargets {
  /** Box that shows atlas frames. */
  sprite: HTMLElement;
  /** Static pose, moved by `motion` clips. */
  pose: Element;
}

export interface PlayResult {
  status: 'sprite' | 'motion' | 'static' | 'reduced-motion' | 'rejected' | 'cancelled';
  clip?: ClipDefinition;
  /** True when an atlas failed to load on the way to this result. */
  missingSprite: boolean;
}

export interface Point {
  /** Fractions of the positioned parent. */
  x: number;
  y: number;
}

export interface ControllerOptions {
  loadAtlas?: AtlasLoader | undefined;
  reducedMotion?: () => boolean;
  /** Called when a non-looping clip finishes without being cancelled. */
  onFinish?: (clip: ClipDefinition) => void;
}

/** Owns the animations of one character. `cancel` on navigation, unmount or interruption. */
export class AnimationController {
  private generation = 0;
  private clipAnimation: Animation | undefined;
  private travelAnimation: Animation | undefined;
  private locked = false;
  private disposed = false;

  constructor(private readonly options: ControllerOptions = {}) {}

  /** Starts a clip. Rejected while a non-interruptible clip is still running. */
  async play(
    targets: PlayTargets,
    clip: ClipDefinition | undefined,
    manifest: ClipManifest,
  ): Promise<PlayResult> {
    if (this.disposed) return { status: 'cancelled', missingSprite: false };
    if (this.locked) return { status: 'rejected', missingSprite: false };
    this.stopClip();
    const generation = this.generation;
    if (this.options.reducedMotion?.()) {
      return { status: 'reduced-motion', ...(clip && { clip }), missingSprite: false };
    }

    let current = clip;
    let missingSprite = false;
    while (current?.atlas) {
      let loaded = true;
      try {
        await (this.options.loadAtlas ?? loadImageAtlas)(current.atlas, current.frames);
      } catch {
        loaded = false;
      }
      if (generation !== this.generation) return { status: 'cancelled', missingSprite };
      if (loaded) break;
      missingSprite = true;
      const { fallback }: ClipDefinition = current;
      current = manifest.clips.find((candidate) => candidate.id === fallback);
    }
    if (!current) return { status: 'static', missingSprite };

    const sprite = current.atlas ? (current as ClipDefinition & { atlas: Atlas }) : undefined;
    if (sprite) {
      const { src, columns } = sprite.atlas;
      const { x, y } = sprite.anchor;
      Object.assign(targets.sprite.style, {
        backgroundImage: `url("${src}")`,
        backgroundSize: `${columns * 100}% ${Math.ceil(sprite.frames / columns) * 100}%`,
        aspectRatio: `${sprite.atlas.frameWidth} / ${sprite.atlas.frameHeight}`,
        // The box sits on Spark's bottom centre; shift so the clip's anchor lands there.
        translate: `${(0.5 - x) * 100}% ${(1 - y) * 100}%`,
      });
    }
    const keyframes = sprite ? atlasKeyframes(sprite) : current.motion && MOTION_KEYFRAMES[current.motion];
    const element = sprite ? targets.sprite : targets.pose;
    if (!keyframes || typeof element.animate !== 'function') {
      return { status: sprite ? 'sprite' : 'static', clip: current, missingSprite };
    }
    const animation = element.animate(keyframes, {
      duration: current.durationMs,
      iterations: current.loop ? Infinity : 1,
      // Keep the illustrated landing pose until the next request.
      fill: sprite && !current.loop ? 'forwards' : 'none',
    });
    this.clipAnimation = animation;
    this.locked = !current.interruptible;
    const playing = current;
    animation.finished.then(
      () => {
        if (generation !== this.generation) return;
        this.locked = false;
        this.options.onFinish?.(playing);
      },
      () => undefined, // cancelled
    );
    return { status: sprite ? 'sprite' : 'motion', clip: current, missingSprite };
  }

  /** Moves a positioned element to an anchor. Jumps there under reduced motion. */
  travel(element: HTMLElement, to: Point, durationMs = 700): 'travelling' | 'jumped' {
    if (this.disposed) return 'jumped';
    // Read before cancelling so an interrupted trip continues from where it is.
    const { left, top } = getComputedStyle(element);
    this.travelAnimation?.cancel();
    this.travelAnimation = undefined;
    const destination = { left: `${to.x * 100}%`, top: `${to.y * 100}%` };
    const moved = element.style.left !== '';
    Object.assign(element.style, destination);
    if (!moved || this.options.reducedMotion?.() || typeof element.animate !== 'function') return 'jumped';
    this.travelAnimation = element.animate([{ left, top }, destination], {
      duration: durationMs,
      easing: 'cubic-bezier(0.34, 1.3, 0.64, 1)',
    });
    return 'travelling';
  }

  private stopClip() {
    this.generation += 1;
    this.locked = false;
    this.clipAnimation?.cancel();
    this.clipAnimation = undefined;
  }

  /** Cancels everything, including pending atlas loads, regardless of interruptibility. */
  cancel(): void {
    this.stopClip();
    this.travelAnimation?.cancel();
    this.travelAnimation = undefined;
  }

  dispose(): void {
    this.cancel();
    this.disposed = true;
  }
}
