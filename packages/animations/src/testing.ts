import { vi } from 'vitest';

export interface FakeAnimation {
  target: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  finished: Promise<void>;
  finish(): void;
}

/** jsdom has no Web Animations API. Installs a recording stand-in on Element. */
export function mockAnimate(): FakeAnimation[] {
  const animations: FakeAnimation[] = [];
  Element.prototype.animate = function (this: Element, keyframes: unknown, options: unknown) {
    let finish!: () => void;
    let fail!: (reason: Error) => void;
    const finished = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    // Browsers only reject `finished` for callers that asked for it.
    finished.catch(() => undefined);
    const animation: FakeAnimation = {
      target: this,
      keyframes: keyframes as Keyframe[],
      options: options as KeyframeAnimationOptions,
      cancel: vi.fn(() => fail(new Error('cancelled'))),
      finished,
      finish,
    };
    animations.push(animation);
    return animation as unknown as Animation;
  };
  return animations;
}
