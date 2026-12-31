import { createContext, useContext, useSyncExternalStore } from 'react';
import type { OfflineEngine, SyncStatus } from './engine';

export interface Offline {
  engine: OfflineEngine;
  /** This athlete was signed out with unsent changes last time. */
  returning: boolean;
}

export const OfflineContext = createContext<Offline | null>(null);

export const useOffline = () => useContext(OfflineContext);
/** Null when the build has no API. */
export const useEngine = () => useOffline()?.engine ?? null;

const IDLE: SyncStatus = { phase: 'idle', unsent: 0, problems: [], moved: [], stored: true, unread: false };

export function useSyncStatus(): SyncStatus {
  const engine = useEngine();
  return useSyncExternalStore(engine?.subscribe ?? nothing, () => engine?.getStatus() ?? IDLE);
}

const nothing = () => () => {};

export const useOnline = () =>
  useSyncExternalStore(
    (listener) => {
      window.addEventListener('online', listener);
      window.addEventListener('offline', listener);
      return () => {
        window.removeEventListener('online', listener);
        window.removeEventListener('offline', listener);
      };
    },
    () => navigator.onLine,
  );
