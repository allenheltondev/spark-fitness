import { fixtures, MAX_LIVE_MCP_KEYS, type McpKeyScope } from '@spark/domain';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { beforeEach, describe, expect, it } from 'vitest';
import { createLocalIssuer } from '../auth/localIssuer';
import { createMcpKeyAuthenticator, LAST_USED_INTERVAL_MS } from '../auth/mcpKeys';
import { actorOf, PERMISSIONS } from '../auth/principal';
import { AuthUnavailableError } from '../errors';
import { createRouter } from '../http/router';
import { routes } from '../http/routes';
import { createLogger } from '../log';
import { keys, lookupKey, partitionOf } from '../store/keys';
import { createMemoryTable } from '../store/memoryTable';
import type { Table, TableItem, TableWrite } from '../store/table';
import { createTenantStore, type TenantStore } from '../store/tenantStore';
import { createStubbedDynamoTable } from '../store/testing';
import { createMcpKey, listMcpKeys, revokeMcpKey } from './mcpKeys';
import { at, op } from './testing';

const { ATHLETE_AURORA: A, ATHLETE_BOREALIS: B } = fixtures;
const NOW = '2026-01-20T12:00:00.000Z';
const later = (ms: number) => new Date(Date.parse(NOW) + ms);
const DAY = 86_400_000;
const ctx = at(NOW);
const issuer = createLocalIssuer();
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const input = (label = 'Laptop', scopes: McpKeyScope[] = ['read'], days?: number) => op(0, { label, scopes, ...(days && { days }) });

