import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POSED_MANIFEST } from './clips';
import type { ClipManifest } from './manifest';
import { Spark } from './Spark';
import { SparkStage } from './SparkStage';
import { mockAnimate, type FakeAnimation } from './testing';
import { ENERGIES } from './types';

let animations: FakeAnimation[];
beforeEach(() => {
  animations = mockAnimate();
  vi.unstubAllGlobals();
});

const spark = () => screen.getByTestId('spark');
const spriteManifest: ClipManifest = {
  version: 1,
  clips: [
    {
      ...POSED_MANIFEST.clips[0]!,
      id: 'sprite',
      atlas: { src: 'gone.png', frameWidth: 1, frameHeight: 1, columns: 1 },
      frames: 1,
      fps: 1,
      durationMs: 1000,
      states: [...ENERGIES],
    },
  ],
};

describe('Spark', () => {
  it('uses the sprite that suits the energy, mood and prop, and names a scene', async () => {
    const loaded = () => Promise.resolve();
    const { rerender } = render(<Spark energy="determined" prop="kettlebell" loadAtlas={loaded} />);
    await waitFor(() => expect(spark()).toHaveAttribute('data-clip', 'lift-kettlebell'));
    rerender(<Spark energy="chill" emotion="sleepy" loadAtlas={loaded} />);
    await waitFor(() => expect(spark()).toHaveAttribute('data-motion', 'static'));
    rerender(<Spark energy="chill" clipId="rest-nap" loadAtlas={loaded} />);
    await waitFor(() => expect(spark()).toHaveAttribute('data-clip', 'rest-nap'));
    expect(screen.getByText('Chill: easy effort. Spark looks sleepy. Napping.')).toBeInTheDocument();
  });

  it('ignores taps and describes energy and emotion separately', () => {
    render(<Spark energy="ember" emotion="happy" />);
    expect(spark().style.pointerEvents).toBe('none');
    expect(screen.getByText('Ember: hard effort. Spark looks happy.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('is a labelled button only when interactive', () => {
    const onPress = vi.fn();
    render(<Spark energy="chill" emotion="sleepy" onPress={onPress} />);
    fireEvent.click(screen.getByRole('button', { name: /Spark\. Chill/ }));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it.each(ENERGIES)('renders a static %s pose', (energy) => {
    const { container } = render(<Spark energy={energy} />);
    expect(container.querySelector('svg')).toBeInTheDocument();
    expect(spark()).toHaveAttribute('data-energy', energy);
  });

  it('shows a still pose and a visible cue under the system reduced-motion preference', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<Spark energy="excited" />);
    await waitFor(() => expect(spark()).toHaveAttribute('data-motion', 'reduced-motion'));
    expect(animations).toHaveLength(0);
    expect(screen.getByText('Excited: ready to move.').style.position).not.toBe('absolute');
  });

  it('keeps the static pose when the sprite is missing', async () => {
    const { container } = render(
      <Spark energy="chill" manifest={spriteManifest} loadAtlas={() => Promise.reject(new Error('404'))} />,
    );
    await waitFor(() => expect(spark()).toHaveAttribute('data-missing-sprite', 'true'));
    expect(spark()).toHaveAttribute('data-rendering', 'static');
    expect(container.querySelector('svg')).toBeVisible();
  });

  it('swaps to the sprite when it loads', async () => {
    render(<Spark energy="chill" manifest={spriteManifest} loadAtlas={() => Promise.resolve()} />);
    await waitFor(() => expect(spark()).toHaveAttribute('data-rendering', 'sprite'));
  });

  it('returns to static and retains the clip after a one-shot pose finishes', async () => {
    const clip = { ...POSED_MANIFEST.clips[0]!, loop: false };
    render(<Spark energy="chill" manifest={{ version: 1, clips: [clip] }} />);
    await waitFor(() => expect(spark()).toHaveAttribute('data-motion', 'motion'));

    await act(async () => {
      animations[0]!.finish();
      await animations[0]!.finished;
    });

    expect(spark()).toHaveAttribute('data-motion', 'static');
    expect(spark()).toHaveAttribute('data-clip', clip.id);
    expect(animations).toHaveLength(1);
  });

  it('cancels its animation on energy change and unmount', async () => {
    const { rerender, unmount } = render(<Spark energy="chill" manifest={POSED_MANIFEST} />);
    await waitFor(() => expect(animations).toHaveLength(1));
    rerender(<Spark energy="ignition" manifest={POSED_MANIFEST} />);
    await waitFor(() => expect(animations).toHaveLength(2));
    expect(animations[0]!.cancel).toHaveBeenCalled();
    unmount();
    expect(animations[1]!.cancel).toHaveBeenCalled();
  });

  it('travels on a tap-transparent stage and cancels travel on unmount', () => {
    const stage = (x: number) => (
      <SparkStage at={{ x, y: 0.9 }}>
        <span>s</span>
      </SparkStage>
    );
    const { rerender, unmount } = render(stage(0.2));
    rerender(stage(0.8));
    const traveller = screen.getByTestId('spark-traveller');
    expect(traveller.parentElement!.style.pointerEvents).toBe('none');
    expect(traveller.style.left).toBe('80%');
    expect(animations).toHaveLength(1);
    unmount();
    expect(animations[0]!.cancel).toHaveBeenCalled();
  });
});
