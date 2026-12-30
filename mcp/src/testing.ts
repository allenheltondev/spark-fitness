import {
  actorOf,
  createLocalIssuer,
  createLogger,
  createMemoryTable,
  createTenantStore,
  keys,
  PERMISSIONS,
  type MemoryTable,
  type Permission,
} from '@spark/api';
import { fixtures, type PhaseDraft } from '@spark/domain';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { startDevStack } from './dev/server';
import { MCP_PATH } from './http';

export const { read, plan, sensitive } = PERMISSIONS;
export const AURORA = fixtures.ATHLETE_AURORA;
export const BOREALIS = fixtures.ATHLETE_BOREALIS;
/** Before the phase begins. */
export const SUNDAY = '2026-01-04T18:00:00.000Z';
/** 09:00 in Chicago on the day `day-4` is planned. */
export const MONDAY = '2026-01-12T15:00:00.000Z';

export interface Answer {
  data: Record<string, unknown>;
  error?: { code: string; message: string; currentRevision?: number; issues?: { path: string; severity: string; code: string; remediation: string }[] };
  text: string;
  raw: CallToolResult;
}

/** The real SDK client over loopback HTTP, on a table whose writes are counted. */
export async function createWorld(now = SUNDAY) {
  const inner = createMemoryTable();
  const log: string[] = [];
  const state = { now: new Date(now), writes: 0 };
  const table: MemoryTable = {
    ...inner,
    write: async (writes) => {
      await inner.write(writes);
      state.writes++;
    },
  };
  const issuer = createLocalIssuer();
  const server = await startDevStack({ table, issuer, clock: () => state.now, logger: createLogger((line) => log.push(line)) });
  const clients: Client[] = [];

  /** The athlete's own app, which logs training. */
  const app = async (subject: string) => {
    const principal = await issuer.authenticator()({ headers: { authorization: `Bearer ${issuer.mintAppToken({ subject })}` } });
    const store = createTenantStore(table, principal, { now: () => state.now });
    return { store, ctx: () => ({ now: state.now, actor: actorOf(principal) }) };
  };

  const connect = async (subject: string, permissions: readonly Permission[] = [read, plan, sensitive]) => {
    const token = issuer.mintDelegatedToken({ subject, permissions });
    const client = new Client({ name: 'synthetic-coach', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(server.url + MCP_PATH), { requestInit: { headers: { authorization: `Bearer ${token}` } } }),
    );
    clients.push(client);
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Answer> => {
      const raw = (await client.callTool({ name, arguments: args })) as CallToolResult;
      const data = (raw.structuredContent ?? {}) as Answer['data'];
      const text = raw.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n');
      return { data, text, raw, ...(raw.isError && { error: data.error as NonNullable<Answer['error']> }) };
    };
    return { client, call, token };
  };

  const post = (body: unknown, headers: Record<string, string> = {}, path = MCP_PATH) =>
    fetch(server.url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(body),
    });

  for (const { subject, profile } of [AURORA, BOREALIS]) {
    await (await app(subject)).store.putItem({ key: keys.profile(), type: 'profile', data: profile }, 0);
  }
  return {
    url: server.url,
    table,
    issuer,
    log,
    state,
    app,
    connect,
    post,
    close: async () => {
      await Promise.all(clients.map((client) => client.close()));
      await server.close();
    },
  };
}
export type World = Awaited<ReturnType<typeof createWorld>>;

export function draftOf(athlete = AURORA, change: Partial<PhaseDraft> = {}): PhaseDraft {
  const { revision: _, ...draft } = structuredClone(athlete.phase);
  return { ...draft, exceptions: [], ...change };
}

let operations = 0;
/** The two fields every write carries. */
export const write = (expectedRevision: number) => ({ expectedRevision, operationId: `op-${++operations}` });
export const mutation = <P>(expectedRevision: number, payload: P) => ({ ...write(expectedRevision), payload });
