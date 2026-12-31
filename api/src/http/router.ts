import { validateSchema } from '@spark/domain';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { z } from 'zod';
import type { Authenticate } from '../auth/authenticator';
import { actorOf, requirePermission, type Permission, type Principal } from '../auth/principal';
import {
  AuthUnavailableError,
  ForbiddenError,
  invalid,
  NotFoundError,
  OperationConflictError,
  RevisionConflictError,
  ServiceError,
  StoreBusyError,
  UnauthenticatedError,
  ValidationFailedError,
} from '../errors';
import type { Logger } from '../log';
import type { ServiceContext } from '../services/operations';
import type { Table } from '../store/table';
import { createTenantStore, type PageOptions, type TenantStore } from '../store/tenantStore';

/** Room for a detailed phase of eight weeks or more, sent whole. Storage has its own limit, in `reconcile`. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Lambda caps responses at 6 MB. */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export interface RequestContext {
  principal: Principal;
  /** Already bound to the principal. */
  store: TenantStore;
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, string | undefined>>;
  now: Date;
  /** Time and actor for services that change data. */
  service: ServiceContext;
  /** Parsed JSON body, checked against the schema. Failures answer 422 with field paths. */
  body: <S extends z.ZodType>(schema: S) => z.output<S>;
  /** `limit`, `cursor` and `order=desc` from the query string. */
  page: () => PageOptions;
}

export interface JsonResult {
  status?: number;
  body: unknown;
}

interface RouteBase {
  method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE';
  /** Such as `/sessions/{sessionId}`. */
  path: string;
}
export type Route =
  | (RouteBase & {
      permissions: readonly [Permission, ...Permission[]];
      /** For training logs and MCP keys. Anyone but Spark's own client gets 403, whatever their permissions. */
      athleteOnly?: true;
      handle(context: RequestContext): Promise<JsonResult>;
    })
  | (RouteBase & { public: true; handle(): Promise<JsonResult> });

export interface RouterOptions {
  routes: readonly Route[];
  authenticate: Authenticate;
  table: Table;
  logger: Logger;
  isAllowedOrigin: (origin: string) => boolean;
  now?: () => Date;
}

