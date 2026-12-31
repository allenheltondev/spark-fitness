import { z } from 'zod';
import { ExerciseIdSchema } from './exercise';
import { LoadSchema } from './load';
import { BoxHeightSchema, DistanceSchema } from './measure';
import { ScheduleExceptionSchema } from './phase';
import {
  IdSchema,
  InstantSchema,
  LocalDateSchema,
  NoteSchema,
  RevisionSchema,
  SchemaVersionSchema,
  TimeZoneSchema,
  customIssue,
} from './primitives';
import { WorkoutSchema } from './workout';

/** Optional and never defaulted: an absent rating is unknown, not maximal. */
export const EffortSchema = z.enum(['easy', 'solid', 'hard', 'maxed']);
export type Effort = z.infer<typeof EffortSchema>;

export const ResultFlagSchema = z.enum(['discomfort', 'assisted', 'form-breakdown']);
export type ResultFlag = z.infer<typeof ResultFlagSchema>;

/**
 * completed: the set was performed. Actual numbers may differ from the target; the difference is derived.
 * partial: the athlete marked the set as cut short. Its numbers are still real observations.
 * skipped: deliberately not performed. voided: an earlier log was undone, so the slot is unlogged again.
 */
export const ResultStatusSchema = z.enum(['completed', 'partial', 'skipped', 'voided']);
export type ResultStatus = z.infer<typeof ResultStatusSchema>;

/**
 * One immutable observation of one prescribed set. A correction is a new record with the same
 * `id` and the next `revision`; the earlier record is kept.
 */
export const SetResultSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: IdSchema.describe('Same across corrections. Use the target ID.'),
    revision: RevisionSchema,
    sessionId: IdSchema,
    targetId: IdSchema,
    exercise: ExerciseIdSchema.describe('What was actually performed, including substitutions'),
    status: ResultStatusSchema,
    load: LoadSchema.optional(),
    reps: z.int().min(0).max(1000).optional(),
    durationSeconds: z.number().min(0).max(86_400).optional(),
    distance: DistanceSchema.optional(),
    boxHeight: BoxHeightSchema.optional().describe('The box actually used. Absent is unknown when one was prescribed'),
    effort: EffortSchema.optional(),
    flags: z.array(ResultFlagSchema).max(3).optional(),
    feedback: NoteSchema.optional(),
    /** When the set ended. Corrections keep the original value. */
    completedAt: InstantSchema.optional(),
    /** When this revision was written. */
    recordedAt: InstantSchema,
  })
  .superRefine((result, ctx) => {
    const performed = result.status === 'completed' || result.status === 'partial';
    const measured = result.reps !== undefined || result.durationSeconds !== undefined || result.distance !== undefined;
    if (performed && !measured) {
      ctx.addIssue(
        customIssue(
          'result_measure',
          `A ${result.status} result needs reps, durationSeconds or distance`,
          'Record what was actually done, or use status "skipped"',
        ),
      );
    }
    if (!performed && (measured || result.load || result.boxHeight || result.effort)) {
      ctx.addIssue(
        customIssue(
          'result_measure',
          `A ${result.status} result cannot carry load, effort or measured work`,
          'Remove the measurements or change the status',
        ),
      );
    }
  });
export type SetResult = z.infer<typeof SetResultSchema>;

const RatingSchema = z.int().min(1).max(5);

export const ReadinessSchema = z.strictObject({
  level: RatingSchema.describe('1 = drained, 5 = fresh'),
  notes: NoteSchema.optional(),
});
export type Readiness = z.infer<typeof ReadinessSchema>;

export const MoodSchema = z.strictObject({
  before: RatingSchema.optional(),
  after: RatingSchema.optional(),
  change: z.enum(['worse', 'same', 'better']).optional(),
});
export type Mood = z.infer<typeof MoodSchema>;

/**
 * When the athlete first reached a block: the start of its timing. It ends at the `completedAt` of
 * its last performed set, which every result already carries, so corrections cannot leave it stale.
 * Sessions stored before block timing have none.
 */
export const BlockStartSchema = z.strictObject({ blockId: IdSchema, startedAt: InstantSchema });
export type BlockStart = z.infer<typeof BlockStartSchema>;

/** One start per block, the earliest known, in the order reached. Merging is safe to repeat. */
export function mergeBlockStarts(...lists: (readonly BlockStart[] | undefined)[]): BlockStart[] {
  const earliest = new Map<string, BlockStart>();
  for (const start of lists.flatMap((list) => list ?? [])) {
    const known = earliest.get(start.blockId);
    if (!known || Date.parse(start.startedAt) < Date.parse(known.startedAt)) earliest.set(start.blockId, start);
  }
  return [...earliest.values()].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

/** active: resumable, even across midnight. completed: finished. abandoned: left without finishing. */
export const SessionStatusSchema = z.enum(['active', 'completed', 'abandoned']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

/** Explicit pause. Open-ended while the athlete is still paused. */
export const PauseSchema = z.strictObject({ startedAt: InstantSchema, endedAt: InstantSchema.optional() });
export type Pause = z.infer<typeof PauseSchema>;

export const SessionSchema = z
  .strictObject({
    schemaVersion: SchemaVersionSchema,
    id: IdSchema,
    revision: RevisionSchema,
    /** Where the prescription came from. Absent for an unplanned session. */
    source: z.strictObject({ phaseId: IdSchema, phaseRevision: RevisionSchema, occurrenceId: IdSchema }).optional(),
    timeZone: TimeZoneSchema,
    /** The athlete's calendar date at start. Finishing after midnight does not change it. */
    localDate: LocalDateSchema,
    status: SessionStatusSchema,
    startedAt: InstantSchema,
    endedAt: InstantSchema.optional(),
    pauses: z.array(PauseSchema).max(500).optional(),
    /** Snapshot taken at start. Never edited, even when the phase changes. */
    prescription: WorkoutSchema,
    /** Moves and substitutions already in effect at start. `prescription` includes the substitutions. */
    planChanges: z.array(ScheduleExceptionSchema).max(300).optional(),
    /** From the execution state and the device that ends the session. Kept when the session ends. */
    blockStarts: z.array(BlockStartSchema).max(20).optional(),
    readiness: ReadinessSchema.optional(),
    mood: MoodSchema.optional(),
    notes: NoteSchema.optional(),
  })
  .superRefine((session, ctx) => {
    if ((session.status === 'active') === (session.endedAt !== undefined)) {
      ctx.addIssue(
        customIssue(
          'session_end',
          'endedAt is required once a session has ended and not allowed while it is active',
          'Set endedAt together with status "completed" or "abandoned"',
          ['endedAt'],
        ),
      );
    }
    if (session.endedAt !== undefined && session.endedAt < session.startedAt) {
      ctx.addIssue(
        customIssue('session_end', 'A session cannot end before it starts', 'Correct startedAt or endedAt', ['endedAt']),
      );
    }
    session.pauses?.forEach((pause, i) => {
      if (pause.endedAt !== undefined && pause.endedAt < pause.startedAt) {
        ctx.addIssue(
          customIssue('pause_end', 'A pause cannot end before it starts', 'Correct the pause times', [
            'pauses',
            i,
            'endedAt',
          ]),
        );
      }
    });
  });
export type Session = z.infer<typeof SessionSchema>;

/** A session with every stored result revision, in any order. */
export const SessionRecordSchema = z.strictObject({ session: SessionSchema, results: z.array(SetResultSchema) });
export type SessionRecord = z.infer<typeof SessionRecordSchema>;
