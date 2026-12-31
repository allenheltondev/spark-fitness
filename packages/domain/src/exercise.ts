import { z } from 'zod';
import { LoadBasisSchema } from './load';
import { MeasureKindSchema } from './measure';
import { NameSchema, customIssue } from './primitives';

/** Variant identity such as `bench.flat.barbell`. The first segment is the movement family. */
export const ExerciseIdSchema = z
  .string()
  .max(100)
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'Expected a dotted variant ID such as bench.flat.barbell');
export type ExerciseId = z.infer<typeof ExerciseIdSchema>;

export const EquipmentSchema = z.enum([
  'barbell',
  'rack',
  'bench',
  'dumbbells',
  'kettlebell',
  'medicine-ball',
  'battle-ropes',
  'pull-up-bar',
  'dip-bars',
  'cable-machine',
  'resistance-band',
  'rower',
  'treadmill',
  'bike',
  'sled',
  'jump-rope',
  'box',
  'tire',
]);
export type Equipment = z.infer<typeof EquipmentSchema>;

export const StrengthLiftSchema = z.enum(['bench', 'squat', 'deadlift']);
export type StrengthLift = z.infer<typeof StrengthLiftSchema>;

export const ExerciseSchema = z
  .strictObject({
    id: ExerciseIdSchema,
    name: NameSchema,
    equipment: z.array(EquipmentSchema),
    rangeOfMotion: z.enum(['full', 'partial', 'deficit']),
    tempo: z.enum(['standard', 'paused', 'slow-eccentric']),
    /** `none` for movements with no meaningful load, such as battle ropes. */
    loadBasis: z.enum([...LoadBasisSchema.options, 'none']),
    /** Implements held at once. Required with a per-hand basis. */
    implementCount: z.int().min(1).max(2).optional(),
    measures: z.array(MeasureKindSchema).min(1),
    /** Present only on barbell variants supported for strength estimates and projected totals. */
    strengthLift: StrengthLiftSchema.optional(),
  })
  .superRefine((exercise, ctx) => {
    if ((exercise.loadBasis === 'per-hand') !== (exercise.implementCount !== undefined)) {
      ctx.addIssue(
        customIssue(
          'implement_count',
          'implementCount goes with a per-hand load basis, and only with it',
          'Set implementCount to 1 or 2 for per-hand movements and omit it otherwise',
          ['implementCount'],
        ),
      );
    }
  });
export type Exercise = z.infer<typeof ExerciseSchema>;

export type ExerciseLookup = ReadonlyMap<ExerciseId, Exercise>;

/** Movement family, for grouping only. Never compare performances by family. */
export function movementFamily(id: ExerciseId): string {
  return id.split('.')[0] ?? id;
}

/** Performances may be compared only when these keys match: variant, range, tempo, load basis and equipment. */
export function comparabilityKey(exercise: Exercise): string {
  const { id, rangeOfMotion, tempo, loadBasis, implementCount, equipment } = exercise;
  return [id, rangeOfMotion, tempo, loadBasis, implementCount ?? '-', [...equipment].sort().join('+')].join('|');
}
