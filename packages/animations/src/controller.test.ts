// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POSED_MANIFEST } from './clips';
import { AnimationController, atlasKeyframes, loadImageAtlas } from './controller';
import type { ClipDefinition, ClipManifest } from './manifest';
import { mockAnimate, type FakeAnimation } from './testing';

const posed = POSED_MANIFEST.clips[0]!;
const atlas = { src: 'x.png', frameWidth: 10, frameHeight: 10, columns: 2 };
const sprite: ClipDefinition & { atlas: typeof atlas } = {
  ...posed,
  id: 'sprite',
  atlas,
  frames: 4,
  fps: 4,
  durationMs: 1000,
  fallback: posed.id,
};
const manifest: ClipManifest = { version: 1, clips: [sprite, posed] };
const targets = () => ({ sprite: document.createElement('div'), pose: document.createElement('div') });

let animations: FakeAnimation[];
beforeEach(() => {
  animations = mockAnimate();
});

describe('loadImageAtlas', () => {
  const load = (naturalWidth: number, naturalHeight: number) => {
    class FakeImage {
      naturalWidth = naturalWidth;
      naturalHeight = naturalHeight;
      onload = () => {};
      set src(_: string) {
        queueMicrotask(() => this.onload());
      }
    }
    vi.stubGlobal('Image', FakeImage);
    return loadImageAtlas({ src: 'x.png', frameWidth: 242, frameHeight: 264, columns: 4 }, 16).finally(() => vi.unstubAllGlobals());
  };

  it('plays the same grid at another resolution, such as a sheet kept from an earlier release', async () => {
    await expect(load(968, 1056)).resolves.toBeUndefined();
    await expect(load(660, 720)).resolves.toBeUndefined();
  });

  it('refuses another grid and an image without a size', async () => {
    await expect(load(660, 540)).rejects.toThrow('frame grid');
    await expect(load(968, 1320)).rejects.toThrow('frame grid');
    await expect(load(0, 0)).rejects.toThrow('frame grid');
  });
});

describe('AnimationController', () => {
  it('plays atlas frames once the atlas loads', async () => {
    const controller = new AnimationController({ loadAtlas: () => Promise.resolve() });
    const t = targets();
    const result = await controller.play(t, sprite, manifest);
    expect(result).toMatchObject({ status: 'sprite', missingSprite: false });
    expect(animations[0]!.target).toBe(t.sprite);
    expect(t.sprite.style.backgroundSize).toBe('200% 200%');
    expect(atlasKeyframes(sprite).map((k) => k.backgroundPosition)).toEqual([
      '0% 0%', '100% 0%', '0% 100%', '100% 100%', '100% 100%',
    ]);
  });

  it('falls back when the atlas fails to load', async () => {
    const controller = new AnimationController({ loadAtlas: () => Promise.reject(new Error('404')) });
    const t = targets();
    expect(await controller.play(t, sprite, manifest)).toMatchObject({
      status: 'motion',
      missingSprite: true,
      clip: { id: posed.id },
    });
    expect(animations[0]!.target).toBe(t.pose);

    const second = { ...sprite, id: 'second' };
    const chain = new AnimationController({
      loadAtlas: ({ src }) => (src === 'ok.png' ? Promise.resolve() : Promise.reject(new Error('404'))),
    });
    const good = { ...second, atlas: { ...atlas, src: 'ok.png' } };
    expect(
      await chain.play(targets(), { ...sprite, fallback: 'second' }, { version: 1, clips: [good] }),
    ).toMatchObject({ status: 'sprite', missingSprite: true, clip: { id: 'second' } });
    animations.pop();

    const bare = { ...sprite, fallback: 'static' };
    expect(await controller.play(t, bare, manifest)).toMatchObject({ status: 'static', missingSprite: true });
    expect(animations).toHaveLength(1);
  });

  it('cancels the previous animation when a new clip starts', async () => {
    const controller = new AnimationController();
    await controller.play(targets(), posed, manifest);
    await controller.play(targets(), posed, manifest);
    expect(animations[0]!.cancel).toHaveBeenCalledOnce();
    expect(animations[1]!.cancel).not.toHaveBeenCalled();
  });

  it('never starts a stale clip whose atlas resolves after cancel or interruption', async () => {
    const resolvers: (() => void)[] = [];
    const controller = new AnimationController({
      loadAtlas: () => new Promise<void>((resolve) => resolvers.push(resolve)),
    });
    const stale = controller.play(targets(), sprite, manifest);
    controller.cancel();
    resolvers[0]!();
    expect((await stale).status).toBe('cancelled');
    expect(animations).toHaveLength(0);

    const slow = controller.play(targets(), sprite, manifest);
    await controller.play(targets(), posed, manifest);
    resolvers[1]!();
    expect((await slow).status).toBe('cancelled');
    expect(animations).toHaveLength(1);
  });

  it('dispose cancels and refuses further work', async () => {
    const controller = new AnimationController();
    await controller.play(targets(), posed, manifest);
    controller.dispose();
    expect(animations[0]!.cancel).toHaveBeenCalled();
    expect((await controller.play(targets(), posed, manifest)).status).toBe('cancelled');
    expect(animations).toHaveLength(1);
  });

  it('protects a non-interruptible clip until it finishes, but cancel still wins', async () => {
    const onFinish = vi.fn();
    const controller = new AnimationController({ onFinish });
    const locked = { ...posed, interruptible: false, loop: false };
    await controller.play(targets(), locked, manifest);
    expect((await controller.play(targets(), posed, manifest)).status).toBe('rejected');
    animations[0]!.finish();
    await animations[0]!.finished;
    expect(onFinish).toHaveBeenCalledWith(locked);
    expect((await controller.play(targets(), locked, manifest)).status).toBe('motion');
    controller.cancel();
    expect(animations[1]!.cancel).toHaveBeenCalled();
  });

  it('does not animate or load under reduced motion', async () => {
    const loadAtlas = vi.fn(() => Promise.resolve());
    const controller = new AnimationController({ reducedMotion: () => true, loadAtlas });
    expect((await controller.play(targets(), sprite, manifest)).status).toBe('reduced-motion');
    const element = document.createElement('div');
    controller.travel(element, { x: 0.2, y: 0.5 });
    expect(controller.travel(element, { x: 0.8, y: 0.5 })).toBe('jumped');
    expect(element.style.left).toBe('80%');
    expect(loadAtlas).not.toHaveBeenCalled();
    expect(animations).toHaveLength(0);
  });

  it('travels between anchors and cancels the stale trip', () => {
    const controller = new AnimationController();
    const element = document.createElement('div');
    expect(controller.travel(element, { x: 0.2, y: 0.5 })).toBe('jumped');
    expect(controller.travel(element, { x: 0.8, y: 0.5 })).toBe('travelling');
    controller.travel(element, { x: 0.5, y: 0.5 });
    expect(animations[0]!.cancel).toHaveBeenCalled();
    controller.cancel();
    expect(animations[1]!.cancel).toHaveBeenCalled();
    expect(element.style.left).toBe('50%');
  });
});
