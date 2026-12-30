import { createAuthenticator, createCognitoVerifier, type TrustedClient } from '../auth/authenticator';
import { createRouter, type HttpHandler } from '../http/router';
import { routes } from '../http/routes';
import { createLogger } from '../log';
import { createDynamoTable } from '../store/dynamoTable';

/** Throws when a setting is missing, so a misconfigured function never serves a request. */
export function createHandlerFromEnv(env: NodeJS.ProcessEnv): HttpHandler {
  const required = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const list = (name: string) => required(name).split(',').map((item) => item.trim());
  const clients: TrustedClient[] = list('APP_CLIENT_IDS').map((clientId) => ({ clientId, kind: 'first-party' }));
  const origins = new Set(list('ALLOWED_ORIGINS'));
  return createRouter({
    routes,
    authenticate: createAuthenticator({
      verifier: createCognitoVerifier({ userPoolId: required('USER_POOL_ID'), clients }),
      clients,
    }),
    table: createDynamoTable({ tableName: required('TABLE_NAME') }),
    logger: createLogger(),
    isAllowedOrigin: (origin) => origins.has(origin),
  });
}

let router: HttpHandler | undefined;
export const handler: HttpHandler = async (event) => (router ??= createHandlerFromEnv(process.env))(event);
