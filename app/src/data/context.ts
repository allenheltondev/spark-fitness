import { createContext } from 'react';
import type { QueryCache } from './cache';
import type { DataSource } from './source';

export interface Data {
  /** Null when the build has no API. */
  source: DataSource | null;
  cache: QueryCache;
  /** How the athlete left a view: open blocks, scroll offsets. Lasts until reload or sign-out. */
  view: Map<string, unknown>;
}

export const DataContext = createContext<Data | null>(null);
