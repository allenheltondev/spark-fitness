import { z } from 'zod';
import { ranges } from '../store/keys';
import type { Page, PageOptions, TenantStore } from '../store/tenantStore';

const RANGES = {
  profile: ranges.profile,
  phase: ranges.phases,
  day: ranges.days,
  session: ranges.sessions,
  set: ranges.sets,
  metric: ranges.metrics,
};
export const RecordTypeSchema = z.enum(['profile', 'phase', 'day', 'session', 'set', 'metric']);
export type RecordType = z.infer<typeof RecordTypeSchema>;

/** Raw stored records of one type, in key order. The paged alternative to a full export. */
export function listRecords(store: TenantStore, type: RecordType, page?: PageOptions): Promise<Page<unknown>> {
  return store.queryByPrefix(RANGES[type](), z.unknown(), page);
}
