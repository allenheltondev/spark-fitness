import { AthleteProfileSchema, IdSchema, issuesFromZodError, localDateInZone } from '@spark/domain';
import type { Actor, AthleteProfile, Id, Instant, LocalDate, MutationEnvelope, ValidationIssue } from '@spark/domain';
import type { z } from 'zod';
import { invalid, NotFoundError, RevisionConflictError, StaleRevisionError, StoreBusyError, ValidationFailedError } from '../errors';
import { keys } from '../store/keys';
import type { TenantStore, TenantTransaction } from '../store/tenantStore';

/** Never built from request content: `actor` follows from the verified client. */
export interface ServiceContext {
  now: Date;
  /** `athlete` for Spark's own client, `coach` for a delegated one. */
  actor: Actor;
}

export type Mutation<P> = MutationEnvelope & { payload: P };

const ATTEMPTS = 4;
/** Device clocks drift a little. Anything further ahead is a mistake. */
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Runs a mutation once per operation ID. When another write lands between this one's read and commit,
 * it runs again on fresh data, so a conflict reaches the caller only as a `StaleRevisionError` that
 * names the revision of the record they are editing.
 */
export function operate<T>(
  store: TenantStore,
  action: string,
  target: Readonly<Record<string, Id>>,
  { operationId, expectedRevision, payload }: Mutation<unknown>,
  run: (tx: TenantTransaction) => Promise<T>,
): Promise<T> {
  return untilSettled(() => store.withIdempotency(operationId, { action, target, expectedRevision, payload }, run));
}

/** Reruns a read and its commit when another write lands between them. */
export async function untilSettled<T>(attemptOnce: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      return await attemptOnce();
    } catch (error) {
      if (!(error instanceof RevisionConflictError) || error instanceof StaleRevisionError) throw error;
    }
  }
  throw new StoreBusyError();
}

/** Rereads until two related records agree. They differ only while a write lands between the reads. */
export async function consistently<T>(read: () => Promise<T | 'changed'>): Promise<T> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const result = await read();
    if (result !== 'changed') return result;
  }
  throw new StoreBusyError();
}

export function requireRevision(current: number, expected: number): void {
  if (current !== expected) throw new StaleRevisionError(current);
}

export async function requireProfile(store: TenantStore): Promise<AthleteProfile> {
  const profile = await store.getItem(keys.profile(), AthleteProfileSchema);
  if (!profile) throw new NotFoundError('No profile yet. The time zone in it decides which day it is');
  return profile.data;
}

export async function athleteToday(store: TenantStore, now: Date): Promise<LocalDate> {
  return localDateInZone(now, (await requireProfile(store)).timeZone);
}

/** The time the athlete acted. A slightly fast clock counts as now. */
export function occurredAt(at: Instant | undefined, now: Date): Instant {
  if (at === undefined) return now.toISOString();
  const ms = Date.parse(at);
  if (ms > now.getTime() + MAX_CLOCK_SKEW_MS) {
    throw invalid('payload.at', 'future_time', 'This time has not happened yet', 'Check the device clock');
  }
  return new Date(Math.min(ms, now.getTime())).toISOString();
}

/** For values assembled here from checked input that can still break a rule between fields. */
export function checked<T>(prefix: string, build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (!isZodError(error)) throw error;
    throw new ValidationFailedError(prefixed(prefix, issuesFromZodError(error)));
  }
}

const isZodError = (error: unknown): error is z.ZodError => error instanceof Error && 'issues' in error && error.name.includes('Zod');

export const prefixed = (prefix: string, issues: readonly ValidationIssue[]): ValidationIssue[] =>
  issues.map((issue) => ({ ...issue, path: issue.path ? `${prefix}.${issue.path}` : prefix }));

/** IDs arrive as path text. A bad one names no record. */
export function requireId(id: string, what: string): Id {
  if (!IdSchema.safeParse(id).success) throw new NotFoundError(`Unknown ${what}`);
  return id;
}
