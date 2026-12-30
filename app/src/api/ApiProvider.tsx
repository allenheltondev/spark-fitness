import { useMemo, type ReactNode } from 'react';
import { useAuth } from '../auth/context';
import { createApiClient } from './client';
import { ApiContext } from './context';

/** Omit `baseUrl` to run the shell without an API. */
export function ApiProvider({ baseUrl, children }: { baseUrl?: string | undefined; children: ReactNode }) {
  const { getAccessToken } = useAuth();
  const api = useMemo(() => (baseUrl ? createApiClient({ baseUrl, getAccessToken }) : null), [baseUrl, getAccessToken]);
  return <ApiContext value={api}>{children}</ApiContext>;
}
