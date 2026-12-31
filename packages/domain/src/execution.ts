import { z } from 'zod';
import { IdSchema, InstantSchema, RevisionSchema, SchemaVersionSchema } from './primitives';
import { BlockStartSchema } from './session';

/** Absolute deadline while running, remainder while paused. Clients recompute from these on resume. */
export const TimerSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('running'),
    kind: z.enum(['rest', 'interval']),
    durationSeconds: z.number().min(0),
    deadline: InstantSchema,
  }),
  z.strictObject({
    state: z.literal('paused'),
    kind: z.enum(['rest', 'interval']),
    durationSeconds: z.number().min(0),
    remainingMs: z.int().min(0),
  }),
]);
export type Timer = z.infer<typeof TimerSchema>;

/** Matches `StepPosition`; the set within a movement is the one named by `targetId`. */
export const StepPositionSchema = z.strictObject({
  blockId: IdSchema,
  round: z.int().min(1),
  movementId: IdSchema,
  targetId: IdSchema,
});

const executionBase = {
  schemaVersion: SchemaVersionSchema,
  sessionId: IdSchema,
  revision: RevisionSchema,
  updatedAt: InstantSchema,
  /** Kept by the server as the position first enters each block. */
  blockStarts: z.array(BlockStartSchema).max(20).optional(),
};
const inProgress = {
  /** For `resting`, the step that comes next. */
  position: StepPositionSchema,
  /** Set while the whole workout is explicitly paused. */
  pausedAt: InstantSchema.optional(),
  /** When the current round of an interval block began, pauses left out. */
  roundStartedAt: InstantSchema.optional(),
};
const working = { ...inProgress, stage: z.literal('working'), timer: TimerSchema.optional() };
const resting = { ...inProgress, stage: z.literal('resting'), timer: TimerSchema };
const finished = { stage: z.literal('finished') };

/** Resumable progress. Holds no results: work is credited only by an explicit SetResult. */
export const ExecutionStateSchema = z.discriminatedUnion('stage', [
  z.strictObject({ ...executionBase, ...working }),
  z.strictObject({ ...executionBase, ...resting }),
  z.strictObject({ ...executionBase, ...finished }),
]);
export type ExecutionState = z.infer<typeof ExecutionStateSchema>;

/** What a client saves. The server adds the session, revision and timestamps. */
export const ExecutionInputSchema = z.discriminatedUnion('stage', [
  z.strictObject(working),
  z.strictObject(resting),
  z.strictObject(finished),
]);
export type ExecutionInput = z.infer<typeof ExecutionInputSchema>;

/** Carried by every write. A retry with the same operationId returns the original outcome. */
export const MutationEnvelopeSchema = z.strictObject({
  operationId: IdSchema,
  expectedRevision: z.int().min(0).describe('Revision last read, or 0 to create'),
});
export type MutationEnvelope = z.infer<typeof MutationEnvelopeSchema>;

export function mutationSchema<T extends z.ZodType>(payload: T) {
  return MutationEnvelopeSchema.extend({ payload });
}
