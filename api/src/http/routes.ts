import { SCHEMA_VERSION, validateSchema } from '@spark/domain';
import { PERMISSIONS } from '../auth/principal';
import { NotFoundError, ValidationFailedError } from '../errors';
import { getProfile, updateProfile, UpdateProfileSchema } from '../services/profile';
import { listRecords, RecordTypeSchema } from '../services/records';
import type { Route } from './router';

const { read, plan, sensitive } = PERMISSIONS;

export const routes: readonly Route[] = [
  {
    method: 'GET',
    path: '/health',
    public: true,
    handle: () => Promise.resolve({ body: { status: 'ok', schemaVersion: SCHEMA_VERSION } }),
  },
  {
    method: 'GET',
    path: '/me',
    permissions: [read],
    handle: async ({ principal, store }) => ({
      body: {
        subject: principal.subject,
        permissions: [...principal.permissions],
        profile: (await getProfile(store)) ?? null,
      },
    }),
  },
  {
    method: 'GET',
    path: '/profile',
    permissions: [read],
    handle: async ({ store }) => {
      const profile = await getProfile(store);
      if (!profile) throw new NotFoundError('No profile yet. Create one with expectedRevision 0');
      return { body: profile };
    },
  },
  {
    method: 'PUT',
    path: '/profile',
    permissions: [plan],
    handle: async ({ store, body, now }) => ({ body: await updateProfile(store, body(UpdateProfileSchema), now) }),
  },
  {
    method: 'GET',
    path: '/records/{type}',
    permissions: [read, sensitive],
    handle: async ({ store, params, page }) => {
      const type = validateSchema(RecordTypeSchema, params.type);
      if (!type.ok) throw new ValidationFailedError(type.issues.map((issue) => ({ ...issue, path: 'type' })));
      return { body: await listRecords(store, type.value, page()) };
    },
  },
  {
    method: 'GET',
    path: '/export',
    permissions: [read, sensitive],
    handle: async ({ store }) => ({ body: await store.exportAll() }),
  },
];
