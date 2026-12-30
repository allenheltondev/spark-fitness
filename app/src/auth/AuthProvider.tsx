import { useCallback, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { AuthContext, type Auth, type BeforeSignOut } from './context';
import type { AuthClient } from './types';

export function AuthProvider({ client, children }: { client: AuthClient; children: ReactNode }) {
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const handlers = useRef(new Set<BeforeSignOut>());

  const onBeforeSignOut = useCallback((handler: BeforeSignOut) => {
    handlers.current.add(handler);
    return () => void handlers.current.delete(handler);
  }, []);

  const auth = useMemo<Auth>(
    () => ({
      ...snapshot,
      method: client.method,
      signIn: (input) => client.signIn(input),
      getAccessToken: () => client.getAccessToken(),
      onBeforeSignOut,
      async signOut() {
        for (const handler of [...handlers.current]) if ((await handler()) === false) return false;
        await client.signOut();
        return true;
      },
    }),
    [client, snapshot, onBeforeSignOut],
  );
  return <AuthContext value={auth}>{children}</AuthContext>;
}
