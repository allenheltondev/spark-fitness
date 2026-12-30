import { createContext, useContext, useEffect } from 'react';
import type { AuthClient, AuthSnapshot } from './types';

/**
 * Runs before the session ends, while the token still works. Sync unsent changes here, then clear
 * private state. Return false, or throw, to stay signed in.
 */
export type BeforeSignOut = () => boolean | void | Promise<boolean | void>;

export type Auth = AuthSnapshot &
  Pick<AuthClient, 'method' | 'signIn' | 'getAccessToken'> & {
    /** False when a handler kept the athlete signed in. */
    signOut(this: void): Promise<boolean>;
    /** Returns the unregister function. Sessions can also end without it, for example when revoked. */
    onBeforeSignOut(this: void, handler: BeforeSignOut): () => void;
  };

export const AuthContext = createContext<Auth | undefined>(undefined);

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth must be used inside <AuthProvider>');
  return auth;
}

/** Registers a handler while the component is mounted. Memoize it. */
export function useBeforeSignOut(handler: BeforeSignOut): void {
  const { onBeforeSignOut } = useAuth();
  useEffect(() => onBeforeSignOut(handler), [onBeforeSignOut, handler]);
}
