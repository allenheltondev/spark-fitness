import { AthleteProfileSchema, localDateInZone, mutationSchema, SENSITIVE_PROFILE_FIELDS } from '@spark/domain';
import type { AthleteProfile, MutationEnvelope } from '@spark/domain';
import type { z } from 'zod';
import { ForbiddenError, invalid } from '../errors';
import { keys } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';
import type { ReadOptions } from './sessionReads';

/** What a client submits. The server assigns the revision and timestamp. */
export const ProfileInputSchema = AthleteProfileSchema.omit({ revision: true, updatedAt: true });
export type ProfileInput = z.infer<typeof ProfileInputSchema>;

export const UpdateProfileSchema = mutationSchema(ProfileInputSchema);
export type UpdateProfile = MutationEnvelope & { payload: ProfileInput };

/** The one filter between a stored profile and a caller. Every transport reads through it. */
export function visibleProfile(profile: AthleteProfile, { sensitive }: ReadOptions = {}): AthleteProfile {
  if (sensitive) return profile;
  const visible = { ...profile };
  for (const field of SENSITIVE_PROFILE_FIELDS) delete visible[field];
  return visible;
}

/** Without `sensitive: true`, which needs `spark/sensitive`, private fields are left out. */
export async function getProfile(store: TenantStore, options: ReadOptions = {}): Promise<AthleteProfile | undefined> {
  const stored = await store.getItem(keys.profile(), AthleteProfileSchema);
  return stored && visibleProfile(stored.data, options);
}

/**
 * Replaces the profile. A caller without `sensitive` cannot send private fields, and what is
 * stored of them is kept, so that editing what they can see never erases what they cannot.
 */
export function updateProfile(
  store: TenantStore,
  { operationId, expectedRevision, payload }: UpdateProfile,
  now: Date,
  options: ReadOptions = {},
): Promise<AthleteProfile> {
  if (!options.sensitive && SENSITIVE_PROFILE_FIELDS.some((field) => payload[field] !== undefined)) {
    return Promise.reject(new ForbiddenError('spark/sensitive'));
  }
  if (payload.birthYear !== undefined && payload.birthYear > Number(localDateInZone(now, payload.timeZone).slice(0, 4))) {
    return Promise.reject(invalid('payload.birthYear', 'future_time', 'This year has not happened yet', 'Enter the year of birth'));
  }
  return store.withIdempotency(operationId, { action: 'profile.update', expectedRevision, payload }, async (tx) => {
    const current = options.sensitive ? undefined : await getProfile(store, { sensitive: true });
    const kept = Object.fromEntries(
      SENSITIVE_PROFILE_FIELDS.flatMap((field) => (current?.[field] === undefined ? [] : [[field, current[field]]])),
    );
    const profile: AthleteProfile = { ...payload, ...kept, revision: expectedRevision + 1, updatedAt: now.toISOString() };
    tx.put({ key: keys.profile(), type: 'profile', data: profile }, expectedRevision);
    return visibleProfile(profile, options);
  });
}
