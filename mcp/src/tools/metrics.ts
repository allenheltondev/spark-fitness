/** Exclusions grow with the athlete's history. The newest ones explain a current figure. */
export const MAX_EXCLUSIONS = 20;

/**
 * Copies an analytics result unchanged, except that a longer list of exclusions keeps only its newest
 * entries and says how many were left out. Values and the rest of the provenance are never touched.
 */
export function boundExclusions<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item: unknown) => boundExclusions(item)) as T;
  if (typeof value !== 'object' || value === null) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'exclusions' && 'methodVersion' in value && Array.isArray(item) && item.length > MAX_EXCLUSIONS) {
      copy[key] = item.slice(-MAX_EXCLUSIONS);
      copy.exclusionsOmitted = item.length - MAX_EXCLUSIONS;
    } else {
      copy[key] = boundExclusions(item);
    }
  }
  return copy as T;
}
