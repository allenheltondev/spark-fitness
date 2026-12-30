import { createContext, useContext } from 'react';
import type { ApiClient } from './client';

export const ApiContext = createContext<ApiClient | null>(null);

/** Null when the build has no API, as in shell-only development. */
export const useApi = (): ApiClient | null => useContext(ApiContext);