export type HttpHandler = (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2>;

/** Failures that exist only in HTTP. */
class HttpError extends ServiceError {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function createRouter(options: RouterOptions): HttpHandler {
  const now = options.now ?? (() => new Date());
  const routes = options.routes.map((route) => ({ route, pattern: route.path.split('/') }));

  async function dispatch(event: APIGatewayProxyEventV2, method: string): Promise<{ result: JsonResult; path: string }> {
    const segments = event.rawPath.split('/');
    const matches = routes.flatMap(({ route, pattern }) => {
      const params = matchPath(pattern, segments);
      return params ? [{ route, params }] : [];
    });
    const match = matches.find(({ route }) => route.method === method);
    if (match && 'public' in match.route) return { result: await match.route.handle(), path: match.route.path };

    // Authenticate before answering 404 so that unauthenticated callers cannot map the API.
    // `requestContext.authorizer` is ignored: this check is the one that counts, locally and deployed.
    const principal = await options.authenticate({ headers: event.headers });
    if (!match) {
      if (matches.length > 0) throw new HttpError(405, 'method_not_allowed', 'This method is not supported here');
      throw new NotFoundError();
    }
    const { route, params } = match;
    if ('public' in route) throw new NotFoundError();
    for (const permission of route.permissions) requirePermission(principal, permission);
    const actor = actorOf(principal);
    if (route.athleteOnly && actor !== 'athlete') throw new ForbiddenError('athlete');
    const query = event.queryStringParameters ?? {};
    const time = now();
    const result = await route.handle({
      principal,
      store: createTenantStore(options.table, principal, { now }),
      params,
      query,
      now: time,
      service: { now: time, actor },
      body: (schema) => parseBody(event, schema),
      page: () => parsePage(query),
    });
    return { result, path: route.path };
  }

  return async (event) => {
    const { method } = event.requestContext.http;
    const { requestId } = event.requestContext;
    const cors = corsHeaders(event.headers.origin, options.isAllowedOrigin);
    if (method === 'OPTIONS') return { statusCode: 204, headers: cors };
    const started = performance.now();
    let response: APIGatewayProxyStructuredResultV2;
    try {
      const { result, path } = await dispatch(event, method);
      response = json(result.status ?? 200, result.body);
      if (Buffer.byteLength(response.body ?? '') > MAX_RESPONSE_BYTES) {
        throw new HttpError(413, 'response_too_large', 'Too much data for one response. Page through /records instead');
      }
      options.logger.info('request', { requestId, method, route: path, status: response.statusCode, ms: elapsed(started) });
    } catch (error) {
      response = failure(error, requestId);
      const fields = { requestId, method, status: response.statusCode, ms: elapsed(started) };
      if (!(error instanceof ServiceError)) options.logger.error('request failed', { ...fields, error });
      else {
        const reason = error instanceof UnauthenticatedError ? error.reason : undefined;
        options.logger.warn('request rejected', { ...fields, code: error.code, reason });
      }
    }
    return { ...response, headers: { ...response.headers, ...cors } };
  };
}

const elapsed = (started: number) => Math.round(performance.now() - started);

function matchPath(pattern: readonly string[], segments: readonly string[]): Record<string, string> | undefined {
  if (pattern.length !== segments.length) return undefined;
  const params: Record<string, string> = {};
  for (const [i, part] of pattern.entries()) {
    const segment = segments[i]!;
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    if (!name) {
      if (part !== segment) return undefined;
      continue;
    }
    try {
      params[name] = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
  }
  return params;
}

function parseBody<S extends z.ZodType>(event: APIGatewayProxyEventV2, schema: S): z.output<S> {
  const bytes = Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8');
  if (bytes.byteLength > MAX_BODY_BYTES) throw new HttpError(413, 'body_too_large', 'The request body is too large');
  let input: unknown;
  try {
    input = JSON.parse(bytes.toString());
  } catch {
    throw new HttpError(400, 'invalid_json', 'The request body must be JSON');
  }
  const result = validateSchema(schema, input);
  if (!result.ok) throw new ValidationFailedError(result.issues);
  return result.value;
}

function parsePage({ limit, cursor, order }: RequestContext['query']): PageOptions {
  if (order !== undefined && order !== 'asc' && order !== 'desc') {
    throw invalid('order', 'invalid_value', 'Unknown order', 'Use asc or desc');
  }
  return {
    // The store rejects NaN and anything out of range.
    ...(limit !== undefined && { limit: /^\d+$/.test(limit) ? Number(limit) : NaN }),
    ...(cursor !== undefined && { cursor }),
    ...(order === 'desc' && { descending: true }),
  };
}

function json(statusCode: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
    body: JSON.stringify(body),
  };
}

function statusOf(error: ServiceError): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof UnauthenticatedError) return 401;
  if (error instanceof ForbiddenError) return 403;
  if (error instanceof NotFoundError) return 404;
  if (error instanceof RevisionConflictError || error instanceof OperationConflictError) return 409;
  if (error instanceof ValidationFailedError) return 422;
  if (error instanceof AuthUnavailableError || error instanceof StoreBusyError) return 503;
  return 500;
}

function failure(error: unknown, requestId: string): APIGatewayProxyStructuredResultV2 {
  if (!(error instanceof ServiceError)) {
    return json(500, { error: { code: 'internal', message: 'Something went wrong', requestId } });
  }
  const status = statusOf(error);
  return json(
    status,
    {
      error: {
        code: error.code,
        message: error.message,
        requestId,
        ...(error instanceof RevisionConflictError && { currentRevision: error.currentRevision }),
        ...(error instanceof ValidationFailedError && { issues: error.issues }),
      },
    },
    status === 401 ? { 'www-authenticate': 'Bearer' } : status === 503 ? { 'retry-after': '1' } : {},
  );
}

/**
 * For the local server, where the app runs on another port. Deployed, the app and API share an origin
 * behind CloudFront, no route answers a preflight and `isAllowedOrigin` matches no site.
 */
function corsHeaders(origin: string | undefined, isAllowed: RouterOptions['isAllowedOrigin']): Record<string, string> {
  if (!origin || !isAllowed(origin)) return { vary: 'origin' };
  return {
    vary: 'origin',
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET,PUT,POST,PATCH,DELETE',
    'access-control-allow-headers': 'authorization,content-type',
    'access-control-max-age': '600',
  };
}
