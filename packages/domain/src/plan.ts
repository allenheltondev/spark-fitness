import { z } from 'zod';
import { EXERCISES_BY_ID } from './catalog';
import { ExerciseIdSchema } from './exercise';
import type { ExerciseLookup } from './exercise';
import { mutationSchema } from './execution';
import { LoadSchema } from './load';
import { EmphasisSchema, OccurrenceSchema, PhaseSchema, ScheduleExceptionSchema } from './phase';
import type { ScheduleException } from './phase';
import { IdSchema, InstantSchema, LocalDateSchema, NameSchema, NoteSchema, RevisionSchema, SchemaVersionSchema, TimeZoneSchema } from './primitives';
import type { LocalDate } from './primitives';
import { SessionStatusSchema } from './session';
import type { SessionStatus } from './session';
import { SessionSummarySchema, SessionViewSchema } from './logging';
import { PlanDiagnosticSchema, ValidationIssueSchema } from './validation';
import { WorkoutSchema } from './workout';
import type { Movement, Workout } from './workout';

/**
 * The workout to perform. A swapped movement takes the substitution's load or none, because loads of
 * different movements are not interchangeable. The original stays listed as an allowed substitute.
 */
export function applySubstitutions(
  workout: Workout,
  exceptions: readonly ScheduleException[],
  exercises: ExerciseLookup = EXERCISES_BY_ID,
): Workout {
  const swaps = new Map(exceptions.flatMap((e) => (e.type === 'substituted' ? [[e.movementId, e] as const] : [])));
  if (swaps.size === 0) return workout;
  const equipment = new Set(workout.equipment);
  const swap = (movement: Movement): Movement => {
    const change = swaps.get(movement.id);
    if (!change || change.from !== movement.exercise) return movement;
    exercises.get(change.to)?.equipment.forEach((item) => equipment.add(item));
    return {
      ...movement,
      exercise: change.to,
      substitutions: [change.from, ...(movement.substitutions ?? []).filter((id) => id !== change.to)].slice(0, 10),
      sets: movement.sets.map(({ load: _, ...target }) => ({
        ...target,
        exercise: change.to,
        ...(change.load && { load: change.load }),
      })),
    };
  };
  const blocks = workout.blocks.map((block) => ({ ...block, movements: block.movements.map(swap) }));
  return { ...workout, blocks, equipment: [...equipment] };
}

/** missed: the date passed with no session and no skip. It is unknown what happened and never blocks today. */
export const OccurrenceStatusSchema = z.enum(['planned', 'in-progress', 'finished', 'abandoned', 'skipped', 'missed']);
export type OccurrenceStatus = z.infer<typeof OccurrenceStatusSchema>;

const STATUS_OF_SESSION = { active: 'in-progress', completed: 'finished', abandoned: 'abandoned' } as const;

/** `today` is the athlete's local date. What was trained outweighs what was planned. */
export function occurrenceStatus(
  day: { date: LocalDate; skipped: boolean; session?: SessionStatus | undefined },
  today: LocalDate,
): OccurrenceStatus {
  if (day.session) return STATUS_OF_SESSION[day.session];
  if (day.skipped) return 'skipped';
  return day.date < today ? 'missed' : 'planned';
}

/** The latest session started from an occurrence. */
export const OccurrenceSessionSchema = z.object({ id: IdSchema, status: SessionStatusSchema, localDate: LocalDateSchema });
export type OccurrenceSession = z.infer<typeof OccurrenceSessionSchema>;

/** One scheduled workout in full, with substitutions applied. */
export const PlannedWorkoutSchema = z.object({
  phaseId: IdSchema,
  phaseName: NameSchema,
  /** Send as `expectedRevision` to change this workout. */
  phaseRevision: RevisionSchema,
  occurrenceId: IdSchema,
  originalDate: LocalDateSchema,
  date: LocalDateSchema,
  week: z.int().nullable(),
  emphasis: EmphasisSchema.nullable(),
  status: OccurrenceStatusSchema,
  moved: z.boolean(),
  skipped: z.boolean(),
  exceptions: z.array(ScheduleExceptionSchema),
  session: OccurrenceSessionSchema.nullable(),
  workout: WorkoutSchema,
});
export type PlannedWorkout = z.infer<typeof PlannedWorkoutSchema>;

