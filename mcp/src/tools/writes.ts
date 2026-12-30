import { PERMISSIONS, ProfileInputSchema, publishPhase, rescheduleWorkout, updateProfile, updateWorkouts } from '@spark/api';
import { IdSchema, MutationEnvelopeSchema, PhaseDraftSchema, RescheduleWorkoutSchema, UpdateWorkoutsSchema } from '@spark/domain';
import { z } from 'zod';
import { describeWorkout } from './reads';
import { argumentPaths, defineTool, issueLines, lines, plural, WRITE, type Tool } from './tool';

const permission = PERMISSIONS.plan;
const envelope = {
  expectedRevision: MutationEnvelopeSchema.shape.expectedRevision.describe(
    'The revision you last read, or 0 to create. A stale one is refused and nothing is written',
  ),
  operationId: IdSchema.describe('A new unique ID for each intended change. Repeat it only to retry the identical request, which returns the first result'),
};
const phaseId = IdSchema.describe('From get_coaching_brief');
const PROTOCOL = 'Only with the athlete’s agreement.';

export const writeTools: readonly Tool[] = [
  defineTool({
    name: 'publish_phase',
    title: 'Publish a phase',
    description: `Creates a phase or replaces its upcoming days with your draft. Preview with evaluate_workout first. Started days, past days and the athlete’s own moves, skips and swaps are kept and reported as warnings. An upcoming day missing from the draft is removed. Issue paths are relative to \`phase\`. ${PROTOCOL}`,
    permission,
    annotations: WRITE,
    // The service checks the draft, so that its issues equal those of a preview.
    schema: z.object({ phase: z.unknown(), ...envelope }),
    advertised: z.object({ phase: PhaseDraftSchema.describe('The whole phase, without revision or updatedAt'), ...envelope }),
    async run({ phase, ...mutation }, { store, service }) {
      const result = await publishPhase(store, { ...mutation, payload: phase }, service);
      const { added, updated, removed, preserved } = result.summary;
      return {
        data: result,
        text: lines(
          `Published ${result.phaseId} at revision ${result.revision}: ${added.length} added, ${updated.length} updated, ${removed.length} removed, ${preserved.length} protected.`,
          issueLines(result.issues),
        ),
      };
    },
  }),

  defineTool({
    name: 'update_workouts',
    title: 'Update upcoming workouts',
    description: `Replaces the prescription of named upcoming days and leaves the rest of the phase alone. Started and past days are refused. Send each workout in full. Give a one-day variation its own workout ID, because one ID has one meaning on all upcoming days. ${PROTOCOL}`,
    permission,
    annotations: WRITE,
    schema: z.object({
      phaseId,
      changes: UpdateWorkoutsSchema.shape.payload.shape.changes.describe('One entry per day, by its ID in the phase schedule'),
      ...envelope,
    }),
    async run({ phaseId, changes, ...mutation }, { store, service }) {
      const result = await updateWorkouts(store, phaseId, { ...mutation, payload: { changes } }, service);
      const issues = argumentPaths(result.issues);
      return {
        data: { ...result, issues },
        text: lines(`Updated ${plural(result.occurrenceIds.length, 'day')} of ${phaseId}, now at revision ${result.revision}.`, issueLines(issues)),
      };
    },
  }),

  defineTool({
    name: 'reschedule_workout',
    title: 'Reschedule one workout',
    description: `Moves one workout to another date from today on, and restores it if it was skipped. Other days keep their dates. Started and finished workouts are refused. ${PROTOCOL}`,
    permission,
    annotations: WRITE,
    schema: z.object({
      phaseId,
      occurrenceId: IdSchema.describe('The day ID from the phase schedule'),
      ...RescheduleWorkoutSchema.shape.payload.shape,
      ...envelope,
    }),
    async run({ phaseId, occurrenceId, toDate, reason, ...mutation }, { store, service }) {
      const payload = { toDate, ...(reason !== undefined && { reason }) };
      const result = await rescheduleWorkout(store, { phaseId, occurrenceId }, { ...mutation, payload }, service);
      const issues = argumentPaths(result.issues);
      return { data: { ...result, issues }, text: lines(describeWorkout(result.workout), issueLines(issues)) };
    },
  }),

  defineTool({
    name: 'update_profile',
    title: 'Update the profile',
    description: `REPLACES the athlete’s whole profile: any field you can see and leave out is erased. Read get_athlete_context, change what is needed in its \`profile\`, remove \`revision\` and \`updatedAt\`, then send all of it with that revision as expectedRevision. Fields listed there as withheld are kept as they are, and sending them needs the sensitive permission. Record what the athlete told you, never an inference. ${PROTOCOL}`,
    permission,
    annotations: WRITE,
    schema: z.object({ profile: ProfileInputSchema, ...envelope }),
    async run({ profile, ...mutation }, { store, service, sensitive }) {
      const result = await updateProfile(store, { ...mutation, payload: profile }, service.now, { sensitive });
      return { data: { profile: result }, text: `The profile is now at revision ${result.revision}.` };
    },
  }),
];
