import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { FetchError } from 'aws-jwt-verify/error';
import { SimpleJwksCache } from 'aws-jwt-verify/jwk';
import { describe, expect, it } from 'vitest';
import { AuthUnavailableError, UnauthenticatedError } from '../errors';
import { createAuthenticator, createCognitoVerifier } from './authenticator';
import { createLocalIssuer, LOCAL_APP_CLIENT_ID, LOCAL_CLIENTS, LOCAL_COACH_CLIENT_ID, LOCAL_USER_POOL_ID } from './localIssuer';
import { ALL_PERMISSIONS, PERMISSIONS, requirePermission } from './principal';

const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();
const subject = 'synthetic-sub-aurora';
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** Changes the payload but keeps the original signature. */
function tamper(token: string, claims: object) {
  const [header, payload, signature] = token.split('.');
  const original = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as object;
  return [header, encode({ ...original, ...claims }), signature].join('.');
}

/** Valid claims under `alg: none`. */
function unsign(token: string) {
  const [header, payload] = token.split('.');
  const { kid } = JSON.parse(Buffer.from(header!, 'base64url').toString()) as { kid: string };
  return `${encode({ alg: 'none', kid })}.${payload}.`;
}

const hs256 = issuer.mintAppToken({ subject, header: { alg: 'HS256' } });

describe('rejected credentials', () => {
  it.each([
    ['missing', undefined, 'missing'],
    ['blank', ' ', 'missing'],
    ['another scheme', 'Basic c3ludGhldGlj', 'malformed'],
    ['no token', 'Bearer', 'malformed'],
    ['not a JWT', 'Bearer not-a-jwt', 'malformed'],
    ['undecodable JWT', 'Bearer a.b.c', 'malformed'],
    ['two credentials', `Bearer ${issuer.mintAppToken({ subject })},Bearer x.y.z`, 'malformed'],
    ['changed subject', `Bearer ${tamper(issuer.mintAppToken({ subject }), { sub: 'synthetic-sub-borealis' })}`, 'invalid_signature'],
    ['unknown signing key', `Bearer ${createLocalIssuer().mintAppToken({ subject })}`, 'invalid_signature'],
    ['alg none, no signature', `Bearer ${unsign(issuer.mintAppToken({ subject }))}`, 'malformed'],
    ['alg none, some signature', `Bearer ${unsign(issuer.mintAppToken({ subject }))}c3ludGhldGlj`, 'invalid_signature'],
    ['algorithm swap', `Bearer ${hs256}`, 'invalid_signature'],
    ['expired', `Bearer ${issuer.mintAppToken({ subject, expiresInSeconds: -1 })}`, 'expired'],
    ['another pool', `Bearer ${issuer.mintAppToken({ subject, claims: { iss: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_OtherPool' } })}`, 'wrong_issuer'],
    ['another app client', `Bearer ${issuer.mintAppToken({ subject, claims: { aud: 'other-app-client' } })}`, 'wrong_client'],
    ['no client', `Bearer ${issuer.mintAppToken({ subject, claims: { aud: undefined } })}`, 'wrong_client'],
    ['unknown token use', `Bearer ${issuer.mintAppToken({ subject, claims: { token_use: 'refresh' } })}`, 'wrong_token_use'],
    ['access token from the app client', `Bearer ${issuer.mintDelegatedToken({ subject, claims: { client_id: LOCAL_APP_CLIENT_ID } })}`, 'wrong_token_use'],
    ['ID token from the coach client', `Bearer ${issuer.mintAppToken({ subject, claims: { aud: LOCAL_COACH_CLIENT_ID } })}`, 'wrong_token_use'],
    ['no subject', `Bearer ${issuer.mintAppToken({ subject, claims: { sub: undefined } })}`, 'invalid_claims'],
    ['subject with a key delimiter', `Bearer ${issuer.mintAppToken({ subject: 'a#EX#b' })}`, 'invalid_claims'],
  ])('%s', async (_name, authorization, reason) => {
    const error: unknown = await authenticate({ headers: { authorization } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnauthenticatedError);
    expect(error).toHaveProperty('reason', reason);
  });

  it('is unavailable, not rejected, when signing keys cannot be loaded', async () => {
    const jwksCache = new SimpleJwksCache({
      fetcher: { fetch: (uri) => Promise.reject(new FetchError(uri, 'offline')) },
    });
    const verifier = createCognitoVerifier({ userPoolId: LOCAL_USER_POOL_ID, clients: LOCAL_CLIENTS, jwksCache });
    const offline = createAuthenticator({ verifier, clients: LOCAL_CLIENTS });
    await expect(offline(bearer(issuer.mintAppToken({ subject })))).rejects.toBeInstanceOf(AuthUnavailableError);
  });
});

describe('verified principals', () => {
  it('gives the app client every permission', async () => {
    const principal = await authenticate(bearer(issuer.mintAppToken({ subject })));
    expect(principal).toMatchObject({ subject, tokenUse: 'id', clientId: LOCAL_APP_CLIENT_ID });
    expect([...principal.permissions]).toEqual(ALL_PERMISSIONS);
  });

  it('gives a delegated client only its granted scopes for the same subject', async () => {
    const token = issuer.mintDelegatedToken({ subject, permissions: [PERMISSIONS.read] });
    const principal = await authenticate(bearer(token));
    expect(principal.subject).toBe(subject);
    expect([...principal.permissions]).toEqual([PERMISSIONS.read]);
    expect(() => requirePermission(principal, PERMISSIONS.read)).not.toThrow();
    expect(() => requirePermission(principal, PERMISSIONS.plan)).toThrow(/spark\/plan/);
  });

  it('reads scopes and audience of the resource server that a client belongs to', async () => {
    const resource = 'https://spark.example/mcp';
    const mcp = issuer.authenticator([{ clientId: LOCAL_COACH_CLIENT_ID, kind: 'delegated', resource }]);
    const mint = (claims: Record<string, unknown>) => bearer(issuer.mintDelegatedToken({ subject, claims }));
    const granted = async (claims: Record<string, unknown>) => [...(await mcp(mint(claims))).permissions];
    const scope = `openid ${resource}/read ${resource}/sensitive`;
    expect(await granted({ scope, aud: resource })).toEqual([PERMISSIONS.read, PERMISSIONS.sensitive]);
    expect(await granted({ scope })).toEqual([PERMISSIONS.read, PERMISSIONS.sensitive]);
    // Another stage's scopes, or bare ones, grant nothing here.
    expect(await granted({ scope: 'spark/read https://staging.example/mcp/read' })).toEqual([]);
    await expect(mcp(mint({ scope, aud: 'https://staging.example/mcp' }))).rejects.toHaveProperty('reason', 'wrong_audience');
  });

  it('trusts only the clients an adapter lists', async () => {
    const appOnly = issuer.authenticator(LOCAL_CLIENTS.filter(({ kind }) => kind === 'first-party'));
    await expect(appOnly(bearer(issuer.mintDelegatedToken({ subject })))).rejects.toHaveProperty('reason', 'wrong_client');
  });

  it('uses the real Cognito issuer for the pool', () => {
    expect(CognitoJwtVerifier.parseUserPoolId(LOCAL_USER_POOL_ID).issuer).toContain(LOCAL_USER_POOL_ID);
  });
});
