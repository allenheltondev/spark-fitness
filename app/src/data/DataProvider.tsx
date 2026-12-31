import { useEffect, useMemo, type ReactNode } from 'react';
import { useApi } from '../api';
import { createQueryCache } from './cache';
import { DataContext } from './context';
import { createApiDataSource, type DataSource } from './source';

/** Mount once per signed-in athlete. `source` replaces the plain API one, for tests or an offline layer. */
export function DataProvider({ source, children }: { source?: DataSource; children: ReactNode }) {
  const api = useApi();
  const value = useMemo(
    () => ({
      source: source ?? (api && createApiDataSource(api)),
      cache: createQueryCache(),
      view: new Map<string, unknown>(),
    }),
    [api, source],
  );

  // An installed app can sit open across midnight or a coach's edit.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void value.cache.invalidate();
    };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [value]);

  return <DataContext value={value}>{children}</DataContext>;
}
