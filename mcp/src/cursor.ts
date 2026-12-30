import { createHash } from 'node:crypto';
import { invalid } from '@spark/api';
import { InstantSchema } from '@spark/domain';
import { z } from 'zod';

const CursorSchema = z.strictObject({ v: z.literal(1), s: z.string(), at: InstantSchema, k: z.string().min(1) });

export interface PagePosition {
  /** Fixed by the first page, so later pages see the same data. */
  asOf: string;
  after: string | undefined;
  next(key: string | null | undefined): string | null;
}

/**
 * A cursor holds a position, the first page's `asOf` and a digest of athlete, tool and arguments. The
 * partition always comes from the principal, so a forged cursor reaches nothing; the digest turns
 * another athlete's or another query's cursor into an error instead of a wrong page.
 */
export function openPage(scope: { subject: string; tool: string; query: unknown }, cursor: string | undefined, now: Date): PagePosition {
  const s = createHash('sha256').update(JSON.stringify([scope.subject, scope.tool, scope.query])).digest('base64url');
  const position = cursor === undefined ? undefined : read(cursor);
  if (cursor !== undefined && (position?.s !== s || position.at > now.toISOString())) {
    throw invalid('cursor', 'cursor', 'The cursor does not belong to this query', 'Start again without a cursor');
  }
  const asOf = position?.at ?? now.toISOString();
  return {
    asOf,
    after: position?.k,
    next: (key) => (key ? Buffer.from(JSON.stringify({ v: 1, s, at: asOf, k: key })).toString('base64url') : null),
  };
}

function read(cursor: string) {
  try {
    return CursorSchema.safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString())).data;
  } catch {
    return undefined;
  }
}
