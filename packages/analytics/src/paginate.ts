import { AnalyticsQueryError } from './envelope';

export interface PageQuery {
  /** 1 to 200. Defaults to 50. */
  limit?: number | undefined;
  /** `nextCursor` of the previous page. Keep `asOf` and the other arguments the same between pages. */
  cursor?: string | undefined;
}

export interface Page<T> {
  items: T[];
  /** Null on the last page. */
  nextCursor: string | null;
}

/**
 * Keyset pagination over items already sorted by `keyOf`. The cursor is the last key served, so new
 * or removed items never repeat or skip others. It holds no secrets; the API must scope it to the principal.
 */
export function paginate<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  { limit = 50, cursor }: PageQuery = {},
  order: 'asc' | 'desc' = 'asc',
): Page<T> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new AnalyticsQueryError('limit', 'limit must be a whole number from 1 to 200');
  }
  if (cursor === '') throw new AnalyticsQueryError('cursor', 'cursor is empty; omit it for the first page');
  const rest =
    cursor === undefined ? items : items.filter((item) => (order === 'asc' ? keyOf(item) > cursor : keyOf(item) < cursor));
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  return { items: page, nextCursor: last !== undefined && rest.length > page.length ? keyOf(last) : null };
}
