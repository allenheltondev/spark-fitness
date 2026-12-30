import { isDeepStrictEqual } from 'node:util';
import {
  addDays,
  hasErrors,
  IdSchema,
  localDateInZone,
  phaseEndDate,
  phaseWeekNumber,
  validatePhaseDraft,
  validateSubstitution,
} from '@spark/domain';
import type {
  Benchmark,
  ChangedWorkout,
  EvaluatePhase,
  LocalDate,
  Phase,
  PhaseDraft,
  PhaseEvaluation,
  PhaseSummary,
  PlannedWorkout,
  PublishedPhase,
  PublishPhase,
  RescheduleWorkout,
  ScheduleException,
  SkipWorkout,
  SubstituteMovement,
  Substitution,
  UpdatedWorkouts,
  UpdateWorkouts,
  ValidationIssue,
  Workout,
} from '@spark/domain';
import { invalid, ValidationFailedError } from '../errors';
import { ranges } from '../store/keys';
import type { PageOptions, TenantStore } from '../store/tenantStore';
import { athleteToday, operate, prefixed, requireId, requireProfile, requireRevision, type Mutation, type ServiceContext } from './operations';
import {
  assemblePhase,
  currentWorkouts,
  deleteDay,
  effectiveDate,
  getHeader,
  loadPhase,
  PhaseHeaderSchema,
  putDay,
  putHeader,
  requireDay,
  requirePhase,
  DayRecordSchema,
  toPlannedWorkout,
  type DayRecord,
  type PhaseHeader,
} from './planState';
import { carrySubstitutions, inOrder, lockOf, overlaps, reconcile, type Reconciliation } from './reconcile';

export interface OccurrenceRef {
  phaseId: string;
  occurrenceId: string;
}

// --- Publish ---------------------------------------------------------------------------------

/** Everything a publish would do, without doing it. */
async function planPublish(store: TenantStore, input: unknown, ctx: ServiceContext) {
  const shape = validatePhaseDraft(input);
  if (!shape.ok) return { issues: shape.issues, phaseId: phaseIdOf(input), change: undefined };
  const draft: PhaseDraft = shape.value;
  const { timeZone } = await requireProfile(store);
  const current = await loadPhase(store, draft.id);
  const change = reconcile({ draft, current, today: localDateInZone(ctx.now, timeZone), actor: ctx.actor, now: ctx.now });
  const others = await store.readAll(ranges.phases(), PhaseHeaderSchema);
  const overlapping: ValidationIssue[] = others
    .filter(({ data }) => data.id !== draft.id && overlaps(data, draft))
    .map(({ data }) => ({
      path: 'startDate',
      severity: 'warning',
      code: 'phase_overlap',
      message: `Phase "${data.id}" covers some of the same dates`,
      remediation: 'Confirm that the athlete should follow both',
    }));
  return { issues: [...shape.issues, ...change.issues, ...overlapping], phaseId: draft.id, change };
}

const phaseIdOf = (input: unknown) => IdSchema.safeParse((input as { id?: unknown } | null | undefined)?.id).data;

/** Checks and previews a publish. Writes nothing. */
export async function evaluatePhase(store: TenantStore, input: EvaluatePhase, ctx: ServiceContext): Promise<PhaseEvaluation> {
  const { issues, phaseId, change } = await planPublish(store, input.payload, ctx);
  const currentRevision = change ? change.header.revision - 1 : (phaseId ? ((await getHeader(store, phaseId))?.revision ?? 0) : 0);
  if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
    issues.push({
      path: 'expectedRevision',
      severity: 'error',
      code: 'stale_revision',
      message: `The phase is at revision ${currentRevision}`,
      remediation: 'Reread the phase and reconcile before publishing',
    });
  }
  return { valid: !hasErrors(issues), currentRevision, issues, summary: change?.summary ?? null };
}

/** Creates or replaces a phase. `expectedRevision` 0 creates. See `reconcile` for what a republish keeps. */
export function publishPhase(store: TenantStore, input: PublishPhase, ctx: ServiceContext): Promise<PublishedPhase> {
  // The draft is unchecked here, so it identifies the operation but names no record.
  return operate(store, 'phase.publish', {}, input as Mutation<unknown>, async (tx) => {
    const { issues, change } = await planPublish(store, input.payload, ctx);
    if (!change) throw new ValidationFailedError(issues);
    requireRevision(change.header.revision - 1, input.expectedRevision);
    if (hasErrors(issues)) throw new ValidationFailedError(issues);
    write(tx, change);
    return { phaseId: change.header.id, revision: change.header.revision, summary: change.summary, issues };
  });
}

function write(tx: Parameters<typeof putHeader>[0], { header, writes, removals }: Pick<Reconciliation, 'header' | 'writes' | 'removals'>) {
  putHeader(tx, header);
  for (const day of removals) deleteDay(tx, day);
  for (const { before, after } of writes) putDay(tx, before, after);
}

