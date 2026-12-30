import type { SessionView } from '@spark/domain';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { newOperationId } from '../api';
import { useAuth } from '../auth';
import { useAction } from '../data';
import { TrainingController, type Send } from './controller';
import { createWebTrainingStore, type LocalTraining, type TrainingStore } from './store';

let webStore: TrainingStore | undefined;
export const trainingStore = () => (webStore ??= createWebTrainingStore(window.localStorage));

/** What this device stored about a session. `ready` is false until it has been read. */
export function useLocalTraining(sessionId: string): { ready: boolean; local?: LocalTraining | undefined } {
  const { subject } = useAuth();
  const [state, setState] = useState<{ ready: boolean; local?: LocalTraining | undefined }>({ ready: false });
  useEffect(() => {
    let current = true;
    const done = (local?: LocalTraining) => current && setState({ ready: true, local });
    trainingStore().load(subject ?? '', sessionId).then(done, () => done());
    return () => {
      current = false;
    };
  }, [subject, sessionId]);
  return state;
}

/** Mount with a key per session, after `useLocalTraining` is ready. */
export function useTraining(view: SessionView, local: LocalTraining | undefined) {
  const { subject } = useAuth();
  const { run } = useAction();
  const send = useCallback<Send>(
    async (name, write, options) => {
      let failure: unknown;
      const done = await run(
        name,
        async (source, operation) => {
          try {
            return await write(source, operation);
          } catch (error) {
            failure = error;
            throw error;
          }
        },
        options,
      );
      return done ? { ok: true, value: done.value } : { ok: false, error: failure };
    },
    [run],
  );
  const [controller] = useState(
    () => new TrainingController({ subject: subject ?? '', view, local, store: trainingStore(), send, newId: newOperationId }),
  );
  useEffect(() => {
    const stop = controller.start();
    const online = () => controller.retry();
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('online', online);
      stop();
    };
  }, [controller]);
  useEffect(() => controller.refresh(view), [controller, view]);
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
