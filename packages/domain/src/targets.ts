import { getExercise } from './catalog';
import { BoxHeightSchema } from './measure';
import { z } from 'zod';
import { ExerciseIdSchema } from './exercise';
import { customIssue, RestSecondsSchema } from './primitives';

/** Largest number of movements and schemes one request may ask about. */
export const MAX_TARGET_REQUESTS = 20;

/** Asks which load to consider for one movement and set scheme. */
export const TargetRequestSchema = z
  .strictObject({
    exercise: ExerciseIdSchema.describe('Exact variant ID, such as bench.flat.barbell'),
    sets: z.int().min(1).max(20).describe('Working sets at this load'),
    reps: z.int().min(1).max(100).describe('Reps in each set'),
    restSeconds: RestSecondsSchema.describe('Rest between these sets'),
    boxHeight: BoxHeightSchema.optional().describe('Send it for a movement that uses a box. Only work on that height counts as evidence'),
    targetRpe: z.number().min(1).max(10).multipleOf(0.5).optional().describe('Effort cap. Send this or repsInReserve'),
    repsInReserve: z.number().min(0).max(9).multipleOf(0.5).optional().describe('Reps left at the end of each set. Send this or targetRpe'),
  })
  .superRefine(({ exercise, boxHeight, targetRpe, repsInReserve }, ctx) => {
    if (boxHeight && getExercise(exercise)?.equipment.includes('box') === false) {
      ctx.addIssue(customIssue('unsupported_box_height', `${exercise} does not use a box`, 'Remove boxHeight', ['boxHeight']));
    }
    if ((targetRpe === undefined) !== (repsInReserve === undefined)) return;
    ctx.addIssue(
      customIssue('effort_cap', 'A target needs exactly one effort cap', 'Send targetRpe or repsInReserve, not both', ['targetRpe']),
    );
  });
export type TargetRequest = z.infer<typeof TargetRequestSchema>;

export const TargetCandidatesRequestSchema = z.strictObject({
  requests: z.array(TargetRequestSchema).min(1).max(MAX_TARGET_REQUESTS),
});
export type TargetCandidatesRequest = z.infer<typeof TargetCandidatesRequestSchema>;
