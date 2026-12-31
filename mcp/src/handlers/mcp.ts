import { createDynamoTable, createLogger, createMcpKeyAuthenticator, type HttpHandler } from '@spark/api';
import { createMcpHandler } from '../http';

/** Throws when a setting is missing, so a misconfigured function never serves a request. */
export function createHandlerFromEnv(env: NodeJS.ProcessEnv): HttpHandler {
  const tableName = env.TABLE_NAME?.trim();
  if (!tableName) throw new Error('TABLE_NAME is not set');
  const table = createDynamoTable({ tableName });
  const origins = new Set((env.ALLOWED_ORIGINS ?? '').split(',').map((item) => item.trim()).filter(Boolean));
  return createMcpHandler({
    authenticate: createMcpKeyAuthenticator({ table }),
    table,
    logger: createLogger(),
    isAllowedOrigin: (origin) => origins.has(origin),
  });
}

let mcp: HttpHandler | undefined;
export const handler: HttpHandler = async (event) => (mcp ??= createHandlerFromEnv(process.env))(event);
