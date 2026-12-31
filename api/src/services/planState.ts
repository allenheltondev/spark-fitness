import {
  applySubstitutions,
  LocalDateSchema,
  occurrenceStatus,
  OccurrenceSchema,
  OccurrenceSessionSchema,
  PhaseSchema,
  phaseWeekNumber,
  resolveSchedule,
  RevisionSchema,
  ScheduleExceptionSchema,
  SchemaVersionSchema,
  WorkoutSchema,
  IdSchema,
} from '@spark/domain';
import type { CalendarEntry, LocalDate, Phase, PlannedWorkout, ScheduleException, Workout } from '@spark/domain';
import { z } from 'zod';
import { NotFoundError } from '../errors';
import { keys, ranges } from '../store/keys';
import type { TenantStore, TenantTransaction } from '../store/tenantStore';
import { consistently, requireId } from './operations';

/**
 * `PHASE#`: everything but the workouts. Its revision guards every plan edit, and its schedule and
 * exceptions say which day record holds each occurrence.
 */
export const PhaseHeaderSchema = PhaseSchema.omit({ workouts: true });
export type PhaseHeader = z.infer<typeof PhaseHeaderSchema>;

/** `DAY#`: one occurrence with its own copy of the workout, so no record grows with the phase. */
export const DayRecordSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  revision: RevisionSchema,
  phaseId: IdSchema,
  occurrence: OccurrenceSchema,
  /** Effective date. */
  date: LocalDateSchema,
  exceptions: z.array(ScheduleExceptionSchema),
  /** As prescribed, before substitutions. */
  workout: WorkoutSchema,
  /** Phase revision that set `workout`. The highest is the current version of that workout ID. */
  workoutRevision: RevisionSchema,
  session: OccurrenceSessionSchema.optional(),
  /** What `session` trains, when it began offline from another version than this day now holds. */
  trained: WorkoutSchema.optional(),
});
export type DayRecord = z.infer<typeof DayRecordSchema>;
export type DayContent = Omit<DayRecord, 'revision'>;

export interface PhaseState {
  header: PhaseHeader;
  /** By occurrence ID. */
  days: Map<string, DayRecord>;
}

const dayKey = ({ date, phaseId, occurrence }: DayContent) => keys.day(date, phaseId, occurrence.id);

export function putHeader(tx: TenantTransaction, header: PhaseHeader): void {
  tx.put({ key: keys.phase(header.id), type: 'phase', data: header }, header.revision - 1);
}

/** Moving to another date replaces the record, because the date is in its key. */
export function putDay(tx: TenantTransaction, before: DayRecord | undefined, after: DayContent): void {
  const inPlace = before && dayKey(before) === dayKey(after);
  if (before && !inPlace) tx.delete(dayKey(before), before.revision);
  const expected = inPlace ? before.revision : 0;
  tx.put({ key: dayKey(after), type: 'day', data: { ...after, revision: expected + 1 } }, expected);
}

export const deleteDay = (tx: TenantTransaction, day: DayRecord) => tx.delete(dayKey(day), day.revision);

export async function getHeader(store: TenantStore, phaseId: string): Promise<PhaseHeader | undefined> {
  return (await store.getItem(keys.phase(requireId(phaseId, 'phase')), PhaseHeaderSchema))?.data;
}

export function loadPhase(store: TenantStore, phaseId: string): Promise<PhaseState | undefined> {
  return consistently(async () => {
    const header = await getHeader(store, phaseId);
    if (!header) return undefined;
    const dates = resolveSchedule(header).map(({ date }) => date);
    const records = await store.readAll(ranges.daysBetween(dates[0]!, dates.at(-1)!), DayRecordSchema);
    const days = new Map(
      records.flatMap(({ data }) => (data.phaseId === header.id ? [[data.occurrence.id, data] as const] : [])),
    );
    const after = await getHeader(store, phaseId);
    return after?.revision === header.revision && days.size === header.schedule.length ? { header, days } : 'changed';
  });
}

