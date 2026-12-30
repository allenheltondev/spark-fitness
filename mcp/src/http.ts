import {
  actorOf,
  ALL_PERMISSIONS,
  AuthUnavailableError,
  createTenantStore,
  ForbiddenError,
  MAX_BODY_BYTES,
  PERMISSIONS,
  requirePermission,
  scopeOf,
  UnauthenticatedError,
  type Authenticate,
  type HttpHandler,
  type Logger,
  type Permission,
  type Table,
} from '@spark/api';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { OAuthProtectedResourceMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createServer, type CallLog } from './server';

export const MCP_PATH = '/mcp';
/** RFC 9728. The resource's path follows the well-known one; the bare form serves clients that leave it out. */
export const METADATA_PATH = '/.well-known/oauth-protected-resource';

export interface McpHandlerOptions {
  /** Must trust delegated clients only. */
  authenticate: Authenticate;
  table: Table;
  logger: Logger;
  /** The user pool, as an OAuth issuer. */
  authorizationServer: string;
  /** Public URL of `/mcp`. */
  resourceUrl: (event: APIGatewayProxyEventV2) => string;
  /** What a client must request for a permission. `spark/read` and so on by default. */
  scope?: (permission: Permission) => string;
  /** Browsers send an Origin. Everything not allowed here is refused; requests without one pass. */
  isAllowedOrigin?: (origin: string) => boolean;
  now?: () => Date;
}

/**
 * Stateless Streamable HTTP for API Gateway. Each request authenticates by itself and gets its own
 * server and transport. Answers are plain JSON: there is no session, so nothing to stream or resume.
 */
export function createMcpHandler(options: McpHandlerOptions): HttpHandler {
  const { logger, isAllowedOrigin = () => false, scope = (permission) => scopeOf(permission) } = options;
  const now = options.now ?? (() => new Date());

  async function dispatch(event: APIGatewayProxyEventV2, calls: CallLog[]): Promise<APIGatewayProxyStructuredResultV2> {
    const { method } = event.requestContext.http;
    const { requestId } = event.requestContext;
    const { origin } = event.headers;
    if (origin && !isAllowedOrigin(origin)) return failure(403, 'forbidden_origin', 'This origin is not allowed');

    if (event.rawPath === METADATA_PATH || event.rawPath === METADATA_PATH + MCP_PATH) {
      if (method !== 'GET') return failure(405, 'method_not_allowed', 'Use GET', { allow: 'GET' });
      const metadata: OAuthProtectedResourceMetadata = {
        resource: options.resourceUrl(event),
        authorization_servers: [options.authorizationServer],
        scopes_supported: ALL_PERMISSIONS.map(scope),
        bearer_methods_supported: ['header'],
        resource_name: 'Spark',
      };
      return json(200, metadata, { 'cache-control': 'public, max-age=300' });
    }
    if (event.rawPath !== MCP_PATH) return failure(404, 'not_found', 'Not found');

    const principal = await options.authenticate({ headers: event.headers });
    requirePermission(principal, PERMISSIONS.read);
    if (method !== 'POST') return failure(405, 'method_not_allowed', 'Use POST', { allow: 'POST' });
    const body = Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8');
    if (body.byteLength > MAX_BODY_BYTES) return failure(413, 'body_too_large', 'The request body is too large');

    const server = createServer({
      principal,
      store: createTenantStore(options.table, principal, { now }),
      service: { now: now(), actor: actorOf(principal) },
      logger,
      logFields: { requestId },
      calls,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(toRequest(event, body));
      const headers = { ...Object.fromEntries(response.headers), 'cache-control': 'no-store' };
      return { statusCode: response.status, headers, body: await response.text() };
    } finally {
      await server.close();
    }
  }

  return async (event) => {
    const { requestId } = event.requestContext;
    const { method } = event.requestContext.http;
    const started = performance.now();
    const calls: CallLog[] = [];
    const fields = () => ({ requestId, method, ms: Math.round(performance.now() - started) });
    try {
      const response = await dispatch(event, calls);
      logger.info('request', { ...fields(), status: response.statusCode, calls });
      return response;
    } catch (error) {
      const response = refusal(error, metadataUrl(options.resourceUrl(event)), scope(PERMISSIONS.read));
      if (response) {
        const reason = error instanceof UnauthenticatedError ? error.reason : undefined;
        logger.warn('request rejected', { ...fields(), status: response.statusCode, reason });
        return response;
      }
      logger.error('request failed', { ...fields(), status: 500, error });
      return failure(500, 'internal', 'Something went wrong');
    }
  };
}

/** Only what the transport reads. The credential stops here. */
function toRequest(event: APIGatewayProxyEventV2, body: Buffer): Request {
  const headers = new Headers();
  for (const name of ['accept', 'content-type', 'mcp-protocol-version']) {
    const value = event.headers[name];
    if (value !== undefined) headers.set(name, value);
  }
  return new Request(`https://spark.invalid${MCP_PATH}`, { method: 'POST', headers, body: body.toString() });
}

function metadataUrl(resource: string): string {
  const { origin, pathname } = new URL(resource);
  return `${origin}${METADATA_PATH}${pathname}`;
}

/** The answers that tell a client how to get a usable token. They never say which check failed. */
function refusal(error: unknown, metadata: string, readScope: string): APIGatewayProxyStructuredResultV2 | undefined {
  if (error instanceof UnauthenticatedError) {
    // RFC 6750: no error code when no credential was sent.
    const problem = error.reason === 'missing' ? '' : 'error="invalid_token", error_description="The access token is not valid", ';
    return failure(401, error.code, error.message, { 'www-authenticate': `Bearer ${problem}resource_metadata="${metadata}"` });
  }
  if (error instanceof ForbiddenError) {
    const challenge = `Bearer error="insufficient_scope", scope="${readScope}", resource_metadata="${metadata}"`;
    return failure(403, 'insufficient_scope', error.message, { 'www-authenticate': challenge });
  }
  if (error instanceof AuthUnavailableError) return failure(503, error.code, error.message, { 'retry-after': '1' });
  return undefined;
}

const failure = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
  json(status, { error: code, error_description: message }, headers);

function json(statusCode: number, body: unknown, headers: Record<string, string> = {}): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
    body: JSON.stringify(body),
  };
}
