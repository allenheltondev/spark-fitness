import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { SimpleJwksCache } from 'aws-jwt-verify/jwk';
import { createAuthenticator, createCognitoVerifier, type Authenticate, type TokenVerifier, type TrustedClient } from './authenticator';
import { PERMISSIONS, type Permission } from './principal';

export const LOCAL_USER_POOL_ID = 'us-east-1_SyntheticPool';
export const LOCAL_APP_CLIENT_ID = 'synthetic-app-client';
export const LOCAL_COACH_CLIENT_ID = 'synthetic-coach-client';
export const LOCAL_CLIENTS: readonly TrustedClient[] = [
  { clientId: LOCAL_APP_CLIENT_ID, kind: 'first-party' },
  { clientId: LOCAL_COACH_CLIENT_ID, kind: 'delegated' },
];

export interface MintOptions {
  subject: string;
  expiresInSeconds?: number;
  /** Extra or replacement claims. `undefined` removes one. */
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
}

export interface LocalIssuer {
  /** ID token for the app client. */
  mintAppToken(options: MintOptions): string;
  /** Access token for the coaching client. */
  mintDelegatedToken(options: MintOptions & { permissions?: readonly Permission[] }): string;
  verifier: TokenVerifier;
  /** Trusts both local clients unless told otherwise. */
  authenticator(clients?: readonly TrustedClient[]): Authenticate;
}

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Test and local development only. A throwaway key pair stands in for Cognito, and its tokens go
 * through the production verifier. The pool is fictional and no key is ever fetched.
 */
export function createLocalIssuer(options: { now?: () => number } = {}): LocalIssuer {
  const now = options.now ?? Date.now;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = randomUUID();
  const issuer = `https://cognito-idp.us-east-1.amazonaws.com/${LOCAL_USER_POOL_ID}`;
  const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] };
  const none = () => {};
  const jwksCache = new SimpleJwksCache({
    // Stands in for the pool's JWKS endpoint, so an unknown key is looked up and then rejected.
    fetcher: { fetch: () => Promise.resolve(new TextEncoder().encode(JSON.stringify(jwks)).buffer) },
    penaltyBox: { wait: () => Promise.resolve(), registerFailedAttempt: none, registerSuccessfulAttempt: none },
  });

  const mint = (claims: Record<string, unknown>, { expiresInSeconds = 3600, claims: extra, header }: MintOptions) => {
    const iat = Math.floor(now() / 1000);
    const input = [
      encode({ alg: 'RS256', kid, typ: 'JWT', ...header }),
      encode({ iss: issuer, iat, auth_time: iat, exp: iat + expiresInSeconds, jti: randomUUID(), ...claims, ...extra }),
    ].join('.');
    return `${input}.${sign('sha256', Buffer.from(input), privateKey).toString('base64url')}`;
  };

  const verifierFor = (clients: readonly TrustedClient[]) =>
    createCognitoVerifier({ userPoolId: LOCAL_USER_POOL_ID, clients, jwksCache });

  return {
    mintAppToken: (options) => mint({ sub: options.subject, token_use: 'id', aud: LOCAL_APP_CLIENT_ID }, options),
    mintDelegatedToken: ({ permissions = [PERMISSIONS.read], ...options }) =>
      mint(
        {
          sub: options.subject,
          token_use: 'access',
          client_id: LOCAL_COACH_CLIENT_ID,
          scope: ['openid', ...permissions].join(' '),
        },
        options,
      ),
    verifier: verifierFor(LOCAL_CLIENTS),
    authenticator: (clients = LOCAL_CLIENTS) => createAuthenticator({ verifier: verifierFor(clients), clients }),
  };
}
