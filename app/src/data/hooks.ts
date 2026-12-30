import type { LocalDate } from '@spark/domain';
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, newOperationId, type OccurrenceRef } from '../api';
import { createQueryCache } from './cache';
import { DataContext, type Data } from './context';
import type { DataSource, Operation } from './source';

const DETACHED: Data = { source: null, cache: createQueryCache(), view: new Map() };

const useData = (): Data => useContext(DataContext) ?? DETACHED;

/** Null when the build has no API. */
export const useDataSource = () => useData().source;

export interface Query<T> {
  data: T | undefined;
  error: unknown;
  refetch: () => void;
}

/** A null key reads nothing. */
function useQuery<T>(key: string | null, load: (source: DataSource) => Promise<T>, fixed = false): Query<T> {
  const { source, cache } = useData();
  const id = source && key;
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const refetch = useCallback(() => {
    if (source && id) void cache.fetch(id, () => loader.current(source), fixed);
  }, [source, cache, id, fixed]);
  useEffect(refetch, [refetch]);
  const subscribe = useCallback((listener: () => void) => (id ? cache.subscribe(id, listener) : () => {}), [cache, id]);
  const { data, error } = useSyncExternalStore(subscribe, () => cache.read<T>(id ?? ''));
  return { data, error, refetch };
}

export const useToday = () => useQuery('today', (source) => source.getToday());
export const useCalendar = (from: LocalDate, to: LocalDate) =>
  useQuery(`calendar:${from}:${to}`, (source) => source.getCalendar(from, to));
export const useWorkout = (ref: OccurrenceRef) =>
  useQuery(`workout:${ref.phaseId}:${ref.occurrenceId}`, (source) => source.getWorkout(ref));
export const useSession = (sessionId: string) => useQuery(`session:${sessionId}`, (source) => source.getSession(sessionId));
/** Earlier sessions only, so the answer holds for the whole session. */
export const useComparables = (sessionId: string) =>
  useQuery(`comparables:${sessionId}`, (source) => source.getComparables(sessionId), true);
/** Null reads nothing. */
export const useRecords = (sessionId: string | null) =>
  useQuery(sessionId && `records:${sessionId}`, (source) => source.getRecords(sessionId!));
export const useExceptions = (sessionId: string | null) =>
  useQuery(sessionId && `exceptions:${sessionId}`, (source) => source.getExceptions(sessionId!));

/** The write may still succeed, or may already have, so keep it and its operation ID. */
export const isRetryable = (error: unknown) =>
  !(error instanceof ApiError) ||
  error.failure.kind === 'network' ||
  (error.failure.kind === 'server' && (error.failure.status >= 500 || error.failure.status === 429));

export interface ActionOptions {
  /** Its own stored IDs, for a write that has to survive a reload. */
  operation?: Operation;
  /** `later` does not wait for the answers. False when nothing on screen is stale. */
  reread?: boolean | 'later';
}

export interface Action {
  busy: boolean;
  error: unknown;
  /**
   * Runs one write and rereads what is on screen. `name` identifies the user's intent: asking again
   * after an unanswered attempt reuses its operation ID. Resolves to undefined when it failed.
   */
  run<T>(
    this: void,
    name: string,
    write: (source: DataSource, operation: Operation) => Promise<T>,
    options?: ActionOptions,
  ): Promise<{ value: T } | undefined>;
  reset(): void;
}

export function useAction(): Action {
  const { source, cache, view } = useData();
  const [state, setState] = useState<{ busy: boolean; error: unknown }>({ busy: false, error: undefined });
  const running = useRef(false);

  const run = useCallback<Action['run']>(
    async (name, write, { operation: stored, reread = true } = {}) => {
      if (!source || running.current) return undefined;
      running.current = true;
      const key = `operation:${name}`;
      const operation = stored ?? (view.get(key) as Operation | undefined) ?? {
        operationId: newOperationId(),
        sessionId: newOperationId(),
      };
      view.set(key, operation);
      setState({ busy: true, error: undefined });
      try {
        const value = await write(source, operation);
        view.delete(key);
        if (reread === 'later') void cache.invalidate();
        else if (reread) await cache.invalidate();
        setState({ busy: false, error: undefined });
        return { value };
      } catch (error) {
        if (!isRetryable(error)) {
          view.delete(key);
          // Never overwrite: show what is there now and let the athlete decide again.
          await cache.invalidate();
        }
        setState({ busy: false, error });
        return undefined;
      } finally {
        running.current = false;
      }
    },
    [source, cache, view],
  );
  const reset = useCallback(() => setState({ busy: false, error: undefined }), []);
  return { ...state, run, reset };
}

/** State that survives leaving and reopening a view. */
export function useViewState<T>(key: string, initial: T): [T, (next: T) => void] {
  const { view } = useData();
  const [, render] = useState(0);
  const value = view.has(key) ? (view.get(key) as T) : initial;
  const set = useCallback(
    (next: T) => {
      view.set(key, next);
      render((count) => count + 1);
    },
    [view, key],
  );
  return [value, set];
}

export const useViewMemory = () => useData().view;

export function describeError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  switch (error.failure.kind) {
    case 'network':
      return 'Could not reach Spark. Check your connection and try again.';
    case 'unauthenticated':
      return 'Your sign-in has expired. Sign in again from Settings.';
    case 'revision-conflict':
      return 'The plan changed while you were looking, so nothing was saved. This is the latest version — check it and try again.';
    case 'not-found':
      return 'That is no longer in your plan.';
    case 'invalid':
      return error.failure.issues[0]?.message ?? error.message;
    default:
      return 'Spark could not answer. Try again in a moment.';
  }
}