export async function requirePhase(store: TenantStore, phaseId: string): Promise<PhaseState> {
  const state = await loadPhase(store, phaseId);
  if (!state) throw new NotFoundError('Unknown phase');
  return state;
}

/** Undefined when the phase or occurrence does not exist. */
export function findDay(
  store: TenantStore,
  phaseId: string,
  occurrenceId: string,
): Promise<{ header: PhaseHeader; day: DayRecord } | undefined> {
  return consistently(async () => {
    const header = await getHeader(store, phaseId);
    const place = header && resolveSchedule(header).find((day) => day.occurrenceId === occurrenceId);
    if (!place) return undefined;
    const day = await store.getItem(keys.day(place.date, header.id, occurrenceId), DayRecordSchema);
    return day ? { header, day: day.data } : 'changed';
  });
}

export async function requireDay(store: TenantStore, phaseId: string, occurrenceId: string) {
  const found = await findDay(store, phaseId, occurrenceId);
  if (!found) throw new NotFoundError('Unknown workout');
  return found;
}

export function effectiveDate(original: LocalDate, exceptions: readonly ScheduleException[]): LocalDate {
  return exceptions.find((exception) => exception.type === 'moved')?.toDate ?? original;
}

/** The current version of each workout, in schedule order. Days already trained may hold an older one. */
export function currentWorkouts(days: Iterable<DayContent>): Map<string, Workout> {
  const latest = new Map<string, DayContent>();
  for (const day of days) {
    const known = latest.get(day.workout.id);
    if (!known || day.workoutRevision > known.workoutRevision) latest.set(day.workout.id, day);
  }
  return new Map([...latest].map(([id, { workout }]) => [id, workout]));
}

export function assemblePhase({ header, days }: PhaseState): Phase {
  const inOrder = header.schedule.map(({ id }) => days.get(id)!);
  return { ...header, workouts: [...currentWorkouts(inOrder).values()] };
}

/** Splits a phase into day records. */
export function toDays({ workouts, ...header }: Phase): DayContent[] {
  return header.schedule.map((occurrence) => {
    const exceptions = header.exceptions.filter(({ occurrenceId }) => occurrenceId === occurrence.id);
    const workout = workouts.find(({ id }) => id === occurrence.workoutId);
    if (!workout) throw new Error(`Unknown workout ${occurrence.workoutId}`);
    return {
      schemaVersion: header.schemaVersion,
      phaseId: header.id,
      occurrence,
      date: effectiveDate(occurrence.date, exceptions),
      exceptions,
      workout,
      workoutRevision: header.revision,
    };
  });
}

export function toPlannedWorkout(header: PhaseHeader, day: DayContent, today: LocalDate): PlannedWorkout {
  const skipped = day.exceptions.some(({ type }) => type === 'skipped');
  const week = phaseWeekNumber(header, day.date) ?? null;
  // A workout that was left can start again, and then follows the plan.
  const trained = day.session && day.session.status !== 'abandoned' ? day.trained : undefined;
  return {
    phaseId: header.id,
    phaseName: header.name,
    phaseRevision: header.revision,
    occurrenceId: day.occurrence.id,
    originalDate: day.occurrence.date,
    date: day.date,
    week,
    emphasis: header.weeks.find((entry) => entry.week === week)?.emphasis ?? null,
    status: occurrenceStatus({ date: day.date, skipped, session: day.session?.status }, today),
    moved: day.exceptions.some(({ type }) => type === 'moved'),
    skipped,
    exceptions: day.exceptions,
    session: day.session ?? null,
    workout: trained ?? applySubstitutions(day.workout, day.exceptions),
  };
}

export function toCalendarEntry(header: PhaseHeader, day: DayContent, today: LocalDate): CalendarEntry {
  const { workout, exceptions: _, ...rest } = toPlannedWorkout(header, day, today);
  return { ...rest, workoutId: workout.id, workoutName: workout.name, estimatedMinutes: workout.estimatedMinutes ?? null };
}
