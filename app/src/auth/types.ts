export type AuthSnapshot =
  | { status: 'signed-out'; subject: null; label: null }
  /** `subject` keys private local state. `label` is for display only. */
  | { status: 'signed-in'; subject: string; label: string };

export const SIGNED_OUT: AuthSnapshot = { status: 'signed-out', subject: null, label: null };

export type SignInInput =
  | { type: 'password'; email: string; password: string }
  /** Answers `new-password-required`, using the `session` it returned. */
  | { type: 'new-password'; email: string; newPassword: string; session: string }
  | { type: 'synthetic'; athlete: string };

export type SignInResult = { status: 'signed-in' } | { status: 'new-password-required'; session: string };

/** Everything the app needs from an identity provider. Expected failures reject with a readable message. */
export interface AuthClient {
  /** Which sign-in form to show. */
  readonly method: 'password' | 'synthetic' | 'unconfigured';
  /** Returns the same object until something changes. */
  getSnapshot(this: void): AuthSnapshot;
  subscribe(this: void, listener: () => void): () => void;
  signIn(input: SignInInput): Promise<SignInResult>;
  signOut(): Promise<void>;
  /** Bearer token for the API, refreshed when needed. Null when signed out, offline or running without an API. */
  getAccessToken(): Promise<string | null>;
}

/** Production build without settings: fails closed. */
export const unconfiguredClient: AuthClient = {
  method: 'unconfigured',
  getSnapshot: () => SIGNED_OUT,
  subscribe: () => () => {},
  signIn: () => Promise.reject(new Error('Sign-in is not set up for this build.')),
  signOut: () => Promise.resolve(),
  getAccessToken: () => Promise.resolve(null),
};
