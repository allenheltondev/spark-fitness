import { AthleteProfileSchema, mutationSchema } from '@spark/domain';
import type { AthleteProfile, MutationEnvelope } from '@spark/domain';
import type { z } from 'zod';
import { keys } from '../store/keys';
import type { TenantStore } from '../store/tenantStore';

/** What a client submits. The server assigns the revision and timestamp. */
export const ProfileInputSchema = AthleteProfileSchema.omit({ revision: true, updatedAt: true });
export type ProfileInput = z.infer<typeof ProfileInputSchema>;

export const UpdateProfileSchema = mutationSchema(ProfileInputSchema);
export type UpdateProfile = MutationEnvelope & { payload: ProfileInput };

export async function getProfile(store: TenantStore): Promise<AthleteProfile | undefined> {
  return (await store.getItem(keys.profile(), AthleteProfileSchema))?.data;
}

export function updateProfile(
  store: TenantStore,
  { operationId, expectedRevision, payload }: UpdateProfile,
  now: Date,
): Promise<AthleteProfile> {
  return store.withIdempotency(operationId, { action: 'profile.update', expectedRevision, payload }, (tx) => {
    const profile: AthleteProfile = { ...payload, revision: expectedRevision + 1, updatedAt: now.toISOString() };
    tx.put({ key: keys.profile(), type: 'profile', data: profile }, expectedRevision);
    return profile;
  });
}
