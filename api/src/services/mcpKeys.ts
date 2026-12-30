import {
  DEFAULT_MCP_KEY_DAYS,
  isLiveMcpKey,
  MAX_LIVE_MCP_KEYS,
  McpKeySchema,
  McpKeyScopeSchema,
  type CreatedMcpKey,
  type CreateMcpKey,
  type Id,
  type McpKey,
} from '@spark/domain';
import { z } from 'zod';
import { generateMcpKey } from '../auth/mcpKeys';
import { invalid } from '../errors';
import { keys, ranges } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';
import { operate, requireRevision, type ServiceContext } from './operations';

const DAY_MS = 86_400_000;
const epochSeconds = (instant: string) => Math.ceil(Date.parse(instant) / 1000);

/** Newest first. Expired keys stay in the list until DynamoDB removes them. */
export async function listMcpKeys(store: TenantStore): Promise<McpKey[]> {
  const records = await store.readAll(ranges.mcpKeys(), McpKeySchema);
  return records.map(({ data }) => data).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/**
 * The secret leaves this function once. Neither it nor its hash goes into the operation record, so a
 * retry gets the key's details with `key: null`.
 */
export async function createMcpKey(store: TenantStore, input: CreateMcpKey, { now }: ServiceContext): Promise<CreatedMcpKey> {
  let minted: { id: string; key: string } | undefined;
  const info = await operate(store, 'mcpKey.create', {}, input, async (tx) => {
    requireRevision(0, input.expectedRevision);
    // Every mint rewrites this counter, so of two at once one starts over and counts the other's key.
    const guard = await store.getItem(keys.mcpKeyGuard(), z.unknown());
    const live = (await listMcpKeys(store)).filter((key) => isLiveMcpKey(key, now));
    if (live.length >= MAX_LIVE_MCP_KEYS) {
      throw invalid('payload', 'key_limit', `You already have ${MAX_LIVE_MCP_KEYS} keys, the most you can hold`, 'Revoke one you no longer use');
    }
    const { label, scopes, days = DEFAULT_MCP_KEY_DAYS } = input.payload;
    const { id, key, secretHash } = generateMcpKey();
    const record: McpKey = {
      id,
      label,
      scopes: McpKeyScopeSchema.options.filter((scope) => scopes.includes(scope)),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + days * DAY_MS).toISOString(),
      lastUsedAt: null,
    };
    const expiresAt = epochSeconds(record.expiresAt);
    tx.put({ key: keys.mcpKeyGuard(), type: 'mcp-key-guard', data: {} }, guard?.revision ?? 0);
    tx.append({ key: keys.mcpKey(id), type: 'mcp-key', data: record, expiresAt });
    tx.addKeyLookup(id, secretHash, expiresAt);
    minted = { id, key };
    return record;
  });
  // Another delivery of the same operation may have won with a key of its own.
  return { key: minted?.id === info.id ? minted.key : null, info };
}

/** Repeating it changes nothing. An unknown ID, or another athlete's key, looks like one already revoked. */
export async function revokeMcpKey(store: TenantStore, id: Id, { now }: ServiceContext): Promise<void> {
  const record = await store.getItem(keys.mcpKey(id), McpKeySchema);
  if (!record) return;
  // IDs never repeat, so one operation ID per key is enough and the caller needs none.
  await store.withIdempotency(`mcpKey.revoke.${id}`, { action: 'mcpKey.revoke', id }, (tx) => {
    tx.delete(keys.mcpKey(id), record.revision);
    // DynamoDB may have removed an expired key's lookup already.
    if (isLiveMcpKey(record.data, now)) tx.deleteKeyLookup(id);
    return null;
  });
}
