import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isLiveMcpKey, McpKeySchema, type McpKey, type McpKeyScope } from '@spark/domain';
import { AuthUnavailableError, UnauthenticatedError } from '../errors';
import { KeyLookupSchema, keys, lookupKey, partitionOf } from '../store/keys';
import { parseStored } from '../store/stored';
import type { Table, TableItem } from '../store/table';
import type { Authenticate } from './authenticator';
import { PERMISSIONS, type Permission, type Principal, type PrincipalFields } from './principal';

/** Hex, then base64url of 32 random bytes. Nothing in it can be guessed, so a plain hash is enough. */
const KEY_SHAPE = /^sparkmcp_([0-9a-f]{16})\.([\w-]{43})$/;
/** How stale `lastUsedAt` may get before a request writes it again. */
export const LAST_USED_INTERVAL_MS = 5 * 60_000;

const PERMISSION_OF: Record<McpKeyScope, Permission> = {
  read: PERMISSIONS.read,
  plan: PERMISSIONS.plan,
  sensitive: PERMISSIONS.sensitive,
};

const hashOf = (secret: string) => createHash('sha256').update(secret).digest('hex');

export function generateMcpKey(): { id: string; key: string; secretHash: string } {
  const id = randomBytes(8).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  return { id, key: `sparkmcp_${id}.${secret}`, secretHash: hashOf(secret) };
}

/**
 * Turns a personal MCP key into its owner, on every request, with strongly consistent reads: a revoked
 * key stops working at once. It accepts nothing else. In particular Spark's own ID token is refused,
 * because it holds every permission and would act as the athlete.
 */
export function createMcpKeyAuthenticator({ table, now = () => new Date() }: { table: Table; now?: () => Date }): Authenticate {
  return async ({ headers }) => {
    const header = headers.authorization?.trim();
    if (!header) throw new UnauthenticatedError('missing');
    const [, id, secret] = KEY_SHAPE.exec(/^Bearer +(\S+)$/i.exec(header)?.[1] ?? '') ?? [];
    if (!id || !secret) throw new UnauthenticatedError('malformed');

    let item: TableItem | undefined;
    let subject: string;
    try {
      const lookup = await table.get(lookupKey(id));
      if (!lookup) throw new UnauthenticatedError('unknown_key');
      const stored = parseStored(KeyLookupSchema, lookup.data);
      if (!timingSafeEqual(Buffer.from(stored.secretHash, 'hex'), Buffer.from(hashOf(secret), 'hex'))) {
        throw new UnauthenticatedError('wrong_secret');
      }
      subject = stored.subject;
      item = await table.get({ pk: partitionOf(subject), sk: keys.mcpKey(id) });
    } catch (error) {
      // Neither accepted nor rejected.
      throw error instanceof UnauthenticatedError ? error : new AuthUnavailableError({ cause: error });
    }
    if (!item) throw new UnauthenticatedError('unknown_key');
    const record = parseStored(McpKeySchema, item.data);
    if (!isLiveMcpKey(record, now())) throw new UnauthenticatedError('expired');
    await recordUse(table, item, record, now());

    const fields: PrincipalFields = {
      subject,
      permissions: new Set(record.scopes.map((scope) => PERMISSION_OF[scope])),
      tokenUse: 'key',
      clientId: id,
    };
    return fields as Principal;
  };
}

/** Keeps the revision, because a use is not an edit. The condition stops it from bringing back a revoked key. */
async function recordUse(table: Table, item: TableItem, record: McpKey, now: Date): Promise<void> {
  if (record.lastUsedAt && now.getTime() - Date.parse(record.lastUsedAt) < LAST_USED_INTERVAL_MS) return;
  const data: McpKey = { ...record, lastUsedAt: now.toISOString() };
  try {
    await table.write([{ type: 'put', item: { ...item, data }, condition: { state: 'revision', revision: item.revision } }]);
  } catch {
    // Only the "last used" date is lost.
  }
}
