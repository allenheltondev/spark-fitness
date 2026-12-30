import { parseArgs } from 'node:util';
import {
  createLogger,
  LOCAL_COACH_CLIENT_ID,
  startDevServer,
  type DevRuntime,
  type DevServer,
  type DevServerOptions,
  type HttpHandler,
  type Table,
} from '@spark/api';
import { createMcpHandler, MCP_PATH, METADATA_PATH } from '../http';

const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export type DevMcpOptions = Pick<DevRuntime, 'issuer'> & Partial<Pick<DevRuntime, 'clock' | 'logger'>> & { table: Table };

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

/**
 * The API's dev server with `/mcp` beside its routes: one process, table, issuer and clock, so what the
 * athlete logs in the app shows up for the coach. `/__dev/token`, `/clock` and `/reset` act on both.
 */
export function startDevStack(options: Omit<DevServerOptions, 'mount'> = {}): Promise<DevServer> {
  return startDevServer({
    ...options,
    mount: (runtime) => {
      const handler = createDevMcpHandler(runtime);
      return { [MCP_PATH]: handler, [METADATA_PATH]: handler, [METADATA_PATH + MCP_PATH]: handler };
    },
  });
}

/** `--port 8787 --seed` */
export async function main(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: { port: { type: 'string', default: '8787' }, seed: { type: 'boolean', default: false } },
  });
  const { url } = await startDevStack({ port: Number(values.port), seed: values.seed });
  console.log(`Spark API at ${url} and MCP at ${url}${MCP_PATH} (one memory store, synthetic credentials)`);
}