describe.each([
  ['memory', createMemoryTable],
  ['DynamoDB requests', createStubbedDynamoTable],
])('MCP keys on %s', (_, createTable) => {
  let table: Table;
  let written: TableItem[];
  let failWrites: boolean;
  let a: TenantStore;
  let b: TenantStore;

  beforeEach(async () => {
    const inner = createTable();
    written = [];
    failWrites = false;
    table = {
      ...inner,
      write: async (writes: readonly TableWrite[]) => {
        if (failWrites) throw new Error('throttled');
        await inner.write(writes);
        written.push(...writes.flatMap((write) => (write.type === 'put' ? [write.item] : [])));
      },
    };
    const storeOf = async (subject: string) =>
      createTenantStore(table, await issuer.authenticator()(bearer(issuer.mintAppToken({ subject }))), { now: () => ctx.now });
    [a, b] = [await storeOf(A.subject), await storeOf(B.subject)];
  });

  const mint = async (store = a, ...options: Parameters<typeof input>) => {
    const { key, info } = await createMcpKey(store, input(...options), ctx);
    return { key: key!, id: info.id, info };
  };
  const verify = (key: string, now = ctx.now) => createMcpKeyAuthenticator({ table, now: () => now })(bearer(key));
  const reasonOf = (key: string, now?: Date) => verify(key, now).then(() => 'accepted', (error: { reason: string }) => error.reason);

  it('shows the key once and stores only a hash, outside the athlete’s records', async () => {
    const { key, id, info } = await mint(a, 'Laptop', ['sensitive', 'read']);
    expect(key).toMatch(/^sparkmcp_[0-9a-f]{16}\.[\w-]{43}$/);
    expect(info).toEqual({
      id,
      label: 'Laptop',
      scopes: ['read', 'sensitive'],
      createdAt: NOW,
      expiresAt: '2026-04-20T12:00:00.000Z',
      lastUsedAt: null,
    });
    expect(await listMcpKeys(a)).toEqual([info]);

    const { secretHash } = (await table.get(lookupKey(id)))!.data as { secretHash: string };
    expect(JSON.stringify(written)).not.toContain(key.split('.')[1]);
    expect(JSON.stringify(written.filter(({ pk }) => pk.startsWith('USER#')))).not.toContain(secretHash);
    expect(JSON.stringify(await a.exportAll())).not.toMatch(/mcp|Laptop/i);
    // DynamoDB removes both items once the key is dead.
    const expiring = written.filter(({ type }) => type === 'mcp-key' || type === 'mcp-key-lookup');
    expect(expiring.map(({ expiresAt }) => expiresAt)).toEqual([1776686400, 1776686400]);
  });

  it('makes one key per operation, and never repeats the secret', async () => {
    const mutation = input();
    const first = await createMcpKey(a, mutation, ctx);
    expect(await createMcpKey(a, mutation, ctx)).toEqual({ key: null, info: first.info });
    expect(await listMcpKeys(a)).toHaveLength(1);
    await expect(createMcpKey(a, { ...mutation, payload: { label: 'Other', scopes: ['read'] } }, ctx)).rejects.toHaveProperty('code', 'operation_conflict');

    const racing = input('Raced');
    const answers = await Promise.all([1, 2, 3].map(() => createMcpKey(a, racing, ctx)));
    const shown = answers.flatMap(({ key }) => key ?? []);
    expect(shown).toHaveLength(1);
    expect(await reasonOf(shown[0]!)).toBe('accepted');
    expect(await listMcpKeys(a)).toHaveLength(2);
  });

  it('holds the limit when several are made at once, and frees places', async () => {
    for (let i = 1; i < MAX_LIVE_MCP_KEYS - 1; i++) await mint();
    const short = await mint(a, 'Short', ['read'], 1);
    const race = await Promise.allSettled([mint(), mint(), mint()]);
    expect(race.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    for (const result of race) {
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ issues: [{ code: 'key_limit' }] });
    }
    // The other athlete has places of their own.
    await mint(b);

    await createMcpKey(a, input('After one expired'), at(later(DAY).toISOString()));
    await revokeMcpKey(a, short.id);
    const [newest] = await listMcpKeys(a);
    await revokeMcpKey(a, newest!.id);
    await mint();
    await expect(mint()).rejects.toMatchObject({ issues: [{ code: 'key_limit' }] });
  });

  it('resolves the owner and only the key’s permissions, as a coach', async () => {
    const { key, id } = await mint(a, 'Laptop', ['read', 'plan']);
    const principal = await verify(key);
    expect(principal).toMatchObject({ subject: A.subject, tokenUse: 'key', clientId: id });
    expect([...principal.permissions]).toEqual([PERMISSIONS.read, PERMISSIONS.plan]);
    expect(actorOf(principal)).toBe('coach');
  });

  it('refuses every credential that is not a live key', async () => {
    const mine = await mint(a, 'Laptop', ['read'], 1);
    const theirs = await mint(b);
    const [, secretB] = theirs.key.split('.');
    expect(await reasonOf(`sparkmcp_${mine.id}.${secretB}`)).toBe('wrong_secret');
    expect(await reasonOf(`sparkmcp_${'0'.repeat(16)}.${secretB}`)).toBe('unknown_key');
    expect(await reasonOf(mine.key, later(DAY - 1))).toBe('accepted');
    expect(await reasonOf(mine.key, later(DAY))).toBe('expired');
    const idToken = issuer.mintAppToken({ subject: A.subject });
    for (const other of [idToken, `${mine.key}x`, mine.key.toUpperCase(), `sparkmcp_${mine.id}.`, mine.key.slice(9), `${mine.key},${mine.key}`]) {
      expect(await reasonOf(other), other).toBe('malformed');
    }
    await expect(createMcpKeyAuthenticator({ table })({ headers: {} })).rejects.toHaveProperty('reason', 'missing');
    await expect(createMcpKeyAuthenticator({ table })({ headers: { authorization: `Basic ${mine.key}` } })).rejects.toHaveProperty('reason', 'malformed');
  });

  it('revokes at once, repeatably, and only the athlete’s own', async () => {
    const { key, id } = await mint();
    await revokeMcpKey(b, id);
    expect(await reasonOf(key)).toBe('accepted');
    await revokeMcpKey(a, id);
    expect(await reasonOf(key)).toBe('unknown_key');
    expect(await table.get(lookupKey(id))).toBeUndefined();
    expect(await listMcpKeys(a)).toEqual([]);
    await revokeMcpKey(a, id);
  });

  it('removes an expired key whose lookup DynamoDB already removed', async () => {
    const { id } = await mint(a, 'Old', ['read'], 1);
    await table.write([{ type: 'delete', key: lookupKey(id), condition: { state: 'revision', revision: 1 } }]);
    await revokeMcpKey(a, id);
    expect(await listMcpKeys(a)).toEqual([]);
  });

  describe('revoking a key that is only half there', () => {
    const remove = (key: { pk: string; sk: string }) => table.write([{ type: 'delete', key, condition: { state: 'revision', revision: 1 } }]);
    const ownKey = (id: string) => ({ pk: partitionOf(A.subject), sk: keys.mcpKey(id) });

    it('deletes a live key’s record when its lookup is gone', async () => {
      const { key, id } = await mint();
      await remove(lookupKey(id));
      await revokeMcpKey(a, id);
      expect(await listMcpKeys(a)).toEqual([]);
      expect(await reasonOf(key)).toBe('unknown_key');
    });

    it('deletes the lookup when the record is gone, for its owner only', async () => {
      const { id } = await mint();
      await remove(ownKey(id));
      await revokeMcpKey(b, id);
      expect(await table.get(lookupKey(id))).toBeDefined();
      await revokeMcpKey(a, id);
      expect(await table.get(lookupKey(id))).toBeUndefined();
      await revokeMcpKey(a, id);
    });

    it('deletes both when the key’s record cannot be read', async () => {
      const { key, id } = await mint();
      await table.write([{ type: 'put', item: { ...ownKey(id), type: 'mcp-key', revision: 7, data: { odd: true } }, condition: { state: 'revision', revision: 1 } }]);
      await table.write([
        { type: 'put', item: { ...lookupKey(id), type: 'mcp-key-lookup', revision: 1, data: { subject: A.subject } }, condition: { state: 'revision', revision: 1 } },
      ]);
      await revokeMcpKey(a, id);
      expect(await reasonOf(key)).toBe('unknown_key');
      expect(await table.get(ownKey(id))).toBeUndefined();
    });

    it('starts over when DynamoDB or another tap removes a part first', async () => {
      const { key, id } = await mint();
      let raced = false;
      const racing: Table = {
        ...table,
        write: async (writes) => {
          if (!raced) {
            raced = true;
            await remove(lookupKey(id));
          }
          return table.write(writes);
        },
      };
      const principal = await issuer.authenticator()(bearer(issuer.mintAppToken({ subject: A.subject })));
      await revokeMcpKey(createTenantStore(racing, principal), id);
      expect(await reasonOf(key)).toBe('unknown_key');
      expect(await table.get(ownKey(id))).toBeUndefined();

      const twice = await mint();
      await Promise.all([revokeMcpKey(a, twice.id), revokeMcpKey(a, twice.id), revokeMcpKey(a, twice.id)]);
      expect(await listMcpKeys(a)).toEqual([]);
    });
  });

  it('keeps what a key writes apart from the athlete’s own operations', async () => {
    const [one, two] = [await mint(a, 'One', ['read', 'plan']), await mint(a, 'Two', ['read', 'plan'])];
    const [first, second] = [createTenantStore(table, await verify(one.key)), createTenantStore(table, await verify(two.key))];
    const taken = input('Third');
    await first.withIdempotency(taken.operationId, 'poison', () => 'first');
    expect(await second.withIdempotency(taken.operationId, 'other', () => 'second')).toBe('second');
    expect(await first.withIdempotency(taken.operationId, 'poison', () => 'again')).toBe('first');
    await expect(first.withIdempotency(taken.operationId, 'changed', () => null)).rejects.toHaveProperty('code', 'operation_conflict');
    expect((await createMcpKey(a, taken, ctx)).key).toMatch(/^sparkmcp_/);
    expect((await a.exportAll()).records).toEqual([]);
  });

  it('records use every few minutes, without ever refusing or reviving a key', async () => {
    const { key, id } = await mint();
    const lastUsed = async () => (await listMcpKeys(a))[0]?.lastUsedAt;
    failWrites = true;
    expect(await reasonOf(key)).toBe('accepted');
    expect(await lastUsed()).toBeNull();
    failWrites = false;
    await verify(key);
    expect(await lastUsed()).toBe(NOW);
    const { length } = written;
    await verify(key, later(LAST_USED_INTERVAL_MS - 1));
    expect(written).toHaveLength(length);
    await verify(key, later(LAST_USED_INTERVAL_MS));
    expect(await lastUsed()).toBe(later(LAST_USED_INTERVAL_MS).toISOString());

    // Revoked between the read of the record and the write of its last use.
    const record = keys.mcpKey(id);
    const racing: Table = {
      ...table,
      get: async (address) => {
        const item = await table.get(address);
        if (address.sk === record) await revokeMcpKey(a, id);
        return item;
      },
    };
    await createMcpKeyAuthenticator({ table: racing, now: () => later(DAY) })(bearer(key));
    expect(await listMcpKeys(a)).toEqual([]);
  });

  it('is unavailable, not rejected, when keys cannot be read', async () => {
    const { key } = await mint();
    const broken = createMcpKeyAuthenticator({ table: { ...table, get: () => Promise.reject(new Error('offline')) } });
    await expect(broken(bearer(key))).rejects.toBeInstanceOf(AuthUnavailableError);
  });
});

