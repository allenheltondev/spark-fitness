import { z } from 'zod';
import { EquipmentSchema, ExerciseIdSchema } from './exercise';
import { LoadSchema } from './load';
import { BoxHeightSchema, DistanceSchema } from './measure';
import type { Distance } from './measure';
import { IdSchema, NameSchema, NoteSchema, RestSecondsSchema, SchemaVersionSchema, customIssue } from './primitives';

/** Spark's five intensities, mildest first. Programmed per set; independent of mood. */
export const EnergySchema = z.enum(['chill', 'excited', 'determined', 'ember', 'ignition']);
export type Energy = z.infer<typeof EnergySchema>;

export const SetRoleSchema = z.enum(['warmup', 'work']);
export type SetRole = z.infer<typeof SetRoleSchema>;

export const SetTargetSchema = z
  .strictObject({
    /** Optional because the enclosing workout already carries the version. */
    schemaVersion: SchemaVersionSchema.optional(),
    id: IdSchema.describe('Unique within the workout. Results link to it.'),
    exercise: ExerciseIdSchema,
    load: LoadSchema.optional().describe('Omit for unloaded work or when the athlete picks the load'),
    reps: z.int().min(1).max(1000).optional(),
    durationSeconds: z.int().min(1).max(86_400).optional(),
    distance: DistanceSchema.optional(),
    boxHeight: BoxHeightSchema.optional().describe('For movements that use a box'),
    restSeconds: RestSecondsSchema.describe('Rest after this set'),
    targetRpe: z.number().min(1).max(10).multipleOf(0.5).optional(),
    energy: EnergySchema,
    role: SetRoleSchema.optional().describe('Defaults to work'),
    cues: z.array(z.string().min(1).max(200)).max(5).optional(),
  })
  .superRefine((target, ctx) => {
    const measures = [target.reps, target.durationSeconds, target.distance].filter((m) => m !== undefined);
    if (measures.length !== 1) {
      ctx.addIssue(
        customIssue(
          'target_measure',
          `A set target needs exactly one of reps, durationSeconds or distance; found ${measures.length}`,
          'Keep the one measure that defines completion',
        ),
      );
    }
    if (target.distance?.value === 0) {
      ctx.addIssue(
        customIssue('target_measure', 'A target distance must be positive', 'Use a distance above zero', [
          'distance',
          'value',
        ]),
      );
    }
  });
export type SetTarget = z.infer<typeof SetTargetSchema>;

export type TargetMeasure =
  | { kind: 'reps'; reps: number }
  | { kind: 'duration'; durationSeconds: number }
  | { kind: 'distance'; distance: Distance };

export function targetMeasure(target: SetTarget): TargetMeasure {
  if (target.reps !== undefined) return { kind: 'reps', reps: target.reps };
  if (target.durationSeconds !== undefined) return { kind: 'duration', durationSeconds: target.durationSeconds };
  if (target.distance !== undefined) return { kind: 'distance', distance: target.distance };
  throw new Error(`Set target ${target.id} has no measure`);
}

export function setRole(target: SetTarget): SetRole {
  return target.role ?? 'work';
}

export const MovementSchema = z.strictObject({
  id: IdSchema,
  exercise: ExerciseIdSchema,
  sets: z.array(SetTargetSchema).min(1).max(50).describe('One target per round, in round order'),
  substitutions: z.array(ExerciseIdSchema).max(10).optional().describe('Exercises the athlete may swap in'),
});
export type Movement = z.infer<typeof MovementSchema>;

const blockBase = {
  id: IdSchema,
  name: NameSchema.optional(),
  rounds: z.int().min(1).max(50).describe('Each movement needs exactly this many sets'),
  notes: NoteSchema.optional(),
  intervalSeconds: z
    .int()
    .min(10)
    .max(3600)
    .optional()
    .describe(
      'Each round starts this long after the one before, as in an EMOM (60). Rest is whatever is left, so prescribe rest after a round only for the last one',
    ),
};
const groupedBlock = {
  ...blockBase,
  movements: z.array(MovementSchema).min(2).max(12).describe('In execution order'),
  transitionSeconds: RestSecondsSchema.describe('Between movements within a round'),
  roundRestSeconds: RestSecondsSchema.describe('After each round. With intervalSeconds, only after the last one'),
};

export const SoloBlockSchema = z.strictObject({
  ...blockBase,
  type: z.literal('solo'),
  movements: z.array(MovementSchema).length(1),
});
export const SupersetBlockSchema = z.strictObject({ ...groupedBlock, type: z.literal('superset') });
export const CircuitBlockSchema = z.strictObject({ ...groupedBlock, type: z.literal('circuit') });
export const BlockSchema = z.discriminatedUnion('type', [SoloBlockSchema, SupersetBlockSchema, CircuitBlockSchema]);
export type Block = z.infer<typeof BlockSchema>;
export type BlockType = Block['type'];

/** Shape only. Use `validateWorkout` to also check references, units and round counts. */
export const WorkoutSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  id: IdSchema,
  name: NameSchema,
  equipment: z.array(EquipmentSchema).describe('Everything the prescribed movements need'),
  estimatedMinutes: z.int().min(1).max(600).optional(),
  notes: NoteSchema.optional(),
  blocks: z.array(BlockSchema).min(1).max(20),
});
export type Workout = z.infer<typeof WorkoutSchema>;
