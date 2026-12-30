import { createAuthenticator, createCognitoVerifier, createDynamoTable, createLogger, scopeOf, type HttpHandler, type TrustedClient } from '@spark/api';
import { createMcpHandler } from '../http';

/** Throws when a setting is missing, so a misconfigured function never serves a request. */
export function createHandlerFromEnv(env: NodeJS.ProcessEnv): HttpHandler {
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const split = (value: string) => value.split(',').map((item) => item.trim()).filter(Boolean);
  const userPoolId = required('USER_POOL_ID');
  // The public URL of `/mcp`. Also the Cognito resource server that defines this stage's scopes.
  const resource = required('MCP_RESOURCE_URL');
  // Delegated clients only: Spark's own ID tokens are for the app's API.
  const clients: TrustedClient[] = split(required('MCP_CLIENT_IDS')).map((clientId) => ({
    clientId,
    kind: 'delegated',
    resource,
  }));
  const origins = new Set(split(env.ALLOWED_ORIGINS ?? ''));
  return createMcpHandler({
    authenticate: createAuthenticator({ verifier: createCognitoVerifier({ userPoolId, clients }), clients }),
    table: createDynamoTable({ tableName: required('TABLE_NAME') }),
    logger: createLogger(),
    authorizationServer: `https://cognito-idp.${userPoolId.split('_')[0]}.amazonaws.com/${userPoolId}`,
    resourceUrl: () => resource,
    scope: (permission) => scopeOf(permission, resource),
    isAllowedOrigin: (origin) => origins.has(origin),
  });
}

let mcp: HttpHandler | undefined;
export const handler: HttpHandler = async (event) => (mcp ??= createHandlerFromEnv(process.env))(event);
