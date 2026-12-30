import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useEngine } from '../offline';
import { TrainingController } from './controller';

/** Mount with a key per session, once the engine knows it. */
export function useTraining(sessionId: string) {
  const engine = useEngine()!;
  const [controller] = useState(() => new TrainingController({ engine, sessionId }));
  useEffect(() => controller.start(), [controller]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return useMemo(() => ({ ...snapshot, controller, steps: controller.steps }), [snapshot, controller]);
}
export type Training = ReturnType<typeof useTraining>;

const TICK_MS = 200;

/** The wall clock, read often while `active`. `since` is a newer reading than any tick before it. */
export function useNow(active: boolean, since: number): number {
  const [reading, setReading] = useState({ now: since, since });
  useEffect(() => {
    if (!active) return;
    const tick = () => setReading({ now: Date.now(), since });
    const timer = setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [active, since]);
  return reading.since === since ? reading.now : since;
}
