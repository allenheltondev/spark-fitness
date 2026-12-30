import { IdSchema } from '@spark/domain';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import {
  CognitoJwtInvalidClientIdError,
  CognitoJwtInvalidTokenUseError,
  FetchError,
  JwksNotAvailableInCacheError,
  JwksValidationError,
  JwkValidationError,
  JwtExpiredError,
  JwtInvalidIssuerError,
  JwtInvalidSignatureAlgorithmError,
  JwtInvalidSignatureError,
  JwtParseError,
  KidNotFoundInJwksError,
  ParameterValidationError,
  WaitPeriodNotYetEndedJwkError,
} from 'aws-jwt-verify/error';
import type { JwksCache } from 'aws-jwt-verify/jwk';
import { AuthUnavailableError, UnauthenticatedError, type RejectionReason } from '../errors';
import { ALL_PERMISSIONS, scopeOf, type Principal, type PrincipalFields } from './principal';

/**
 * first-party: Spark's own app client. Presents ID tokens, the only kind @readysetcloud/ui/auth keeps,
 * and holds every permission. delegated: an assistant acting for the athlete. Presents access tokens
 * and holds only the Spark scopes it was granted.
 */
export type ClientKind = 'first-party' | 'delegated';

export interface TrustedClient {
  clientId: string;
  kind: ClientKind;
  /**
   * The Cognito resource server that defines a delegated client's scopes; `spark` by default. For MCP
   * it is the public MCP URL, because Cognito refuses custom scopes of any server but the one that the
   * client names in the OAuth `resource` parameter.
   */
  resource?: string;
}

/** Checks signature, issuer, expiry, client and token use, then returns the claims. Throws otherwise. */
export interface TokenVerifier {
  verify(token: string): Promise<Record<string, unknown>>;
}

export interface AuthRequest {
  /** Lower-case names, as API Gateway HTTP APIs deliver them. */
  headers: Readonly<Record<string, string | undefined>>;
}

/** Throws UnauthenticatedError, or AuthUnavailableError when signing keys cannot be loaded. */
export type Authenticate = (request: AuthRequest) => Promise<Principal>;

/** Omit `jwksCache` to load the pool's keys over HTTPS. Local issuers pass one that never does. */
export function createCognitoVerifier(config: {
  userPoolId: string;
  clients: readonly TrustedClient[];
  jwksCache?: JwksCache;
}): TokenVerifier {
  if (config.clients.length === 0) throw new Error('At least one trusted client is required');
  const verifier = CognitoJwtVerifier.create(
    { userPoolId: config.userPoolId, clientId: config.clients.map(({ clientId }) => clientId), tokenUse: null },
    config.jwksCache && { jwksCache: config.jwksCache },
  );
  return { verify: async (token) => ({ ...(await verifier.verify(token)) }) };
}

/** The one place a request becomes an identity. HTTP and MCP both use it with their own trusted clients. */
export function createAuthenticator(options: {
  verifier: TokenVerifier;
  clients: readonly TrustedClient[];
}): Authenticate {
  const trusted = new Map(options.clients.map((client) => [client.clientId, client]));
  return async ({ headers }) => {
    const token = bearerToken(headers.authorization);
    let claims: Record<string, unknown>;
    try {
      claims = await options.verifier.verify(token);
    } catch (error) {
      throw translate(error);
    }
    return toPrincipal(claims, trusted);
  };
}

function bearerToken(header: string | undefined): string {
  if (!header?.trim()) throw new UnauthenticatedError('missing');
  const match = /^Bearer +([\w-]+\.[\w-]+\.[\w-]*)$/i.exec(header.trim());
  if (!match?.[1]) throw new UnauthenticatedError('malformed');
  return match[1];
}

function toPrincipal(claims: Record<string, unknown>, trusted: ReadonlyMap<string, TrustedClient>): Principal {
  const tokenUse = claims.token_use;
  if (tokenUse !== 'id' && tokenUse !== 'access') throw new UnauthenticatedError('wrong_token_use');
  const clientId = tokenUse === 'id' ? claims.aud : claims.client_id;
  const client = typeof clientId === 'string' ? trusted.get(clientId) : undefined;
  if (!client) throw new UnauthenticatedError('wrong_client');
  const { kind, resource } = client;
  if (tokenUse !== (kind === 'first-party' ? 'id' : 'access')) throw new UnauthenticatedError('wrong_token_use');
  // Cognito sets an access token's audience only when the client asked for a `resource`.
  if (resource !== undefined && claims.aud !== undefined && claims.aud !== resource) throw new UnauthenticatedError('wrong_audience');
  // `sub` becomes part of a storage key, so it must not contain the key delimiter.
  const subject = IdSchema.safeParse(claims.sub);
  if (!subject.success) throw new UnauthenticatedError('invalid_claims');
  const scopes = typeof claims.scope === 'string' ? claims.scope.split(' ') : [];
  const fields: PrincipalFields = {
    subject: subject.data,
    permissions: new Set(kind === 'first-party' ? ALL_PERMISSIONS : ALL_PERMISSIONS.filter((p) => scopes.includes(scopeOf(p, resource)))),
    tokenUse,
    clientId: client.clientId,
  };
  return fields as Principal;
}

type ErrorClass = abstract new (...args: never[]) => Error;
const REJECTIONS: readonly (readonly [ErrorClass, RejectionReason])[] = [
  [JwtParseError, 'malformed'],
  [JwtInvalidSignatureError, 'invalid_signature'],
  [JwtInvalidSignatureAlgorithmError, 'invalid_signature'],
  [KidNotFoundInJwksError, 'invalid_signature'],
  [JwtExpiredError, 'expired'],
  [JwtInvalidIssuerError, 'wrong_issuer'],
  // Raised before the signature check when the token names an issuer that is not configured.
  [ParameterValidationError, 'wrong_issuer'],
  [CognitoJwtInvalidClientIdError, 'wrong_client'],
  [CognitoJwtInvalidTokenUseError, 'wrong_token_use'],
];
const UNAVAILABLE: readonly ErrorClass[] = [
  FetchError,
  JwksNotAvailableInCacheError,
  JwksValidationError,
  JwkValidationError,
  WaitPeriodNotYetEndedJwkError,
];

function translate(error: unknown): Error {
  if (UNAVAILABLE.some((type) => error instanceof type)) return new AuthUnavailableError();
  const reason = REJECTIONS.find(([type]) => error instanceof type)?.[1];
  // Anything unrecognized still fails closed.
  return new UnauthenticatedError(reason ?? 'invalid_claims');
}
