import type { TrendReport } from '@spark/analytics';
import type { ExerciseId, Id, SessionView } from '@spark/domain';
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApi, type ApiClient, type ExerciseProgressDetail, type ExerciseProgressRequest, type ProgressOverview, type TrendsRequest } from '../api';
import { createQueryCache } from './cache';
import { DataContext } from './context';

export interface ProgressRead<T> {
  data: T | undefined;
  error: unknown;
  refetch: () => void;
}

/** A read straight from the API, kept in the athlete's query cache so writes and midnight refresh it. */
function useRead<T>(key: string | null, load: (api: ApiClient) => Promise<T>): ProgressRead<T> {
  const api = useApi();
  const shared = useContext(DataContext)?.cache;
  const [own] = useState(createQueryCache);
  const cache = shared ?? own;
  const id = api && key;
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const refetch = useCallback(() => {
    if (api && id) void cache.fetch(id, () => loader.current(api));
  }, [api, cache, id]);
  useEffect(refetch, [refetch]);
  const subscribe = useCallback((listener: () => void) => (id ? cache.subscribe(id, listener) : () => {}), [cache, id]);
  const { data, error } = useSyncExternalStore(subscribe, () => cache.read<T>(id ?? ''));
  return { data, error, refetch };
}

export const useProgressOverview = (phaseId?: Id): ProgressRead<ProgressOverview> =>
  useRead(`progress:${phaseId ?? ''}`, (api) => api.getProgress({ phaseId }));

export const useExerciseProgress = (exercise: ExerciseId, query: ExerciseProgressRequest): ProgressRead<ExerciseProgressDetail> =>
  useRead(`progress-exercise:${exercise}:${JSON.stringify(query)}`, (api) => api.getExerciseProgress(exercise, query));

export const useTrends = (query: TrendsRequest = {}): ProgressRead<TrendReport> =>
  useRead(`progress-trends:${JSON.stringify(query)}`, (api) => api.getTrends(query));

/** The session behind a chart point, with earlier revisions so corrections can be shown. */
export const useSourceSession = (sessionId: Id): ProgressRead<SessionView> =>
  useRead(`progress-session:${sessionId}`, (api) => api.getSession(sessionId, { revisions: true }));
