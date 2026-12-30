import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import {
  ALL_PERMISSIONS,
  createLocalIssuer,
  createLogger,
  createMemoryTable,
  createTenantStore,
  LOCAL_COACH_CLIENT_ID,
  MAX_BODY_BYTES,
  PERMISSIONS,
  seedDemo,
  type HttpHandler,
  type LocalIssuer,
  type Logger,
  type Table,
} from '@spark/api';
import { fixtures } from '@spark/domain';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { z } from 'zod';
import { createMcpHandler, MCP_PATH } from '../http';

const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export interface DevMcpOptions {
  /** Share the API dev server's table and issuer to see one athlete through both. */
  table: Table;
  issuer: LocalIssuer;
  clock?: () => Date;
  logger?: Logger;
}

/** The production handler over any table, for the local issuer's delegated tokens. */
export function createDevMcpHandler({ table, issuer, clock, logger = createLogger() }: DevMcpOptions): HttpHandler {
  return createMcpHandler({
    authenticate: issuer.authenticator([{ clientId: LOCAL_COACH_CLIENT_ID, kind: 'delegated' }]),
    table,
    logger,
    // Fictional. No authorization server runs locally; get a token from /__dev/token.
    authorizationServer: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_SyntheticPool',
    resourceUrl: ({ headers }) => `http://${headers.host ?? 'localhost'}${MCP_PATH}`,
    isAllowedOrigin: (origin) => LOOPBACK_ORIGIN.test(origin),
    ...(clock && { now: clock }),
  });
}

export interface DevMcpServer {
  url: string;
  close(): Promise<void>;
}

const TokenRequestSchema = z.strictObject({
  athlete: z.string().regex(/^[a-z0-9-]{1,40}$/),
  permissions: z.array(z.enum(ALL_PERMISSIONS)).default([...ALL_PERMISSIONS]),
});

/** Serves the handler on 127.0.0.1, with `POST /__dev/token` in place of an OAuth flow. */
export async function startDevMcpServer(options: DevMcpOptions & { port?: number; env?: NodeJS.ProcessEnv }): Promise<DevMcpServer> {
  if ((options.env ?? process.env).NODE_ENV === 'production') {
    throw new Error('The dev server mints credentials and never runs in production');
  }
  const { issuer, logger = createLogger() } = options;
  const handler = createDevMcpHandler({ ...options, logger });

  const mintToken = (body: string): APIGatewayProxyStructuredResultV2 => {
    const input = TokenRequestSchema.safeParse(parse(body));
    const headers = { 'content-type': 'application/json' };
    if (!input.success) {
      return { statusCode: 422, headers, body: JSON.stringify({ error: 'Send {"athlete":"aurora","permissions":["spark/read"]}' }) };
    }
    const { athlete, permissions } = input.data;
    const token = issuer.mintDelegatedToken({ subject: `synthetic-sub-${athlete}`, permissions });
    return { statusCode: 200, headers, body: JSON.stringify({ token, permissions }) };
  };

  const server = createServer((request, response) => {
    void (async () => {
      const event = toEvent(request, await readBody(request));
      const result =
        event.rawPath === '/__dev/token' && event.requestContext.http.method === 'POST'
          ? mintToken(event.body ?? '')
          : await handler(event);
      response.writeHead(result.statusCode ?? 200, result.headers as Record<string, string>).end(result.body);
    })().catch((error: unknown) => {
      logger.error('dev server failure', { error });
      response.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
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

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    // Keep enough past the limit for the handler to answer 413, and drop the rest.
    if (size <= MAX_BODY_BYTES + 65_536) chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

function toEvent(request: IncomingMessage, body: string): APIGatewayProxyEventV2 {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const method = request.method ?? 'GET';
  const now = new Date();
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: Object.fromEntries(
      Object.entries(request.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(',') : value]),
    ),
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

/** `--port 8788`. Seeds the API's two synthetic athletes around the current time. */
export async function main(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({ args: [...argv], options: { port: { type: 'string', default: '8788' } } });
  const table = createMemoryTable();
  const issuer = createLocalIssuer();
  for (const athlete of [fixtures.ATHLETE_AURORA, fixtures.ATHLETE_BOREALIS]) {
    const token = issuer.mintDelegatedToken({ subject: athlete.subject, permissions: [PERMISSIONS.plan] });
    const principal = await issuer.authenticator()({ headers: { authorization: `Bearer ${token}` } });
    await seedDemo(createTenantStore(table, principal), athlete, new Date());
  }
  const server = await startDevMcpServer({ table, issuer, port: Number(values.port) });
  console.log(`Spark MCP (memory store, synthetic credentials) at ${server.url}${MCP_PATH}`);
}
