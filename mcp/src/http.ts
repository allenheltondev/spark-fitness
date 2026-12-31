import {
  actorOf,
  AuthUnavailableError,
  createTenantStore,
  ForbiddenError,
  MAX_BODY_BYTES,
  PERMISSIONS,
  requirePermission,
  UnauthenticatedError,
  type Authenticate,
  type HttpHandler,
  type Logger,
  type Table,
} from '@spark/api';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createServer, type CallLog } from './server';

/** Within the API. CloudFront removes the `/api` that comes before it. */
export const MCP_PATH = '/mcp';

export interface McpHandlerOptions {
  /** Must accept MCP keys only: the app's own token would act as the athlete. */
  authenticate: Authenticate;
  table: Table;
  logger: Logger;
  /** Browsers send an Origin. Everything not allowed here is refused; requests without one pass. */
  isAllowedOrigin?: (origin: string) => boolean;
  now?: () => Date;
}

/**
 * Stateless Streamable HTTP for API Gateway. Each request authenticates by itself and gets its own
 * server and transport. Answers are plain JSON: there is no session, so nothing to stream or resume.
 */
export function createMcpHandler(options: McpHandlerOptions): HttpHandler {
  const { logger, isAllowedOrigin = () => false } = options;
  const now = options.now ?? (() => new Date());

  async function dispatch(event: APIGatewayProxyEventV2, calls: CallLog[], identified: (keyId: string) => void): Promise<APIGatewayProxyStructuredResultV2> {
    const { method } = event.requestContext.http;
    const { requestId } = event.requestContext;
    const { origin } = event.headers;
    if (origin && !isAllowedOrigin(origin)) return failure(403, 'forbidden_origin', 'This origin is not allowed');

    if (event.rawPath !== MCP_PATH) return failure(404, 'not_found', 'Not found');

    const principal = await options.authenticate({ headers: event.headers });
    identified(principal.clientId);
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
    let keyId: string | undefined;
    const fields = () => ({ requestId, method, keyId, ms: Math.round(performance.now() - started) });
    try {
      const response = await dispatch(event, calls, (id) => (keyId = id));
      logger.info('request', { ...fields(), status: response.statusCode, calls });
      return response;
    } catch (error) {
      const response = refusal(error);
      if (response) {
        const reason = error instanceof UnauthenticatedError ? error.reason : undefined;
        const cause = error instanceof AuthUnavailableError ? error.cause : undefined;
        logger.warn('request rejected', { ...fields(), status: response.statusCode, reason, ...(cause !== undefined && { error: cause }) });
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

/** Every bad key gets the same answer. The log has the reason. */
function refusal(error: unknown): APIGatewayProxyStructuredResultV2 | undefined {
  if (error instanceof UnauthenticatedError) {
    // RFC 6750: no error code when no credential was sent.
    const problem = error.reason === 'missing' ? '' : ', error="invalid_token", error_description="The key is not valid"';
    const message = 'Send a live MCP key as "Authorization: Bearer sparkmcp_…". Create one in Spark, under Settings';
    return failure(401, error.code, message, { 'www-authenticate': `Bearer realm="spark"${problem}` });
  }
  if (error instanceof ForbiddenError) {
    return failure(403, 'insufficient_scope', error.message, { 'www-authenticate': 'Bearer realm="spark", error="insufficient_scope", scope="read"' });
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
