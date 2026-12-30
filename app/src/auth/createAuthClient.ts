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
  // Synthetic identities are dead code in production builds, whatever the environment says.
  if (import.meta.env.DEV && env.VITE_AUTH_MODE === 'local') return createDevAuthClient(apiUrl ? { apiUrl } : {});
  if (region && clientId) return createCognitoAuthClient({ region, clientId });
  if (import.meta.env.DEV) return createDevAuthClient({ initial: 'aurora' });
  return unconfiguredClient;
}
