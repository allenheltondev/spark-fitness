import { z } from 'zod';
import { mutationSchema } from './execution';
import { customIssue, IdSchema, InstantSchema } from './primitives';

/** What a personal MCP key may do. Each name is one of the API's `spark/…` permissions. */
export const McpKeyScopeSchema = z.enum(['read', 'plan', 'sensitive']);
export type McpKeyScope = z.infer<typeof McpKeyScopeSchema>;

export const DEFAULT_MCP_KEY_DAYS = 90;
export const MAX_MCP_KEY_DAYS = 366;
/** Keys one athlete may hold at once. Expired ones do not count. */
export const MAX_LIVE_MCP_KEYS = 5;

/** Everything about a key except the key itself and its hash. */
export const McpKeySchema = z.strictObject({
  id: IdSchema,
  label: z.string().min(1).max(60),
  scopes: z.array(McpKeyScopeSchema),
  createdAt: InstantSchema,
  expiresAt: InstantSchema,
  /** Accurate to a few minutes. */
  lastUsedAt: InstantSchema.nullable(),
});
export type McpKey = z.infer<typeof McpKeySchema>;

export const McpKeyInputSchema = z.strictObject({
  label: z.string().trim().min(1).max(60).describe('Which assistant or device holds the key'),
  scopes: z
    .array(McpKeyScopeSchema)
    .refine((scopes) => new Set(scopes).size === scopes.length, customIssue('duplicate', 'A scope is listed twice', 'List each scope once'))
    .refine((scopes) => scopes.includes('read'), customIssue('read_required', 'Every key reads training', 'Include read')),
  days: z.int().min(1).max(MAX_MCP_KEY_DAYS).optional().describe(`Until it expires. ${DEFAULT_MCP_KEY_DAYS} if omitted`),
});
export type McpKeyInput = z.infer<typeof McpKeyInputSchema>;

export const CreateMcpKeySchema = mutationSchema(McpKeyInputSchema);
export type CreateMcpKey = z.infer<typeof CreateMcpKeySchema>;

/**
 * `key` is the only copy that will ever exist. It is null when an earlier attempt already created this
 * key: the secret went out with that answer and is not stored, so revoke this one and create another.
 */
export const CreatedMcpKeySchema = z.strictObject({ key: z.string().nullable(), info: McpKeySchema });
export type CreatedMcpKey = z.infer<typeof CreatedMcpKeySchema>;

export const McpKeyListSchema = z.strictObject({ items: z.array(McpKeySchema) });

export const isLiveMcpKey = ({ expiresAt }: Pick<McpKey, 'expiresAt'>, now: Date): boolean => Date.parse(expiresAt) > now.getTime();
