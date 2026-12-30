import { useCallback, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { AuthContext, type AfterSignOut, type Auth, type BeforeSignOut } from './context';
import { subjectOf } from './token';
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
      async getAccessToken() {
        const token = await client.getAccessToken();
        return token && subjectOf(token) === snapshot.subject ? token : null;
      },
      signInAgain: () => client.signOut(),
      onBeforeSignOut,
      async signOut() {
        const after: AfterSignOut[] = [];
        for (const handler of [...handlers.current]) {
          const answer = await handler();
          if (answer === false) return false;
          if (typeof answer === 'function') after.push(answer);
        }
        await client.signOut();
        for (const clear of after) await clear();
        return true;
      },
    }),
    [client, snapshot, onBeforeSignOut],
  );
  return <AuthContext value={auth}>{children}</AuthContext>;
}
