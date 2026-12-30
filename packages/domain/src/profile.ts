import { z } from 'zod';
import { WeightUnitSchema } from './load';
import { InstantSchema, RevisionSchema, SchemaVersionSchema, TimeZoneSchema } from './primitives';

/**
 * What a session needs to know about the athlete. Carries no athlete ID: identity comes only from
 * verified credentials. Issue #14 extends this with equipment, increments, availability and measurements.
 */
export const AthleteProfileSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  revision: RevisionSchema,
  timeZone: TimeZoneSchema,
  preferredUnit: WeightUnitSchema,
  updatedAt: InstantSchema.optional(),
});
export type AthleteProfile = z.infer<typeof AthleteProfileSchema>;
