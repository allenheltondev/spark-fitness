/** Ghost benchmarks. The math is `@spark/analytics`; this only picks the athlete's records. */
import { ghostBenchmarks, prepare } from '@spark/analytics';
import type { BlockGhost } from '@spark/analytics';
import type { Instant, Workout } from '@spark/domain';
import type { TenantStore } from '../store/tenantStore';
import { getWorkout, type OccurrenceRef } from './plan';
import { loadAnalyticsInput, requireSession } from './sessionReads';

export interface SessionGhosts {
  asOf: Instant;
  blocks: BlockGhost[];
}

async function ghosts(
  store: TenantStore,
  workout: Workout,
  now: Date,
  scope: { excludeSessionId?: string; before?: Instant },
): Promise<SessionGhosts> {
  const data = prepare(await loadAnalyticsInput(store, now));
  return { asOf: data.asOf, blocks: ghostBenchmarks(data, { workout, ...scope }) };
}

/** The ghost of each block of a session, from the sessions begun before it. */
export async function getSessionGhosts(store: TenantStore, sessionId: string, now: Date): Promise<SessionGhosts> {
  const session = await requireSession(store, sessionId);
  return ghosts(store, session.prescription, now, { excludeSessionId: session.id, before: session.startedAt });
}

/** The same before a workout starts, so that it can be kept for a start without a connection. */
export async function getWorkoutGhosts(store: TenantStore, ref: OccurrenceRef, now: Date): Promise<SessionGhosts> {
  return ghosts(store, (await getWorkout(store, ref, now)).workout, now, {});
}