// --- Reads -----------------------------------------------------------------------------------

/** The phase as a coach would edit it. Remove `revision` and `updatedAt` to get a draft to publish. */
export async function getPhase(store: TenantStore, phaseId: string): Promise<Phase> {
  return assemblePhase(await requirePhase(store, phaseId));
}

/** In ID order. */
export async function listPhases(
  store: TenantStore,
  page?: PageOptions,
): Promise<{ items: PhaseSummary[]; nextCursor?: string }> {
  const { items, nextCursor } = await store.queryByPrefix(ranges.phases(), PhaseHeaderSchema, page);
  return { items: items.map(({ data }) => summarizePhase(data)), ...(nextCursor && { nextCursor }) };
}

function summarizePhase(header: PhaseHeader): PhaseSummary {
  const { id, revision, name, startDate, durationWeeks, updatedAt } = header;
  return {
    id,
    revision,
    name,
    startDate,
    durationWeeks,
    ...(updatedAt && { updatedAt }),
    endDate: phaseEndDate(header),
    workoutCount: header.schedule.length,
  };
}

export async function getWorkout(store: TenantStore, ref: OccurrenceRef, now: Date): Promise<PlannedWorkout> {
  const today = await athleteToday(store, now);
  const { header, day } = await requireDay(store, ref.phaseId, ref.occurrenceId);
  return toPlannedWorkout(header, day, today);
}

/** Every workout on one local date, in schedule order. */
export async function getWorkoutsOn(store: TenantStore, date: LocalDate, now: Date): Promise<PlannedWorkout[]> {
  const today = await athleteToday(store, now);
  const days = await store.readAll(ranges.daysBetween(date, date), DayRecordSchema);
  const headers = await store.readAll(ranges.phases(), PhaseHeaderSchema);
  return headers.flatMap(({ data: header }) =>
    header.schedule.flatMap(({ id }) => {
      const day = days.find(({ data }) => data.phaseId === header.id && data.occurrence.id === id);
      return day ? [toPlannedWorkout(header, day.data, today)] : [];
    }),
  );
}

// --- Edits -----------------------------------------------------------------------------------

/** Replaces the prescription of upcoming days. Started and past days are refused. */
export function updateWorkouts(
  store: TenantStore,
  phaseId: string,
  input: UpdateWorkouts,
  ctx: ServiceContext,
): Promise<UpdatedWorkouts> {
  return operate(store, 'workouts.update', { phaseId: requireId(phaseId, 'phase') }, input, async (tx) => {
    const today = await athleteToday(store, ctx.now);
    const { header, days } = await requirePhase(store, phaseId);
    requireRevision(header.revision, input.expectedRevision);
    const { changes } = input.payload;
    const revision = header.revision + 1;
    const issues: ValidationIssue[] = [];
    const fail = (path: string, code: string, message: string, remediation: string) =>
      void issues.push({ path: `payload.${path}`, severity: 'error', code, message, remediation });

    const edits = new Map<string, { before: DayRecord; after: DayRecord }>();
    changes.forEach(({ occurrenceId, workout }, i) => {
      const at = `changes[${i}].occurrenceId`;
      const before = days.get(occurrenceId);
      const lock = before && lockOf(before, today);
      if (!before) fail(at, 'unknown_occurrence', 'The phase has no such day', "Use an ID from the phase's schedule");
      else if (lock === 'started') fail(at, 'session_started', 'This workout has already been started', 'Change upcoming days only');
      else if (lock === 'past') fail(at, 'past_date', 'This day has passed', 'Change upcoming days only');
      else if (edits.has(occurrenceId)) fail(at, 'duplicate_id', 'This day is changed twice', 'Send one change per day');
      else {
        const { kept, dropped } = carrySubstitutions(before.exceptions, workout);
        if (dropped.length > 0) {
          issues.push({
            path: `payload.changes[${i}].workout`,
            severity: 'warning',
            code: 'substitution_dropped',
            message: 'The athlete had swapped a movement that this version no longer has',
            remediation: 'Check that the new movement suits them',
          });
        }
        const after = { ...before, exceptions: kept, workout, workoutRevision: revision };
        edits.set(occurrenceId, { before, after: { ...after, occurrence: { ...before.occurrence, workoutId: workout.id } } });
      }
    });
    if (hasErrors(issues)) throw new ValidationFailedError(issues);

    // One workout ID has one meaning on every upcoming day.
    const upcoming = header.schedule.flatMap(({ id }) => {
      const day = days.get(id)!;
      return lockOf(day, today) ? [] : [edits.get(id)?.after ?? day];
    });
    changes.forEach(({ workout }, i) => {
      const clash = upcoming.find((day) => day.workout.id === workout.id && !isDeepStrictEqual(day.workout, workout));
      if (!clash) return;
      fail(
        `changes[${i}].workout.id`,
        'workout_id_in_use',
        `"${clash.occurrence.id}" uses this workout ID with different content`,
        'Change that day too, or give this version its own ID',
      );
    });
    if (hasErrors(issues)) throw new ValidationFailedError(issues);

    const benchmarks = relinkBenchmarks(header.benchmarks, edits, upcoming, issues);
    const changedIds = [...new Set(changes.map(({ workout }) => workout.id))];
    const others = [...currentWorkouts(upcoming)].filter(([id]) => !changedIds.includes(id)).map(([, workout]) => workout);
    // Changed workouts go last, so that a clash with the rest of the phase is reported against them.
    const candidate = [...others, ...changedIds.map((id) => changes.find(({ workout }) => workout.id === id)!.workout)];
    issues.push(...checkUpcoming(header, upcoming, candidate, benchmarks, (index) => {
      const id = candidate[index]?.id;
      return changes.findIndex(({ workout }) => index >= others.length && workout.id === id);
    }));
    if (hasErrors(issues)) throw new ValidationFailedError(issues);

    const next: PhaseHeader = {
      ...header,
      revision,
      updatedAt: ctx.now.toISOString(),
      benchmarks,
      schedule: header.schedule.map((occurrence) => edits.get(occurrence.id)?.after.occurrence ?? occurrence),
      exceptions: header.schedule.flatMap(({ id }) => (edits.get(id)?.after ?? days.get(id)!).exceptions),
    };
    write(tx, { header: next, writes: [...edits.values()], removals: [] });
    return { phaseId: header.id, revision, occurrenceIds: [...edits.keys()], issues };
  });
}

