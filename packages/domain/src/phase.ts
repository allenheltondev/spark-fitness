import { z } from 'zod';
import { ExerciseIdSchema } from './exercise';
import { LoadSchema } from './load';
import {
  IdSchema,
  InstantSchema,
  LocalDateSchema,
  NameSchema,
  NoteSchema,
  RevisionSchema,
  SchemaVersionSchema,
} from './primitives';
import type { LocalDate } from './primitives';
import { addDays, daysBetween } from './time';
import { WorkoutSchema } from './workout';

export const EmphasisSchema = z.enum(['athletic', 'strength', 'hypertrophy', 'conditioning', 'deload']);
export type Emphasis = z.infer<typeof EmphasisSchema>;

export const PhaseWeekSchema = z.strictObject({
  week: z.int().min(1).max(52),
  emphasis: EmphasisSchema,
  notes: NoteSchema.optional(),
});
export type PhaseWeek = z.infer<typeof PhaseWeekSchema>;

/** One planned training day. `date` is the original plan and never changes; moves are exceptions. */
export const OccurrenceSchema = z.strictObject({ id: IdSchema, workoutId: IdSchema, date: LocalDateSchema });
export type Occurrence = z.infer<typeof OccurrenceSchema>;

/** Who asked for a change. Republishing keeps the athlete's changes and replaces the coach's. */
export const ActorSchema = z.enum(['athlete', 'coach']);
export type Actor = z.infer<typeof ActorSchema>;

const exceptionBase = {
  occurrenceId: IdSchema,
  by: ActorSchema.optional().describe('Set by the server from verified credentials'),
  reason: NoteSchema.optional(),
  recordedAt: InstantSchema.optional(),
};
/**
 * At most one move and one skip per occurrence, and one substitution per movement. The prescribed
 * workout keeps its original movement; `applySubstitutions` gives the version to perform.
 */
export const ScheduleExceptionSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...exceptionBase, type: z.literal('moved'), toDate: LocalDateSchema }),
  z.strictObject({ ...exceptionBase, type: z.literal('skipped') }),
  z.strictObject({
    ...exceptionBase,
    type: z.literal('substituted'),
    movementId: IdSchema,
    from: ExerciseIdSchema.describe('The prescribed exercise'),
    to: ExerciseIdSchema,
    load: LoadSchema.optional().describe('For every set. Omit when the athlete picks the load'),
  }),
]);
export type ScheduleException = z.infer<typeof ScheduleExceptionSchema>;
export type Substitution = Extract<ScheduleException, { type: 'substituted' }>;

export const BenchmarkSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  exercise: ExerciseIdSchema,
  date: LocalDateSchema,
  /** The prescribed set that measures it, when there is one. */
  target: z.strictObject({ workoutId: IdSchema, targetId: IdSchema }).optional(),
});
export type Benchmark = z.infer<typeof BenchmarkSchema>;

/** Phase content as a coach proposes it, before the server assigns a revision. */
export const PhaseDraftSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  id: IdSchema,
  name: NameSchema,
  startDate: LocalDateSchema,
  durationWeeks: z.int().min(1).max(52),
  weeks: z.array(PhaseWeekSchema).min(1).max(52).describe('One entry per week, in order from week 1'),
  workouts: z.array(WorkoutSchema).min(1).max(200),
  schedule: z.array(OccurrenceSchema).min(1).max(400),
  exceptions: z.array(ScheduleExceptionSchema).max(800),
  recoveryDays: z.array(LocalDateSchema).max(366),
  benchmarks: z.array(BenchmarkSchema).max(50),
});
export type PhaseDraft = z.infer<typeof PhaseDraftSchema>;

/** Shape only. Use `validatePhase` to also check references, dates and units. */
export const PhaseSchema = PhaseDraftSchema.extend({
  revision: RevisionSchema,
  updatedAt: InstantSchema.optional(),
});
export type Phase = z.infer<typeof PhaseSchema>;

type PhaseSpan = Pick<PhaseDraft, 'startDate' | 'durationWeeks'>;

/** Last calendar day of the phase, inclusive. */
export function phaseEndDate(phase: PhaseSpan): LocalDate {
  return addDays(phase.startDate, phase.durationWeeks * 7 - 1);
}

/** 1-based week containing `date`, or undefined outside the phase. */
export function phaseWeekNumber(phase: PhaseSpan, date: LocalDate): number | undefined {
  const day = daysBetween(phase.startDate, date);
  return day < 0 || day >= phase.durationWeeks * 7 ? undefined : Math.floor(day / 7) + 1;
}

export interface ResolvedOccurrence {
  occurrenceId: string;
  workoutId: string;
  /** Date in the original plan. */
  originalDate: LocalDate;
  /** Date after any move. */
  date: LocalDate;
  moved: boolean;
  skipped: boolean;
  exceptions: ScheduleException[];
}

/** Apply exceptions to the schedule, ordered by effective date. Each exception touches one occurrence only. */
export function resolveSchedule(phase: Pick<PhaseDraft, 'schedule' | 'exceptions'>): ResolvedOccurrence[] {
  return phase.schedule
    .map((occurrence) => {
      const exceptions = phase.exceptions.filter((e) => e.occurrenceId === occurrence.id);
      const move = exceptions.find((e) => e.type === 'moved');
      return {
        occurrenceId: occurrence.id,
        workoutId: occurrence.workoutId,
        originalDate: occurrence.date,
        date: move?.toDate ?? occurrence.date,
        moved: move !== undefined,
        skipped: exceptions.some((e) => e.type === 'skipped'),
        exceptions,
      };
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
