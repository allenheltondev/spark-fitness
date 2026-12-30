import { createContext, useContext, useEffect } from 'react';
import type { AuthClient, AuthSnapshot } from './types';

/** Runs once nobody is signed in any more. Clear private state here. */
export type AfterSignOut = () => void | Promise<void>;
type Answer = boolean | void | AfterSignOut;
/**
 * Runs before the session ends, while the token still works. Sync unsent changes here. Return false,
 * or throw, to stay signed in. Nothing may be cleared yet, because a later handler can still refuse:
 * return a function for that.
 */
export type BeforeSignOut = () => Answer | Promise<Answer>;

export type Auth = AuthSnapshot &
  Pick<AuthClient, 'method' | 'signIn'> & {
    /** Only ever this athlete's token. Null once someone else is signed in, even in another tab. */
    getAccessToken(this: void): Promise<string | null>;
    /** False when a handler kept the athlete signed in. */
    signOut(this: void): Promise<boolean>;
    /** Back to the sign-in screen after the API refused this session. Unsent changes stay for this athlete's return. */
    signInAgain(this: void): Promise<void>;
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
