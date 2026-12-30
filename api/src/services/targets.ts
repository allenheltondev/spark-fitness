import { prepare, targetCandidate } from '@spark/analytics';
import type { TargetCandidate } from '@spark/analytics';
import type { Instant, TargetCandidatesRequest } from '@spark/domain';
import type { TenantStore } from '../store/tenantStore';
import { requireProfile } from './operations';
import { explainPrivateTotals, loadAnalyticsInput, type ReadOptions } from './sessionReads';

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

export interface TargetCandidates {
  asOf: Instant;
  /** One per request, in the same order. */
  candidates: TargetCandidate[];
}

/** Loads to consider for each movement and set scheme. Already bounded and safe for the caller, so transports return it as is. */
export async function getTargetCandidates(
  store: TenantStore,
  { requests }: TargetCandidatesRequest,
  now: Date,
  options: ReadOptions = {},
): Promise<TargetCandidates> {
  const [{ equipment }, input] = await Promise.all([requireProfile(store), loadAnalyticsInput(store, now, options)]);
  const data = prepare(input);
  const candidates = requests.map((request) => targetCandidate(data, request, { equipment }));
  return { asOf: data.asOf, candidates: boundExclusions(explainPrivateTotals(candidates, options)) };
}
