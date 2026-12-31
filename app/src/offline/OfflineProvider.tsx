import { useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { newOperationId, useApi } from '../api';
import { useAuth, useBeforeSignOut } from '../auth';
import { createApiDataSource, DataProvider } from '../data';
import { DataContext } from '../data/context';
import { clearOldTraining, createAccounts } from './accounts';
import { OfflineContext } from './context';
import { OfflineEngine } from './engine';
import { SignOutDialog } from './SignOutDialog';
import { createOfflineSource } from './source';
import { createStore } from './store';
import type { Entry } from './types';

/** Signing out waits this long for unsent changes to go through. */
const DRAIN_MS = 8_000;

interface Leaving {
  unsent: readonly Entry[];
  unread: boolean;
  decide: (leave: boolean) => void;
}

/** One athlete's offline copy, queue and data source. Mount with a key per athlete. */
export function OfflineProvider({ subject, children }: { subject: string; children: ReactNode }) {
  const api = useApi();
  const { getAccessToken } = useAuth();
  const [leaving, setLeaving] = useState<Leaving>();
  const [accounts] = useState(() => createAccounts());
  const [returning] = useState(() => accounts.wasInterrupted(subject));

  const offline = useMemo(() => {
    if (!api) return null;
    const remote = createApiDataSource(api);
    const engine = new OfflineEngine({
      remote,
      store: createStore(subject),
      newId: newOperationId,
      getToken: getAccessToken,
      onUnsent: (unsent) => accounts.use(subject, unsent),
    });
    return { engine, source: createOfflineSource(remote, engine), returning };
  }, [api, subject, getAccessToken, accounts, returning]);

  useEffect(() => {
    if (!offline) return;
    clearOldTraining(localStorage, subject);
    accounts.sweep(subject).catch(ignore);
    // Asks the browser not to evict the database under storage pressure. It may say no.
    void navigator.storage?.persist?.().catch(ignore);
    const { engine } = offline;
    const stop = engine.start();
    const retry = () => {
      if (document.visibilityState === 'visible') engine.retry();
    };
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
      stop();
    };
  }, [offline, subject, accounts]);

  useBeforeSignOut(
    useCallback(async () => {
      if (!offline) return true;
      const { engine } = offline;
      const unsent = await engine.drain(DRAIN_MS);
      const { unread } = engine.getStatus();
      if (unsent.length > 0 || unread) {
        const leave = await new Promise<boolean>((decide) => setLeaving({ unsent, unread, decide }));
        setLeaving(undefined);
        if (!leave) return false;
      }
      return async () => {
        // Should the app die before the deletion ends, the next start finishes it.
        accounts.use(subject, false);
        await engine.destroy();
        accounts.forget(subject);
      };
    }, [offline, accounts, subject]),
  );

  return (
    <OfflineContext value={offline}>
      <DataProvider {...(offline && { source: offline.source })}>
        {offline && <Rereads engine={offline.engine} />}
        {children}
        {leaving && <SignOutDialog unsent={leaving.unsent} unread={leaving.unread} onDecide={leaving.decide} />}
      </DataProvider>
    </OfflineContext>
  );
}

/** Keeps the views in memory in step with the engine. */
function Rereads({ engine }: { engine: OfflineEngine }) {
  const cache = useContext(DataContext)?.cache;
  useEffect(() => {
    if (!cache) return;
    const reread = () => void cache.invalidate();
    // The engine took the session from the answers themselves.
    const applied = () => void cache.invalidate((key) => key.startsWith('session:'));
    const stops = [engine.onApplied(applied), engine.onChanged(() => cache.forget())];
    window.addEventListener('online', reread);
    return () => {
      stops.forEach((stop) => stop());
      window.removeEventListener('online', reread);
    };
  }, [engine, cache]);
  return null;
}

const ignore = () => {};
