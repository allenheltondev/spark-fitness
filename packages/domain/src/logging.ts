import { z } from 'zod';
import { ExerciseIdSchema } from './exercise';
import { ExecutionInputSchema, ExecutionStateSchema, mutationSchema } from './execution';
import { LoadSchema } from './load';
import { BoxHeightSchema, DistanceSchema } from './measure';
import type { ScheduleException } from './phase';
import { IdSchema, InstantSchema, LocalDateSchema, NameSchema, NoteSchema, RevisionSchema } from './primitives';
import type { Id, Instant } from './primitives';
import { correctResult, isPerformed, resultFromTarget } from './results';
import type { SessionException } from './results';
import {
  BlockStartSchema,
  EffortSchema,
  MoodSchema,
  ReadinessSchema,
  ResultFlagSchema,
  SessionSchema,
  SessionStatusSchema,
  SetResultSchema,
} from './session';
import type { Session, SetResult } from './session';
import { WorkoutSchema } from './workout';
import type { SetTarget } from './workout';

/** Leaves out notes, mood and readiness, so any reader may see it. */
export const SessionSummarySchema = z.object({
  id: IdSchema,
  revision: RevisionSchema,
  status: SessionStatusSchema,
  localDate: LocalDateSchema,
  startedAt: InstantSchema,
  endedAt: InstantSchema.nullable(),
  workoutName: NameSchema,
  source: SessionSchema.shape.source.unwrap().nullable(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export function summarizeSession(session: Session): SessionSummary {
  const { id, revision, status, localDate, startedAt } = session;
  return {
    id,
    revision,
    status,
    localDate,
    startedAt,
    endedAt: session.endedAt ?? null,
    workoutName: session.prescription.name,
    source: session.source ?? null,
  };
}

export const SessionViewSchema = z.object({
  session: SessionSchema,
  /** The one result that counts per set, in any order. Undone sets are absent. */
  results: z.array(SetResultSchema),
  /** Latest revision of every set ever logged, undone ones included. Zero for any other set. */
  setRevisions: z.record(IdSchema, RevisionSchema),
  execution: ExecutionStateSchema.nullable(),
  /** Every stored observation, on request. */
  revisions: z.array(SetResultSchema).optional(),
});
export type SessionView = z.infer<typeof SessionViewSchema>;

/** Planned versus actual for one session. */
export interface WorkoutExceptions {
  session: SessionSummary;
  /** Moves and substitutions made before the start. */
  planChanges: ScheduleException[];
  exceptions: SessionException[];
  /** Unknown, not skipped and not missed. */
  unloggedTargetIds: Id[];
}

/** When it happened on the athlete's device. Omit for the server's time. */
const at = InstantSchema.optional().describe('When it happened. Queue it with offline work');

export const StartSessionSchema = mutationSchema(
  z.strictObject({
    sessionId: IdSchema.describe('Chosen by the client, so that offline logs can refer to it'),
    phaseId: IdSchema,
    occurrenceId: IdSchema,
    at,
    readiness: ReadinessSchema.optional(),
    mood: MoodSchema.optional(),
    /** The prescription on screen when the session began offline. It wins over a plan edited since. */
    snapshot: z.strictObject({ phaseRevision: RevisionSchema, prescription: WorkoutSchema }).optional(),
  }),
);
export type StartSession = z.infer<typeof StartSessionSchema>;

/** `created` is false when the occurrence already had an unfinished session, which may have another ID. */
export const StartedSessionSchema = z.object({ session: SessionSchema, created: z.boolean() });
export type StartedSession = z.infer<typeof StartedSessionSchema>;

/** Differences from the starting values. Omit a field to keep it, or send null to clear it. */
export const ActualSetSchema = z.strictObject({
  status: z.enum(['completed', 'partial']).optional(),
  exercise: ExerciseIdSchema.optional(),
  load: LoadSchema.nullable().optional(),
  reps: z.int().min(0).max(1000).nullable().optional(),
  durationSeconds: z.number().min(0).max(86_400).nullable().optional(),
  distance: DistanceSchema.nullable().optional(),
  boxHeight: BoxHeightSchema.nullable().optional().describe('The box used, when not the one prescribed'),
  effort: EffortSchema.nullable().optional(),
  flags: z.array(ResultFlagSchema).max(3).nullable().optional(),
  feedback: NoteSchema.nullable().optional(),
});
export type ActualSet = z.infer<typeof ActualSetSchema>;

export const LogSetSchema = mutationSchema(
  z.strictObject({ actual: ActualSetSchema.optional().describe('Omit for "Nailed it"'), at }),
);
export type LogSet = z.infer<typeof LogSetSchema>;
export const CorrectSetSchema = mutationSchema(z.strictObject({ actual: ActualSetSchema }));
export type CorrectSet = z.infer<typeof CorrectSetSchema>;
export const SkipSetSchema = mutationSchema(z.strictObject({ reason: NoteSchema.optional() }));
export type SkipSet = z.infer<typeof SkipSetSchema>;
export const UndoSetSchema = mutationSchema(z.strictObject({}));
export type UndoSet = z.infer<typeof UndoSetSchema>;

/** Block starts the device recorded, so that one lost with a dropped cursor save still arrives. */
const blockStarts = z.array(BlockStartSchema).max(20).optional();

export const SaveExecutionSchema = mutationSchema(z.strictObject({ state: ExecutionInputSchema, at, blockStarts }));
export type SaveExecution = z.infer<typeof SaveExecutionSchema>;
export const PauseSessionSchema = mutationSchema(z.strictObject({ at }));
export type PauseSession = z.infer<typeof PauseSessionSchema>;
export const EndSessionSchema = mutationSchema(z.strictObject({ at, mood: MoodSchema.optional(), notes: NoteSchema.optional(), blockStarts }));
export type EndSession = z.infer<typeof EndSessionSchema>;
export const AnnotateSessionSchema = mutationSchema(
  z.strictObject({
    readiness: ReadinessSchema.nullable().optional(),
    mood: MoodSchema.nullable().optional(),
    notes: NoteSchema.nullable().optional(),
  }),
);
export type AnnotateSession = z.infer<typeof AnnotateSessionSchema>;

/**
 * The next revision of a set from what the athlete entered. Starts at `previous`, or at the target when
 * the set is unlogged, undone or skipped. Changing the exercise clears the load and the box unless they are given.
 */
export function applyActual(input: {
  target: SetTarget;
  sessionId: Id;
  previous?: SetResult | undefined;
  actual?: ActualSet | undefined;
  completedAt: Instant;
  recordedAt: Instant;
}): SetResult {
  const { target, sessionId, previous, actual = {}, completedAt, recordedAt } = input;
  const start =
    previous && isPerformed(previous)
      ? previous
      : { ...resultFromTarget(target, { sessionId, recordedAt: completedAt }), revision: previous?.revision ?? 0 };
  const changes = Object.fromEntries(
    Object.entries(actual).flatMap(([field, value]) => (value === undefined ? [] : [[field, value ?? undefined]])),
  );
  const substituted = actual.exercise !== undefined && actual.exercise !== start.exercise;
  return correctResult(start, { ...(substituted && { load: undefined, boxHeight: undefined }), ...changes }, recordedAt);
}
