import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { fixtures, McpKeyScopeSchema, type McpKeyScope } from '@spark/domain';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createLocalIssuer, type LocalIssuer } from '../auth/localIssuer';
import { createRouter, MAX_BODY_BYTES, type HttpHandler } from '../http/router';
import { routes } from '../http/routes';
import { createLogger, type Logger } from '../log';
import { createMcpKey } from '../services/mcpKeys';
import { createMemoryTable, type MemoryTable } from '../store/memoryTable';
import { createTenantStore } from '../store/tenantStore';
import { seedDemo } from './seed';

const ATHLETES = [fixtures.ATHLETE_AURORA, fixtures.ATHLETE_BOREALIS];
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/** What one local process shares between its transports. */
export interface DevRuntime {
  table: MemoryTable;
  issuer: LocalIssuer;
  /** The time services see. `/__dev/clock` moves it. */
  clock: () => Date;
  logger: Logger;
}

export interface DevServerOptions extends Partial<DevRuntime> {
  port?: number;
  seed?: boolean;
  /** Fixes the starting time. */
  now?: Date;
  /** Serves other adapters on the same port and data, by exact path. They come before the API's routes. */
  mount?: (runtime: DevRuntime) => Readonly<Record<string, HttpHandler>>;
  env?: NodeJS.ProcessEnv;
}

export interface DevServer extends DevRuntime {
  url: string;
  /** A working MCP key for a fictional athlete, such as `aurora`. A reset revokes it. */
  createKey: (athlete: string, scopes?: readonly McpKeyScope[]) => Promise<string>;
  close(): Promise<void>;
}