/** A benchmark follows its day to a new workout ID, or loses its link when the set is gone. */
function relinkBenchmarks(
  benchmarks: readonly Benchmark[],
  edits: ReadonlyMap<string, { before: DayRecord; after: DayRecord }>,
  upcoming: readonly DayRecord[],
  issues: ValidationIssue[],
): Benchmark[] {
  const targetOf = (workout: Workout, targetId: string) =>
    workout.blocks.flatMap((block) => block.movements.flatMap(({ sets }) => sets)).find(({ id }) => id === targetId);
  return benchmarks.map((benchmark) => {
    const { target, ...rest } = benchmark;
    if (!target) return benchmark;
    const replaced = [...edits.values()].filter(({ before }) => before.workout.id === target.workoutId);
    const edit =
      replaced.find(({ after }) => after.date === benchmark.date) ??
      (upcoming.some(({ workout }) => workout.id === target.workoutId) ? undefined : replaced[0]);
    if (!edit) return benchmark;
    const { workout } = edit.after;
    if (targetOf(workout, target.targetId)?.exercise === benchmark.exercise) {
      return { ...rest, target: { ...target, workoutId: workout.id } };
    }
    issues.push({
      path: 'payload.changes',
      severity: 'warning',
      code: 'benchmark_unlinked',
      message: `Benchmark "${benchmark.id}" no longer has its prescribed set`,
      remediation: 'Publish the phase with a new benchmark target',
    });
    return rest;
  });
}

/** Runs the domain's phase rules on the days still ahead and points workout issues at the change. */
function checkUpcoming(
  { revision: _, updatedAt: __, ...header }: PhaseHeader,
  upcoming: readonly DayRecord[],
  workouts: readonly Workout[],
  benchmarks: readonly Benchmark[],
  changeOf: (workoutIndex: number) => number,
): ValidationIssue[] {
  const ids = new Set(workouts.map(({ id }) => id));
  const { issues } = validatePhaseDraft({
    ...header,
    workouts,
    schedule: upcoming.map(({ occurrence }) => occurrence),
    exceptions: upcoming.flatMap(({ exceptions }) => exceptions),
    benchmarks: benchmarks.map((benchmark) => {
      const { target, ...rest } = benchmark;
      return target && !ids.has(target.workoutId) ? rest : benchmark;
    }),
  });
  return issues.flatMap((issue) => {
    const [, index, rest = ''] = /^workouts\[(\d+)\](.*)$/.exec(issue.path) ?? [];
    const change = index === undefined ? -1 : changeOf(Number(index));
    if (change >= 0) return [{ ...issue, path: `payload.changes[${change}].workout${rest}` }];
    // Warnings about the rest of the phase were already explained when it was published.
    return issue.severity === 'error' ? [issue] : [];
  });
}

