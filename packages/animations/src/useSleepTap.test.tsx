import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSleepTap } from './useSleepTap';

afterEach(() => vi.useRealTimers());

describe('useSleepTap', () => {
  it('gives one side-eye, ignores extra taps, then dozes off again', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSleepTap('rest-nap'));
    act(() => result.current.tap());
    expect(result.current).toMatchObject({ awake: true, clipId: 'rest-nap-side-eye' });
    act(() => void vi.advanceTimersByTime(1000));
    act(() => result.current.tap());
    act(() => void vi.advanceTimersByTime(600));
    expect(result.current).toMatchObject({ awake: false, clipId: 'rest-nap' });
  });

  it('does nothing when Spark is awake, and forgets a tap when the scene changes', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ scene }) => useSleepTap(scene), {
      initialProps: { scene: 'rest-coffee' },
    });
    act(() => result.current.tap());
    expect(result.current.awake).toBe(false);
    rerender({ scene: 'rest-hammock' });
    act(() => result.current.tap());
    expect(result.current.clipId).toBe('rest-hammock-side-eye');
    rerender({ scene: 'rest-nap' });
    expect(result.current).toMatchObject({ awake: false, clipId: 'rest-nap' });
  });
});
