import { createCognitoAuthClient } from './cognitoClient';
import { createDevAuthClient } from './devClient';
import { unconfiguredClient, type AuthClient } from './types';

export interface AuthEnv {
  VITE_API_URL?: string;
  VITE_AUTH_MODE?: string;
  VITE_AUTH_REGION?: string;
  VITE_AUTH_CLIENT_ID?: string;
}

export function createAuthClient(env: AuthEnv): AuthClient {
  const { VITE_API_URL: apiUrl, VITE_AUTH_REGION: region, VITE_AUTH_CLIENT_ID: clientId } = env;
  // Synthetic identities are dead code in production builds. The one exception is a build made for
  // end-to-end tests: vite.config.ts writes `VITE_E2E_AUTH` in at build time, empty unless that
  // build's own environment sets it to `dev`.
  const synthetic = import.meta.env.DEV || import.meta.env.VITE_E2E_AUTH === 'dev';
  if (synthetic && env.VITE_AUTH_MODE === 'local') return createDevAuthClient(apiUrl ? { apiUrl } : {});
  if (region && clientId) return createCognitoAuthClient({ region, clientId });
  if (import.meta.env.DEV) return createDevAuthClient({ initial: 'aurora' });
  return unconfiguredClient;
}