/** Moves one workout. The rest of the phase keeps its dates. Also restores a skipped workout. */
export function rescheduleWorkout(
  store: TenantStore,
  ref: OccurrenceRef,
  input: RescheduleWorkout,
  ctx: ServiceContext,
): Promise<ChangedWorkout> {
  const { toDate, reason } = input.payload;
  return editOccurrence(store, 'workout.reschedule', ref, input, ctx, ({ day, header, today }) => {
    if (toDate < today) throw invalid('payload.toDate', 'past_date', 'This date has passed', `Use ${today} or later`);
    const issues: ValidationIssue[] = phaseWeekNumber(header, toDate)
      ? []
      : [
          {
            path: 'payload.toDate',
            severity: 'warning',
            code: 'date_outside_phase',
            message: 'The workout moves outside the phase',
            remediation: 'Confirm the date with the athlete',
          },
        ];
    const others = day.exceptions.filter(({ type }) => type !== 'moved' && type !== 'skipped');
    const back = toDate === day.occurrence.date;
    return { exceptions: back ? others : [...others, { type: 'moved', toDate, ...stamp(ref, reason, ctx) }], issues };
  });
}

/** Marks one workout as skipped, or restores it with `skipped: false`. */
export function skipWorkout(
  store: TenantStore,
  ref: OccurrenceRef,
  input: SkipWorkout,
  ctx: ServiceContext,
): Promise<ChangedWorkout> {
  const { skipped = true, reason } = input.payload;
  return editOccurrence(store, 'workout.skip', ref, input, ctx, ({ day }) => {
    const others = day.exceptions.filter(({ type }) => type !== 'skipped');
    return { exceptions: skipped ? [...others, { type: 'skipped', ...stamp(ref, reason, ctx) }] : others, issues: [] };
  });
}

/** Swaps one movement on one day. Naming the prescribed exercise restores it. */
export function substituteMovement(
  store: TenantStore,
  ref: OccurrenceRef,
  input: SubstituteMovement,
  ctx: ServiceContext,
): Promise<ChangedWorkout> {
  const { movementId, to, load, reason } = input.payload;
  return editOccurrence(store, 'workout.substitute', ref, input, ctx, ({ day }) => {
    const movement = day.workout.blocks.flatMap((block) => [...block.movements]).find(({ id }) => id === movementId);
    const from = movement?.exercise ?? to;
    const change = { movementId, from, to, ...(load && { load }) };
    const others = day.exceptions.filter((e) => e.type !== 'substituted' || e.movementId !== movementId);
    if (movement && to === from) return { exceptions: others, issues: [] };
    const issues = prefixed('payload', validateSubstitution(day.workout, change));
    if (hasErrors(issues)) throw new ValidationFailedError(issues);
    const substitution: Substitution = { type: 'substituted', ...change, ...stamp(ref, reason, ctx) };
    return { exceptions: [...others, substitution], issues };
  });
}

const stamp = ({ occurrenceId }: OccurrenceRef, reason: string | undefined, { actor, now }: ServiceContext) => ({
  occurrenceId,
  by: actor,
  recordedAt: now.toISOString(),
  ...(reason !== undefined && { reason }),
});

function editOccurrence(
  store: TenantStore,
  action: string,
  ref: OccurrenceRef,
  input: Mutation<unknown>,
  ctx: ServiceContext,
  edit: (current: { header: PhaseHeader; day: DayRecord; today: LocalDate }) => {
    exceptions: ScheduleException[];
    issues: ValidationIssue[];
  },
): Promise<ChangedWorkout> {
  const target = { phaseId: requireId(ref.phaseId, 'phase'), occurrenceId: requireId(ref.occurrenceId, 'workout') };
  return operate(store, action, target, input, async (tx) => {
    const today = await athleteToday(store, ctx.now);
    const { header, day } = await requireDay(store, ref.phaseId, ref.occurrenceId);
    requireRevision(header.revision, input.expectedRevision);
    if (day.session && day.session.status !== 'abandoned') {
      throw invalid('occurrenceId', 'session_started', 'This workout has already been started', 'Finish or leave the session instead');
    }
    const { exceptions: edited, issues } = edit({ header, day, today });
    const exceptions = inOrder(edited);
    const date = effectiveDate(day.occurrence.date, exceptions);
    const { session, ...rest } = day;
    // Moving a workout the athlete left plans it afresh. The earlier session keeps its own record.
    const after = { ...rest, exceptions, date, ...(session && date === day.date && { session }) };
    const next: PhaseHeader = {
      ...header,
      revision: header.revision + 1,
      updatedAt: ctx.now.toISOString(),
      exceptions: [...header.exceptions.filter(({ occurrenceId }) => occurrenceId !== day.occurrence.id), ...exceptions],
    };
    putHeader(tx, next);
    putDay(tx, day, after);
    return { workout: toPlannedWorkout(next, after, today), issues };
  });
}

/** First and last date a calendar may ask for at once. */
export const MAX_CALENDAR_DAYS = 100;
export const lastCalendarDate = (from: LocalDate) => addDays(from, MAX_CALENDAR_DAYS - 1);