export const CalendarEntrySchema = PlannedWorkoutSchema.omit({ workout: true, exceptions: true }).extend({
  /** `moved` marks the original date of a workout that now sits on `date`. */
  status: z.enum([...OccurrenceStatusSchema.options, 'moved']),
  workoutId: IdSchema,
  workoutName: NameSchema,
  estimatedMinutes: z.int().nullable(),
});
export type CalendarEntry = z.infer<typeof CalendarEntrySchema>;

/** rest: inside a phase with nothing scheduled, or a recovery day. empty: outside every phase. */
export const CalendarDayStatusSchema = z.enum([
  'in-progress',
  'planned',
  'finished',
  'missed',
  'abandoned',
  'skipped',
  'moved',
  'rest',
  'empty',
]);
export type CalendarDayStatus = z.infer<typeof CalendarDayStatusSchema>;

export const CalendarDaySchema = z.object({
  date: LocalDateSchema,
  /** The first that applies, in the order of `CalendarDayStatusSchema`. */
  status: CalendarDayStatusSchema,
  recoveryDay: z.boolean(),
  entries: z.array(CalendarEntrySchema),
  /** Sessions started on this date, whatever date their workout was planned for. */
  sessions: z.array(SessionSummarySchema),
});
export type CalendarDay = z.infer<typeof CalendarDaySchema>;

export const CalendarSchema = z.object({
  timeZone: TimeZoneSchema,
  today: LocalDateSchema,
  days: z.array(CalendarDaySchema),
});
export type Calendar = z.infer<typeof CalendarSchema>;

export const SessionRecapSchema = z.object({
  session: SessionSummarySchema,
  performedSets: z.int(),
  skippedSets: z.int(),
  /** Unknown, not skipped. */
  unloggedSets: z.int(),
  exceptions: z.int(),
});
export type SessionRecap = z.infer<typeof SessionRecapSchema>;

const todayBase = {
  schemaVersion: SchemaVersionSchema,
  timeZone: TimeZoneSchema,
  date: LocalDateSchema,
  generatedAt: InstantSchema,
  recoveryDay: z.boolean(),
  /** Everything scheduled today. */
  entries: z.array(CalendarEntrySchema),
  /** The next planned workout after today. */
  next: CalendarEntrySchema.nullable(),
  /** From the last seven days. For information; never a reason to hold today back. */
  missed: z.array(CalendarEntrySchema),
};

/** What Today shows. The first kind that applies wins: resume, workout, recap, rest. */
export const TodayViewSchema = z.discriminatedUnion('kind', [
  z.object({
    ...todayBase,
    kind: z.literal('resume'),
    current: SessionViewSchema,
    /** Started on an earlier local date. The session keeps that date. */
    carriedOver: z.boolean(),
    options: z.array(z.enum(['finish', 'leave'])),
    otherUnfinished: z.array(SessionSummarySchema),
  }),
  z.object({ ...todayBase, kind: z.literal('workout'), workout: PlannedWorkoutSchema }),
  z.object({ ...todayBase, kind: z.literal('recap'), recaps: z.array(SessionRecapSchema).min(1) }),
  z.object({ ...todayBase, kind: z.literal('rest') }),
]);
export type TodayView = z.infer<typeof TodayViewSchema>;

export const PhaseSummarySchema = PhaseSchema.pick({
  id: true,
  revision: true,
  name: true,
  startDate: true,
  durationWeeks: true,
  updatedAt: true,
}).extend({ endDate: LocalDateSchema, workoutCount: z.int() });
export type PhaseSummary = z.infer<typeof PhaseSummarySchema>;

