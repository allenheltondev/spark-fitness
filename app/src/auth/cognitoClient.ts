import {
  claims,
  configureAuth,
  getFreshIdToken,
  onAuthChange,
  readSession,
  respondNewPassword,
  signIn,
  signOut,
} from '@readysetcloud/ui/auth';
import { SIGNED_OUT, type AuthClient, type AuthSnapshot } from './types';

export interface CognitoConfig {
  region: string;
  clientId: string;
}

/** Adapts @readysetcloud/ui/auth. Its session holds an ID token, which is what the API expects from Spark. */
export function createCognitoAuthClient({ region, clientId }: CognitoConfig): AuthClient {
  // On *.readysetcloud.io the package shares its session cookie between sites. Another site's token names
  // that site's client, so our API would reject it and refreshing it here would sign the athlete out
  // everywhere. A separate cookie keeps Spark's session its own.
  configureAuth({ region, clientId, sharedCookieName: 'spark_auth' });
  let snapshot: AuthSnapshot = SIGNED_OUT;

  return {
    method: 'password',
    getSnapshot() {
      const { sub, email, aud } = readSession() ? claims() : {};
      if (!sub || aud !== clientId) snapshot = SIGNED_OUT;
      else if (snapshot.subject !== sub) snapshot = { status: 'signed-in', subject: sub, label: email ?? 'Signed in' };
      return snapshot;
    },
    subscribe: onAuthChange,
    async signIn(input) {
      if (input.type === 'synthetic') throw new Error('Use an email address and password.');
      if (input.type === 'new-password') {
        await respondNewPassword(input.email, input.newPassword, input.session);
        return { status: 'signed-in' };
      }
      const result = await signIn(input.email, input.password);
      return result.kind === 'success'
        ? { status: 'signed-in' }
        : { status: 'new-password-required', session: result.session };
    },
    signOut,
    getAccessToken: getFreshIdToken,
  };
}
