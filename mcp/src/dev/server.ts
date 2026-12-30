import { parseArgs } from 'node:util';
import {
  createLogger,
  createMcpKeyAuthenticator,
  startDevServer,
  type DevRuntime,
  type DevServer,
  type DevServerOptions,
  type HttpHandler,
  type Table,
} from '@spark/api';
import { createMcpHandler, MCP_PATH } from '../http';

const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export type DevMcpOptions = Partial<Pick<DevRuntime, 'clock' | 'logger'>> & { table: Table };

/** The production handler over any table. */
export function createDevMcpHandler({ table, clock, logger = createLogger() }: DevMcpOptions): HttpHandler {
  const time = clock && { now: clock };
  return createMcpHandler({
    authenticate: createMcpKeyAuthenticator({ table, ...time }),
    table,
    logger,
    isAllowedOrigin: (origin) => LOOPBACK_ORIGIN.test(origin),
    ...time,
  });
}

/**
 * The API's dev server with `/mcp` beside its routes: one process, table and clock, so what the athlete
 * logs in the app shows up for the coach. `/__dev/mcp-key`, `/clock` and `/reset` act on both.
 */
export function startDevStack(options: Omit<DevServerOptions, 'mount'> = {}): Promise<DevServer> {
  return startDevServer({ ...options, mount: (runtime) => ({ [MCP_PATH]: createDevMcpHandler(runtime) }) });
}

/** `--port 8787 --seed` */
export async function main(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({
    args: [...argv],
    options: { port: { type: 'string', default: '8787' }, seed: { type: 'boolean', default: false } },
  });
  const { url, createKey } = await startDevStack({ port: Number(values.port), seed: values.seed });
  console.log(`Spark API at ${url} and MCP at ${url}${MCP_PATH} (one memory store, synthetic credentials)`);
  if (values.seed) {
    console.log(`Aurora's MCP key, until this server stops or resets:\nexport SPARK_MCP_KEY='${await createKey('aurora')}'`);
  }
}