describe('MCP key routes', () => {
  it('serve only the athlete’s own sign-in', async () => {
    const table = createMemoryTable();
    const lines: string[] = [];
    const router = createRouter({
      routes,
      authenticate: issuer.authenticator(),
      table,
      logger: createLogger((line) => lines.push(line)),
      isAllowedOrigin: () => false,
      now: () => ctx.now,
    });
    const call = async (method: string, path: string, token: string, body?: object) => {
      const event = {
        rawPath: path,
        headers: { authorization: `Bearer ${token}` },
        requestContext: { requestId: 'r', http: { method, path } },
        ...(body && { body: JSON.stringify(body) }),
      } as unknown as APIGatewayProxyEventV2;
      const response = await router(event);
      return { status: response.statusCode, body: JSON.parse(response.body!) as Record<string, unknown> };
    };
    const tokenA = issuer.mintAppToken({ subject: A.subject });
    const created = await call('POST', '/mcp-keys', tokenA, input('Laptop', ['read', 'plan', 'sensitive']));
    expect(created.status).toBe(200);
    const { key, info } = created.body as { key: string; info: { id: string } };
    expect((await call('GET', '/mcp-keys', tokenA)).body).toEqual({ items: [info] });

    const delegated = issuer.mintDelegatedToken({ subject: A.subject, permissions: Object.values(PERMISSIONS) });
    for (const [method, path] of [['GET', '/mcp-keys'], ['POST', '/mcp-keys'], ['DELETE', `/mcp-keys/${info.id}`]] as const) {
      expect((await call(method, path, key, input())).status, method).toBe(401);
      expect((await call(method, path, delegated, input())).status, method).toBe(403);
    }

    const tokenB = issuer.mintAppToken({ subject: B.subject });
    expect((await call('GET', '/mcp-keys', tokenB)).body).toEqual({ items: [] });
    expect((await call('DELETE', `/mcp-keys/${info.id}`, tokenB)).body).toEqual({ revoked: true });
    expect((await call('GET', '/mcp-keys', tokenA)).body).toEqual({ items: [info] });
    for (let i = 0; i < 2; i++) expect((await call('DELETE', `/mcp-keys/${info.id}`, tokenA)).body).toEqual({ revoked: true });
    expect((await call('GET', '/mcp-keys', tokenA)).body).toEqual({ items: [] });
    expect(lines.join('\n')).not.toMatch(/sparkmcp_|Laptop/);
  });

  it.each([
    ['a blank label', { label: '  ', scopes: ['read'] }, 'payload.label'],
    ['no scopes', { label: 'x', scopes: [] }, 'payload.scopes'],
    ['a scope without read', { label: 'x', scopes: ['plan'] }, 'payload.scopes'],
    ['an unknown scope', { label: 'x', scopes: ['read', 'admin'] }, 'payload.scopes[1]'],
    ['too long a life', { label: 'x', scopes: ['read'], days: 367 }, 'payload.days'],
    ['someone else', { label: 'x', scopes: ['read'], subject: B.subject }, 'payload.subject'],
  ])('refuse %s', async (_, payload, path) => {
    const router = createRouter({
      routes,
      authenticate: issuer.authenticator(),
      table: createMemoryTable(),
      logger: createLogger(() => {}),
      isAllowedOrigin: () => false,
    });
    const response = await router({
      rawPath: '/mcp-keys',
      headers: { authorization: `Bearer ${issuer.mintAppToken({ subject: A.subject })}` },
      requestContext: { requestId: 'r', http: { method: 'POST' } },
      body: JSON.stringify(op(0, payload)),
    } as unknown as APIGatewayProxyEventV2);
    expect(response.statusCode).toBe(422);
    expect(JSON.parse(response.body!)).toMatchObject({ error: { issues: [{ path }] } });
  });
});
