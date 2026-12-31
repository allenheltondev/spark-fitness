import { isDeepStrictEqual } from 'node:util';
import { addDays, phaseEndDate, phaseWeekNumber } from '@spark/domain';
import type { Actor, LocalDate, PhaseDraft, PlanChangeSummary, ScheduleException, ValidationIssue, Workout } from '@spark/domain';
import { MAX_TRANSACTION_WRITES } from '../store/table';
import {
  currentWorkouts,
  effectiveDate,
  type DayContent,
  type DayRecord,
  type PhaseHeader,
  type PhaseState,
} from './planState';

/** DynamoDB allows 400 KB per record and 4 MB per transaction. These leave room for keys and encoding. */
const MAX_RECORD_BYTES = 350_000;
const MAX_WRITE_BYTES = 3_500_000;

export interface Reconciliation {
  issues: ValidationIssue[];
  header: PhaseHeader;
  /** Day records to write. `before` is absent for a new occurrence. */
  writes: { before: DayRecord | undefined; after: DayContent }[];
  removals: DayRecord[];
  summary: PlanChangeSummary;
}

/** What a day's exceptions can each hold one of. */
const slot = (exception: ScheduleException) =>
  exception.type === 'substituted' ? `substituted:${exception.movementId}` : exception.type;

/** One order everywhere, so that comparing two lists compares their content. */
export const inOrder = (exceptions: readonly ScheduleException[]) =>
  exceptions.toSorted((a, b) => (slot(a) < slot(b) ? -1 : 1));

const isSameChange = (a: ScheduleException, b: ScheduleException) =>
  isDeepStrictEqual({ ...a, by: null, recordedAt: null }, { ...b, by: null, recordedAt: null });

/** Trained days and past days are history. A plan edit never touches them. */
export function lockOf(day: DayRecord, today: LocalDate): 'started' | 'past' | undefined {
  return day.session ? 'started' : day.date < today ? 'past' : undefined;
}

/** Substitutions that still fit `workout`. The rest name a movement it no longer has. */
export function carrySubstitutions(exceptions: readonly ScheduleException[], workout: Workout) {
  const fits = (exception: ScheduleException) =>
    exception.type !== 'substituted' ||
    workout.blocks.some(({ movements }) =>
      movements.some(({ id, exercise }) => id === exception.movementId && exercise === exception.from),
    );
  return { kept: exceptions.filter(fits), dropped: exceptions.filter((exception) => !fits(exception)) };
}

/**
 * Merges a valid draft into the stored phase.
 *
 * 1. Days with a session, and past days, stay exactly as they are, whatever the draft says.
 * 2. On other days the draft wins, except that the athlete's own moves, skips and substitutions stay.
 * 3. An upcoming day missing from the draft is removed, unless the athlete changed it.
 *
 * Whatever the draft tried to change and did not is reported as a warning.
 */
