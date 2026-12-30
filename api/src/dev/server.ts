import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { fixtures } from '@spark/domain';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createLocalIssuer } from '../auth/localIssuer';
import { createRouter, MAX_BODY_BYTES } from '../http/router';
import { routes } from '../http/routes';
import { createLogger, type Logger } from '../log';
import { createMemoryTable } from '../store/memoryTable';
import { createTenantStore } from '../store/tenantStore';
import { seedDemo } from './seed';

const ATHLETES = [fixtures.ATHLETE_AURORA, fixtures.ATHLETE_BOREALIS];
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export interface DevServer {
  url: string;
  close(): Promise<void>;
}

/** The production router over a memory table and throwaway keys. Data and tokens end with the process. */
export async function startDevServer(
  options: { port?: number; seed?: boolean; now?: Date; logger?: Logger; env?: NodeJS.ProcessEnv } = {},
): Promise<DevServer> {
  const { port = 0, seed = false, logger = createLogger(), env = process.env } = options;
  if (env.NODE_ENV === 'production') throw new Error('The dev server mints credentials and never runs in production');

  // Services see this time. Tokens always use the real clock, so moving it signs nobody out.
  let fixedNow = options.now;
  const now = () => new Date(fixedNow ?? Date.now());
  const table = createMemoryTable();
  const issuer = createLocalIssuer();
  const authenticate = issuer.authenticator();
  const isAllowedOrigin = (origin: string) => LOOPBACK_ORIGIN.test(origin);
  const router = createRouter({ routes, authenticate, table, logger, isAllowedOrigin, now });

  async function reset(withSeed: boolean) {
    table.clear();
    if (!withSeed) return;
    for (const athlete of ATHLETES) {
      const authorization = `Bearer ${issuer.mintAppToken({ subject: athlete.subject })}`;
      const principal = await authenticate({ headers: { authorization } });
      await seedDemo(createTenantStore(table, principal, { now }), athlete, now());
    }
  }
  await reset(seed);

  /** Dev-only endpoints, handled before the router so they never exist in the deployed API. */
  async function devRoute(method: string, path: string, body: string): Promise<{ status: number; body: unknown }> {
    if (method === 'POST' && path === '/__dev/token') {
      const input = parseObject(body);
      const { athlete, expiresInSeconds = 3600 } = input;
      if (typeof athlete !== 'string' || !/^[a-z0-9-]{1,40}$/.test(athlete) || typeof expiresInSeconds !== 'number') {
        return { status: 422, body: { error: { code: 'validation_failed', message: 'Send {"athlete":"aurora"}' } } };
      }
      const subject = `synthetic-sub-${athlete}`;
      return { status: 200, body: { subject, expiresInSeconds, token: issuer.mintAppToken({ subject, expiresInSeconds }) } };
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
        const message = 'Send {"now":"2026-03-08T07:59:00.000Z"}, {"advanceSeconds":60} or {"now":null}';
        return { status: 422, body: { error: { code: 'validation_failed', message } } };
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
        : router(event)) as APIGatewayProxyStructuredResultV2;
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
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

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