/** Why a republish left a day alone. */
export const PreservedReasonSchema = z.enum(['started', 'past', 'athlete-change']);
export const PlanChangeSummarySchema = z.object({
  added: z.array(OccurrenceSchema.pick({ id: true, date: true })),
  updated: z.array(z.object({ id: IdSchema, date: LocalDateSchema, changed: z.array(z.enum(['date', 'workout', 'exceptions'])) })),
  removed: z.array(OccurrenceSchema.pick({ id: true, date: true })),
  preserved: z.array(z.object({ id: IdSchema, date: LocalDateSchema, reason: PreservedReasonSchema })),
  unchanged: z.int(),
});
export type PlanChangeSummary = z.infer<typeof PlanChangeSummarySchema>;

/** A dry run. `valid` means that publishing this draft at `currentRevision` would succeed now. */
export const PhaseEvaluationSchema = z.object({
  valid: z.boolean(),
  currentRevision: z.int().min(0),
  issues: z.array(ValidationIssueSchema),
  /** Null when the draft is too broken to compare. */
  summary: PlanChangeSummarySchema.nullable(),
  /**
   * Loads, effort, rest and time checked against the athlete's equipment and history. Errors first, then
   * in plan order. They do not affect `valid`. Null when the draft is too broken to check.
   */
  diagnostics: z.array(PlanDiagnosticSchema).nullable(),
  /** Left out because there were too many, least severe first. */
  diagnosticsOmitted: z.int().min(0),
});
export type PhaseEvaluation = z.infer<typeof PhaseEvaluationSchema>;

export const PublishedPhaseSchema = z.object({
  phaseId: IdSchema,
  revision: RevisionSchema,
  summary: PlanChangeSummarySchema,
  /** Warnings only. */
  issues: z.array(ValidationIssueSchema),
});
export type PublishedPhase = z.infer<typeof PublishedPhaseSchema>;

export const UpdatedWorkoutsSchema = z.object({
  phaseId: IdSchema,
  revision: RevisionSchema,
  occurrenceIds: z.array(IdSchema),
  issues: z.array(ValidationIssueSchema),
});
export type UpdatedWorkouts = z.infer<typeof UpdatedWorkoutsSchema>;

/** `workout.phaseRevision` is the new phase revision. */
export const ChangedWorkoutSchema = z.object({ workout: PlannedWorkoutSchema, issues: z.array(ValidationIssueSchema) });
export type ChangedWorkout = z.infer<typeof ChangedWorkoutSchema>;

/** The draft is checked by `validatePhaseDraft`, whose paths are relative to the draft. */
export const PublishPhaseSchema = mutationSchema(z.unknown());
export type PublishPhase = z.infer<typeof PublishPhaseSchema>;
export const EvaluatePhaseSchema = z.strictObject({ expectedRevision: z.int().min(0).optional(), payload: z.unknown() });
export type EvaluatePhase = z.infer<typeof EvaluatePhaseSchema>;

export const UpdateWorkoutsSchema = mutationSchema(
  z.strictObject({
    changes: z.array(z.strictObject({ occurrenceId: IdSchema, workout: WorkoutSchema })).min(1).max(50),
  }),
);
export type UpdateWorkouts = z.infer<typeof UpdateWorkoutsSchema>;

export const RescheduleWorkoutSchema = mutationSchema(z.strictObject({ toDate: LocalDateSchema, reason: NoteSchema.optional() }));
export type RescheduleWorkout = z.infer<typeof RescheduleWorkoutSchema>;

export const SkipWorkoutSchema = mutationSchema(
  z.strictObject({ skipped: z.boolean().optional().describe('False restores a skipped workout'), reason: NoteSchema.optional() }),
);
export type SkipWorkout = z.infer<typeof SkipWorkoutSchema>;

export const SubstituteMovementSchema = mutationSchema(
  z.strictObject({
    movementId: IdSchema,
    to: ExerciseIdSchema.describe('The prescribed exercise restores the original'),
    load: LoadSchema.optional(),
    reason: NoteSchema.optional(),
  }),
);
export type SubstituteMovement = z.infer<typeof SubstituteMovementSchema>;