export function reconcile(input: {
  draft: PhaseDraft;
  current: PhaseState | undefined;
  today: LocalDate;
  actor: Actor;
  now: Date;
}): Reconciliation {
  const { draft, current, today, actor, now } = input;
  const revision = (current?.header.revision ?? 0) + 1;
  const updatedAt = now.toISOString();
  const issues: ValidationIssue[] = [];
  const report = (severity: ValidationIssue['severity'], path: string, code: string, message: string, remediation: string) =>
    void issues.push({ path, severity, code, message, remediation });

  const reportDropped = (path: string) =>
    report('warning', path, 'substitution_dropped', 'The athlete had swapped a movement that this version no longer has', 'Check that the new movement suits them');

  const drafted = new Map(draft.workouts.map((workout) => [workout.id, workout]));
  const known = currentWorkouts(current?.days.values() ?? []);
  const days: { before: DayRecord | undefined; after: DayContent }[] = [];
  const summary: PlanChangeSummary = { added: [], updated: [], removed: [], preserved: [], unchanged: 0 };
  const preserve = (day: DayRecord, reason: PlanChangeSummary['preserved'][number]['reason']) => {
    summary.preserved.push({ id: day.occurrence.id, date: day.date, reason });
    days.push({ before: day, after: day });
  };

  const scheduled = new Set(draft.schedule.map(({ workoutId }) => workoutId));
  draft.workouts.forEach(({ id }, i) => {
    if (!scheduled.has(id)) {
      report('error', `workouts[${i}]`, 'unused_workout', `No day uses workout "${id}"`, 'Schedule the workout or remove it');
    }
  });

  draft.schedule.forEach((occurrence, i) => {
    const path = `schedule[${i}]`;
    const before = current?.days.get(occurrence.id);
    const workout = drafted.get(occurrence.workoutId)!;
    const proposed = draft.exceptions.filter(({ occurrenceId }) => occurrenceId === occurrence.id);
    const lock = before && lockOf(before, today);

    if (before && lock) {
      const changed =
        !isDeepStrictEqual(occurrence, before.occurrence) ||
        !isDeepStrictEqual(workout, known.get(occurrence.workoutId)) ||
        proposed.length !== before.exceptions.length ||
        proposed.some((a) => !before.exceptions.some((b) => isSameChange(a, b)));
      if (changed) {
        report(
          'warning',
          path,
          lock === 'started' ? 'started_session_kept' : 'past_day_kept',
          lock === 'started' ? 'This workout has already been started and stays as it was' : 'This day has passed and stays as it was',
          'Change upcoming days only',
        );
      }
      preserve(before, lock);
      return;
    }

    const theirs = before?.exceptions.filter(({ by }) => by === 'athlete') ?? [];
    const { kept, dropped } = carrySubstitutions(theirs, workout);
    if (dropped.length > 0) reportDropped(path);
    const keptSlots = new Set(kept.map(slot));
    const exceptions = inOrder([
      ...kept,
      ...proposed.flatMap((exception) => {
        if (keptSlots.has(slot(exception))) return [];
        const same = before?.exceptions.find((known) => isSameChange(known, exception));
        // An athlete's change that no longer applies must not come back through the draft.
        if (same) return same.by === 'athlete' ? [] : [same];
        return [{ ...exception, by: actor, recordedAt: exception.recordedAt ?? updatedAt }];
      }),
    ]);
    if (kept.some((mine) => !proposed.some((theirs) => isSameChange(mine, theirs)))) {
      report('warning', path, 'athlete_change_kept', 'The athlete moved, skipped or adjusted this workout, and that stays', 'Agree a different arrangement with the athlete');
    }

    const date = effectiveDate(occurrence.date, exceptions);
    const after: DayContent = {
      schemaVersion: draft.schemaVersion,
      phaseId: draft.id,
      occurrence,
      date,
      exceptions,
      workout,
      workoutRevision: before && isDeepStrictEqual(before.workout, workout) ? before.workoutRevision : revision,
    };
    if (date < today) {
      // A new phase may start in the past, but a day still ahead cannot be put there.
      report(before ? 'error' : 'warning', `${path}.date`, 'past_date', `${date} has passed`, `Use ${today} or later`);
    }
    if (!before) {
      summary.added.push({ id: occurrence.id, date });
      days.push({ before, after });
      return;
    }
    const changed = [
      ...(date !== before.date || occurrence.date !== before.occurrence.date ? (['date'] as const) : []),
      ...(isDeepStrictEqual(before.workout, workout) ? [] : (['workout'] as const)),
      ...(isDeepStrictEqual(before.exceptions, exceptions) ? [] : (['exceptions'] as const)),
    ];
    if (changed.length > 0) summary.updated.push({ id: occurrence.id, date, changed });
    else summary.unchanged++;
    days.push({ before, after: changed.length > 0 ? after : before });
  });

  const inDraft = new Set(draft.schedule.map(({ id }) => id));
  const removals: DayRecord[] = [];
  for (const { id } of current?.header.schedule ?? []) {
    if (inDraft.has(id)) continue;
    const day = current!.days.get(id)!;
    const lock = lockOf(day, today);
    const touched = day.exceptions.some(({ by }) => by === 'athlete');
    if (!lock && !touched) {
      summary.removed.push({ id, date: day.date });
      removals.push(day);
      continue;
    }
    if (lock !== 'past') {
      const [code, message] = lock
        ? ['started_session_kept', 'has already been started']
        : ['athlete_change_kept', 'was changed by the athlete'];
      report('warning', 'schedule', code, `"${id}" is not in the draft but ${message}, so it stays`, 'Skip the workout if the athlete agrees');
    }
    // An upcoming day still follows the draft's version of its workout.
    const next = lock ? undefined : drafted.get(day.workout.id);
    const content = next && !isDeepStrictEqual(next, day.workout) ? carrySubstitutions(day.exceptions, next) : undefined;
    preserve(day, lock ?? 'athlete-change');
    if (next && content) {
      if (content.dropped.length > 0) reportDropped('schedule');
      days[days.length - 1]!.after = { ...day, workout: next, workoutRevision: revision, exceptions: content.kept };
    }
  }

  const outside = days.filter(({ after }) => phaseWeekNumber(draft, after.occurrence.date) === undefined);
  if (outside.length > 0) {
    const dates = outside.map(({ after }) => after.occurrence.date).sort();
    report(
      'error',
      'startDate',
      'kept_day_outside_phase',
      `The phase would run ${draft.startDate} to ${phaseEndDate(draft)} and leave out days that must stay`,
      `Include ${dates[0]} through ${dates.at(-1)}, or publish a new phase with another ID`,
    );
  }

  const { workouts: _, ...rest } = draft;
  const header: PhaseHeader = {
    ...rest,
    schedule: days.map(({ after }) => after.occurrence),
    exceptions: days.flatMap(({ after }) => after.exceptions),
    revision,
    updatedAt,
  };
  const writes = days.filter(({ before, after }) => before !== after);
  checkSize(header, writes, removals, report);
  return { issues, header, writes, removals, summary };
}

function checkSize(
  header: PhaseHeader,
  writes: Reconciliation['writes'],
  removals: readonly DayRecord[],
  report: (severity: 'error', path: string, code: string, message: string, remediation: string) => void,
) {
  const moves = writes.filter(({ before, after }) => before && before.date !== after.date).length;
  // The operation record takes one more write.
  const count = 1 + writes.length + moves + removals.length;
  if (count >= MAX_TRANSACTION_WRITES) {
    report(
      'error',
      'schedule',
      'too_many_changes',
      `This changes ${count - 1} days. One publish can change ${MAX_TRANSACTION_WRITES - 2}`,
      'Split the plan into shorter phases, or publish the changes in parts',
    );
  }
  const sizes = [header, ...writes.map(({ after }) => after)].map((record) => Buffer.byteLength(JSON.stringify(record)));
  if (Math.max(...sizes) > MAX_RECORD_BYTES || sizes.reduce((sum, size) => sum + size, 0) > MAX_WRITE_BYTES) {
    report('error', '', 'phase_too_large', 'The phase is too large to store', 'Shorten notes and cues, or split the phase');
  }
}

/** Days another phase and this one both cover. */
export function overlaps(a: Pick<PhaseHeader, 'startDate' | 'durationWeeks'>, b: Pick<PhaseHeader, 'startDate' | 'durationWeeks'>) {
  return a.startDate <= addDays(b.startDate, b.durationWeeks * 7 - 1) && b.startDate <= addDays(a.startDate, a.durationWeeks * 7 - 1);
}