/** The production router over a memory table and throwaway keys. Data and tokens end with the process. */
export async function startDevServer(options: DevServerOptions = {}): Promise<DevServer> {
  const { port = 0, seed = false, logger = createLogger(), env = process.env } = options;
  const { table = createMemoryTable(), issuer = createLocalIssuer(), clock: baseClock = () => new Date() } = options;
  if (env.NODE_ENV === 'production') throw new Error('The dev server mints credentials and never runs in production');

  // Services see this time. Tokens always use the real clock, so moving it signs nobody out.
  let fixedNow = options.now;
  const now = () => new Date(fixedNow ?? baseClock());
  const authenticate = issuer.authenticator();
  const isAllowedOrigin = (origin: string) => LOOPBACK_ORIGIN.test(origin);
  const router = createRouter({ routes, authenticate, table, logger, isAllowedOrigin, now });
  const runtime: DevRuntime = { table, issuer, clock: now, logger };
  const mounted = new Map(Object.entries(options.mount?.(runtime) ?? {}));

  const storeOf = async (subject: string) => {
    const authorization = `Bearer ${issuer.mintAppToken({ subject })}`;
    return createTenantStore(table, await authenticate({ headers: { authorization } }), { now });
  };

  async function reset(withSeed: boolean) {
    table.clear();
    if (!withSeed) return;
    for (const athlete of ATHLETES) await seedDemo(await storeOf(athlete.subject), athlete, now());
  }
  // Without a seed, a table that the caller filled stays as it is.
  if (seed) await reset(true);

  const createKey: DevServer['createKey'] = async (athlete, scopes = McpKeyScopeSchema.options) => {
    const mutation = { operationId: randomUUID(), expectedRevision: 0, payload: { label: 'Local development', scopes: [...scopes] } };
    const { key } = await createMcpKey(await storeOf(subjectOf(athlete)), mutation, { now: now(), actor: 'athlete' });
    return key!;
  };

  /** Dev-only endpoints, handled before the router so they never exist in the deployed API. */
  async function devRoute(method: string, path: string, body: string): Promise<{ status: number; body: unknown }> {
    if (method === 'POST' && path === '/__dev/token') {
      const input = parseObject(body);
      const { athlete, expiresInSeconds = 3600 } = input;
      if (!isAthlete(athlete) || typeof expiresInSeconds !== 'number') return refused('Send {"athlete":"aurora"}');
      const subject = subjectOf(athlete);
      return { status: 200, body: { subject, expiresInSeconds, token: issuer.mintAppToken({ subject, expiresInSeconds }) } };
    }
    if (method === 'POST' && path === '/__dev/mcp-key') {
      const { athlete, scopes } = parseObject(body);
      const chosen = McpKeyScopeSchema.array().optional().safeParse(scopes);
      if (!isAthlete(athlete) || !chosen.success) return refused('Send {"athlete":"aurora"}, and "scopes":["read"] to limit the key');
      return { status: 200, body: { key: await createKey(athlete, chosen.data) } };
    }
    if (method === 'POST' && path === '/__dev/reset') {
      await reset(parseObject(body).seed !== false && seed);
      return { status: 200, body: { status: 'reset' } };
    }
    if (method === 'POST' && path === '/__dev/clock') {
      const input = parseObject(body);
      const next =
        input.now === null
          ? null
          : typeof input.now === 'string'
            ? new Date(input.now)
            : typeof input.advanceSeconds === 'number'
              ? new Date(now().getTime() + input.advanceSeconds * 1000)
              : undefined;
      if (next === undefined || (next && Number.isNaN(next.getTime()))) {
        return refused('Send {"now":"2026-03-08T07:59:00.000Z"}, {"advanceSeconds":60} or {"now":null}');
      }
      fixedNow = next ?? undefined;
      return { status: 200, body: { now: now().toISOString(), fixed: fixedNow !== undefined } };
    }
    return { status: 404, body: { error: { code: 'not_found', message: 'Not found' } } };
  }

  const server = createServer((request, response) => {
    void (async () => {
      const event = toEvent(request, await readBody(request));
      const result = await (event.rawPath.startsWith('/__dev/') && event.requestContext.http.method !== 'OPTIONS'
        ? devRoute(event.requestContext.http.method, event.rawPath, event.body ?? '').then(({ status, body }) => ({
            statusCode: status,
            headers: {
              'content-type': 'application/json',
              ...(isAllowedOrigin(event.headers.origin ?? '') && {
                'access-control-allow-origin': event.headers.origin ?? '',
              }),
            },
            body: JSON.stringify(body),
          }))
        : (mounted.get(event.rawPath) ?? router)(event)) as APIGatewayProxyStructuredResultV2;
      response.writeHead(result.statusCode ?? 200, result.headers as Record<string, string>).end(result.body);
    })().catch((error: unknown) => {
      logger.error('dev server failure', { error });
      response.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    ...runtime,
    createKey,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

const isAthlete = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value);
const subjectOf = (athlete: string) => `synthetic-sub-${athlete}`;
const refused = (message: string) => ({ status: 422, body: { error: { code: 'validation_failed', message } } });

function parseObject(body: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body || '{}');
    return typeof value === 'object' && value !== null ? { ...value } : {};
  } catch {
    return {};
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    // Keep enough past the limit for the router to answer 413, and drop the rest.
    if (size <= MAX_BODY_BYTES + 65_536) chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

function toEvent(request: IncomingMessage, body: string): APIGatewayProxyEventV2 {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const headers = Object.fromEntries(
    Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(',') : value]),
  );
  const method = request.method ?? 'GET';
  const now = new Date();
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers,
    ...(url.search && { queryStringParameters: Object.fromEntries(url.searchParams) }),
    requestContext: {
      accountId: '000000000000',
      apiId: 'local',
      domainName: 'localhost',
      domainPrefix: 'localhost',
      http: { method, path: url.pathname, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'local' },
      requestId: randomUUID(),
      routeKey: '$default',
      stage: '$default',
      time: now.toISOString(),
      timeEpoch: now.getTime(),
    },
    ...(body && { body }),
    isBase64Encoded: false,
  };
}

/** `--port 8787 --seed` */
export async function main(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: { port: { type: 'string', default: '8787' }, seed: { type: 'boolean', default: false } },
  });
  const server = await startDevServer({ port: Number(values.port), seed: values.seed });
  console.log(`Spark API (memory store, synthetic credentials) at ${server.url}`);
}
