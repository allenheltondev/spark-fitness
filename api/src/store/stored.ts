import type { z } from 'zod';

/**
 * Reads a stored record. A field this code does not know came from a newer release, so it is left out
 * and an older release can still read the record after a rollback. Everything else must be valid.
 * Requests never come through here: an unknown field in one is a mistake, and the sender is told.
 */
export function parseStored<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  const unknown = parsed.error.issues.flatMap((issue) => (issue.code === 'unrecognized_keys' ? [issue] : []));
  if (unknown.length === 0) throw parsed.error;
  const known = structuredClone(data);
  for (const { path, keys } of unknown) {
    const holder = path.reduce<unknown>((value, step) => (value as Record<PropertyKey, unknown>)[step], known);
    for (const key of keys) delete (holder as Record<string, unknown>)[key];
  }
  return schema.parse(known);
}
