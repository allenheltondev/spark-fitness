import type { z } from 'zod';
import { EXERCISES_BY_ID } from './catalog';
import type { Exercise, ExerciseId, ExerciseLookup } from './exercise';
import type { Load } from './load';
import { PhaseDraftSchema, PhaseSchema, phaseEndDate, phaseWeekNumber } from './phase';
import type { Phase, PhaseDraft, Substitution } from './phase';
import { SessionRecordSchema } from './session';
import type { SessionRecord, SetResult } from './session';
import { localDateInZone } from './time';
import { roundSeconds } from './steps';
import { formatPath, validateSchema } from './validation';
import type { ValidationIssue, ValidationResult } from './validation';
import { WorkoutSchema, targetMeasure } from './workout';
import type { Block, Movement, SetTarget, Workout } from './workout';

export interface ValidationContext {
  /** Known exercises. Defaults to the built-in catalog. */
  exercises?: ExerciseLookup;
}

type Path = PropertyKey[];

class Checker {
  readonly issues: ValidationIssue[] = [];
  /** First unit seen per exercise and quantity. Shared across a phase. */
  private readonly units = new Map<string, string>();

  constructor(readonly exercises: ExerciseLookup) {}

  error(path: Path, code: string, message: string, remediation: string) {
    this.issues.push({ path: formatPath(path), severity: 'error', code, message, remediation });
  }

  warn(path: Path, code: string, message: string, remediation: string) {
    this.issues.push({ path: formatPath(path), severity: 'warning', code, message, remediation });
  }

  exercise(id: ExerciseId, path: Path): Exercise | undefined {
    const exercise = this.exercises.get(id);
    if (!exercise) this.error(path, 'unknown_exercise', `Unknown exercise "${id}"`, 'Use an exercise ID from the catalog');
    return exercise;
  }

  unique(ids: Set<string>, id: string, path: Path, scope: string) {
    if (ids.has(id)) this.error(path, 'duplicate_id', `ID "${id}" is already used`, `Give each ${scope} its own ID`);
    ids.add(id);
  }

  consistentUnit(exercise: ExerciseId, quantity: 'load' | 'distance', unit: string, path: Path) {
    const key = `${quantity}:${exercise}`;
    const first = this.units.get(key);
    if (first === undefined) this.units.set(key, unit);
    else if (first !== unit) {
      this.error(
        path,
        'inconsistent_unit',
        `${exercise} uses both ${first} and ${unit}`,
        `Express every ${exercise} ${quantity} in ${first}`,
      );
    }
  }

  basis(exercise: Exercise, load: Load, path: Path) {
    if (load.basis === exercise.loadBasis) return;
    this.error(
      path,
      'inconsistent_basis',
      `${exercise.id} cannot use a ${load.basis} load`,
      exercise.loadBasis === 'none' ? 'Remove the load' : `Use basis "${exercise.loadBasis}"`,
    );
  }
}

function checkTarget(check: Checker, target: SetTarget, movement: Movement, exercise: Exercise | undefined, path: Path) {
  if (target.exercise !== movement.exercise) {
    check.error(
      [...path, 'exercise'],
      'exercise_mismatch',
      `Target is for ${target.exercise} but its movement is ${movement.exercise}`,
      'Use the movement\'s exercise, or add a separate movement',
    );
    return;
  }
  if (!exercise) return;

  const { kind } = targetMeasure(target);
  if (!exercise.measures.includes(kind)) {
    check.error(
      [...path, kind === 'duration' ? 'durationSeconds' : kind],
      'unsupported_measure',
      `${exercise.id} is not measured by ${kind}`,
      `Prescribe ${exercise.measures.join(' or ')}`,
    );
  }
  if (target.distance) {
    check.consistentUnit(exercise.id, 'distance', target.distance.unit, [...path, 'distance', 'unit']);
  }
  if (target.boxHeight && !exercise.equipment.includes('box')) {
    check.error([...path, 'boxHeight'], 'unsupported_box_height', `${exercise.id} does not use a box`, 'Remove boxHeight');
  }
  if (target.load) {
    check.basis(exercise, target.load, [...path, 'load', 'basis']);
    check.consistentUnit(exercise.id, 'load', target.load.unit, [...path, 'load', 'unit']);
  } else if (exercise.loadBasis === 'total' || exercise.loadBasis === 'per-hand') {
    check.warn(
      [...path, 'load'],
      'missing_load',
      `No load is prescribed for ${exercise.id}`,
      'Add a load, or tell the athlete how to choose one',
    );
  }
}

/** Rounds on a clock: the work has to fit, and the clock alone sets the rest. */
function checkInterval(check: Checker, block: Block, path: Path) {
  const { intervalSeconds } = block;
  if (intervalSeconds === undefined) return;
  const last = block.movements.length - 1;
  block.movements[last]!.sets.slice(0, block.rounds - 1).forEach(({ restSeconds }, s) => {
    if (restSeconds === 0) return;
    check.error(
      [...path, 'movements', last, 'sets', s, 'restSeconds'],
      'interval_rest',
      'The interval already sets the rest after this round',
      'Use 0, or remove intervalSeconds',
    );
  });
  const rounds = Array.from({ length: block.rounds }, (_, i) => roundSeconds(block, i + 1));
  const timed = Math.max(...rounds.map((round) => round.timed));
  const estimated = Math.max(...rounds.map((round) => round.estimated));
  if (timed > intervalSeconds) {
    const message = `A round prescribes ${timed} s of work and rest, but the next one starts after ${intervalSeconds} s`;
    check.error([...path, 'intervalSeconds'], 'interval_too_short', message, 'Lengthen the interval or shorten the work');
  } else if (estimated >= intervalSeconds) {
    const message = `A round takes about ${Math.round(estimated)} s, which leaves no rest in ${intervalSeconds} s`;
    check.warn([...path, 'intervalSeconds'], 'interval_tight', message, 'Lengthen the interval or cut reps');
  }
}

function checkWorkout(check: Checker, workout: Workout, path: Path) {
  const blockIds = new Set<string>();
  const movementIds = new Set<string>();
  const targetIds = new Set<string>();
  const checkEquipment = (exercise: Exercise, at: Path, severity: 'error' | 'warn') => {
    for (const item of exercise.equipment) {
      if (!workout.equipment.includes(item)) {
        check[severity](
          at,
          'equipment_not_listed',
          `${exercise.id} needs ${item}, which the workout does not list`,
          `Add "${item}" to the workout's equipment or choose another exercise`,
        );
      }
    }
  };

  workout.blocks.forEach((block, b) => {
    const blockPath = [...path, 'blocks', b];
    check.unique(blockIds, block.id, [...blockPath, 'id'], 'block in the workout');
    checkInterval(check, block, blockPath);

    block.movements.forEach((movement: Movement, m) => {
      const movementPath = [...blockPath, 'movements', m];
      check.unique(movementIds, movement.id, [...movementPath, 'id'], 'movement in the workout');
      const exercise = check.exercise(movement.exercise, [...movementPath, 'exercise']);
      if (exercise) checkEquipment(exercise, [...movementPath, 'exercise'], 'error');

      movement.substitutions?.forEach((id, s) => {
        const at = [...movementPath, 'substitutions', s];
        const substitute = check.exercise(id, at);
        if (substitute) checkEquipment(substitute, at, 'warn');
      });

      if (movement.sets.length !== block.rounds) {
        check.error(
          [...movementPath, 'sets'],
          'set_count',
          `Found ${movement.sets.length} sets for ${block.rounds} rounds`,
          'Provide exactly one set target per round',
        );
      }
      movement.sets.forEach((target, s) => {
        const targetPath = [...movementPath, 'sets', s];
        check.unique(targetIds, target.id, [...targetPath, 'id'], 'set target in the workout');
        checkTarget(check, target, movement, exercise, targetPath);
      });
    });
  });
}

function checkPhase(check: Checker, phase: PhaseDraft) {
  const end = phaseEndDate(phase);
  const inPhase = (date: string) => phaseWeekNumber(phase, date) !== undefined;
  const requireInPhase = (date: string, path: Path) => {
    if (!inPhase(date)) {
      check.error(path, 'date_outside_phase', 'Date is outside the phase', `Use ${phase.startDate} through ${end}`);
    }
  };

  if (phase.weeks.length !== phase.durationWeeks || phase.weeks.some((week, i) => week.week !== i + 1)) {
    check.error(
      ['weeks'],
      'week_sequence',
      `Weeks must run from 1 to ${phase.durationWeeks} with no gaps or repeats`,
      'Provide one entry per week, in order',
    );
  }

  const workouts = new Map<string, Workout>();
  const workoutIds = new Set<string>();
  phase.workouts.forEach((workout, i) => {
    check.unique(workoutIds, workout.id, ['workouts', i, 'id'], 'workout in the phase');
    workouts.set(workout.id, workout);
    checkWorkout(check, workout, ['workouts', i]);
  });
  const requireWorkout = (id: string, path: Path) => {
    const workout = workouts.get(id);
    if (!workout) {
      check.error(path, 'unknown_workout', `Unknown workout "${id}"`, "Reference an ID from the phase's workouts");
    }
    return workout;
  };

  const occurrenceIds = new Set<string>();
  phase.schedule.forEach((occurrence, i) => {
    check.unique(occurrenceIds, occurrence.id, ['schedule', i, 'id'], 'occurrence in the phase');
    requireWorkout(occurrence.workoutId, ['schedule', i, 'workoutId']);
    requireInPhase(occurrence.date, ['schedule', i, 'date']);
    if (phase.recoveryDays.includes(occurrence.date)) {
      check.warn(
        ['schedule', i, 'date'],
        'recovery_day_conflict',
        'A workout is planned on a recovery day',
        'Move the workout or the recovery day',
      );
    }
  });

  const exceptionKeys = new Set<string>();
  phase.exceptions.forEach((exception, i) => {
    const path = ['exceptions', i, 'occurrenceId'];
    if (!occurrenceIds.has(exception.occurrenceId)) {
      check.error(
        path,
        'unknown_occurrence',
        `Unknown occurrence "${exception.occurrenceId}"`,
        "Reference an ID from the phase's schedule",
      );
    }
    const substitution = exception.type === 'substituted' ? exception : undefined;
    const key = `${exception.type}:${exception.occurrenceId}:${substitution?.movementId ?? ''}`;
    if (exceptionKeys.has(key)) {
      check.error(
        path,
        'duplicate_exception',
        `The occurrence is already ${exception.type}`,
        'Replace the earlier exception instead of adding another',
      );
    }
    exceptionKeys.add(key);
    if (exception.type === 'moved' && !inPhase(exception.toDate)) {
      check.warn(
        ['exceptions', i, 'toDate'],
        'date_outside_phase',
        'The workout moves outside the phase',
        'Confirm the date with the athlete',
      );
    }
  });

  phase.exceptions.forEach((exception, i) => {
    if (exception.type !== 'substituted') return;
    const occurrence = phase.schedule.find(({ id }) => id === exception.occurrenceId);
    const workout = occurrence && workouts.get(occurrence.workoutId);
    if (workout) checkSubstitution(check, workout, exception, ['exceptions', i]);
  });

  phase.recoveryDays.forEach((date, i) => requireInPhase(date, ['recoveryDays', i]));

  const benchmarkIds = new Set<string>();
  phase.benchmarks.forEach((benchmark, i) => {
    const path = ['benchmarks', i];
    check.unique(benchmarkIds, benchmark.id, [...path, 'id'], 'benchmark in the phase');
    check.exercise(benchmark.exercise, [...path, 'exercise']);
    requireInPhase(benchmark.date, [...path, 'date']);
    if (!benchmark.target) return;
    const { workoutId, targetId } = benchmark.target;
    const workout = requireWorkout(workoutId, [...path, 'target', 'workoutId']);
    if (!workout) return;
    const target = findTarget(workout, targetId)?.target;
    if (!target) {
      check.error(
        [...path, 'target', 'targetId'],
        'unknown_target',
        `Workout "${workoutId}" has no set target "${targetId}"`,
        'Reference a set target ID from that workout',
      );
    } else if (target.exercise !== benchmark.exercise) {
      check.error(
        [...path, 'exercise'],
        'exercise_mismatch',
        `The referenced set is ${target.exercise}`,
        "Use the referenced set's exercise",
      );
    }
  });
}

function checkSubstitution(
  check: Checker,
  workout: Workout,
  { movementId, from, to, load }: Pick<Substitution, 'movementId' | 'from' | 'to' | 'load'>,
  path: Path,
) {
  const movement = workout.blocks.flatMap((block): Movement[] => block.movements).find(({ id }) => id === movementId);
  if (!movement) {
    check.error([...path, 'movementId'], 'unknown_movement', `The workout has no movement "${movementId}"`, 'Use a movement ID from the workout');
    return;
  }
  if (movement.exercise !== from) {
    check.error([...path, 'from'], 'exercise_mismatch', `The movement is ${movement.exercise}`, `Use "${movement.exercise}"`);
  }
  const exercise = check.exercise(to, [...path, 'to']);
  if (!exercise) return;
  if (load) check.basis(exercise, load, [...path, 'load', 'basis']);
  const kinds = new Set(movement.sets.map((target) => targetMeasure(target).kind));
  for (const kind of kinds) {
    if (!exercise.measures.includes(kind)) {
      check.error([...path, 'to'], 'unsupported_measure', `${to} is not measured by ${kind}`, `Choose an exercise measured by ${kind}`);
    }
  }
  if (!movement.substitutions?.includes(to)) {
    check.warn([...path, 'to'], 'unlisted_substitution', `${to} is not a listed substitution for ${movement.exercise}`, 'Confirm that it suits the athlete');
  }
}

/** Issues in one proposed swap, with paths relative to it. */
export function validateSubstitution(
  workout: Workout,
  substitution: Pick<Substitution, 'movementId' | 'from' | 'to' | 'load'>,
  context: ValidationContext = {},
): ValidationIssue[] {
  const check = new Checker(context.exercises ?? EXERCISES_BY_ID);
  checkSubstitution(check, workout, substitution, []);
  return check.issues;
}

function findTarget(workout: Workout, targetId: string): { movement: Movement; target: SetTarget } | undefined {
  for (const block of workout.blocks) {
    for (const movement of block.movements) {
      const target = movement.sets.find((set) => set.id === targetId);
      if (target) return { movement, target };
    }
  }
  return undefined;
}

function checkResult(check: Checker, result: SetResult, { session }: SessionRecord, path: Path) {
  if (result.sessionId !== session.id) {
    check.error([...path, 'sessionId'], 'session_mismatch', 'Result belongs to another session', `Use "${session.id}"`);
  }
  const exercise = check.exercise(result.exercise, [...path, 'exercise']);
  if (exercise && result.load) check.basis(exercise, result.load, [...path, 'load', 'basis']);

  const found = findTarget(session.prescription, result.targetId);
  if (!found) {
    check.error(
      [...path, 'targetId'],
      'unknown_target',
      `The session prescribes no set target "${result.targetId}"`,
      "Reference a set target ID from the session's prescription",
    );
    return;
  }
  const { movement } = found;
  if (exercise && result.exercise !== movement.exercise && !movement.substitutions?.includes(result.exercise)) {
    // What happened is a fact worth keeping even when the plan did not allow it.
    check.warn(
      [...path, 'exercise'],
      'unlisted_substitution',
      `${result.exercise} is not a listed substitution for ${movement.exercise}`,
      'Confirm the movement before programming from this result',
    );
  }
}

function checkSessionRecord(check: Checker, record: SessionRecord) {
  const { session, results } = record;
  checkWorkout(check, session.prescription, ['session', 'prescription']);
  const localDate = localDateInZone(session.startedAt, session.timeZone);
  if (session.localDate !== localDate) {
    check.error(
      ['session', 'localDate'],
      'local_date_mismatch',
      'localDate is not the date in timeZone when the session started',
      `Use ${localDate}`,
    );
  }

  const revisions = new Set<string>();
  const targetByResult = new Map<string, string>();
  const resultByTarget = new Map<string, string>();
  results.forEach((result, i) => {
    const path = ['results', i];
    checkResult(check, result, record, path);

    const key = `${result.id}@${result.revision}`;
    if (revisions.has(key)) {
      check.error(
        [...path, 'revision'],
        'duplicate_revision',
        `Result "${result.id}" already has revision ${result.revision}`,
        'Use the next revision for a correction',
      );
    }
    revisions.add(key);
    if (
      (targetByResult.get(result.id) ?? result.targetId) !== result.targetId ||
      (resultByTarget.get(result.targetId) ?? result.id) !== result.id
    ) {
      check.error(
        [...path, 'id'],
        'result_identity',
        'Each prescribed set has one result ID, shared by all of its corrections',
        'Use the target ID as the result ID',
      );
    }
    targetByResult.set(result.id, result.targetId);
    resultByTarget.set(result.targetId, result.id);
  });
}

function run<S extends z.ZodType>(
  schema: S,
  input: unknown,
  context: ValidationContext,
  semantics: (check: Checker, value: z.output<S>) => void,
): ValidationResult<z.output<S>> {
  const shape = validateSchema(schema, input);
  if (!shape.ok) return shape;
  const check = new Checker(context.exercises ?? EXERCISES_BY_ID);
  semantics(check, shape.value);
  const { issues } = check;
  return issues.some((issue) => issue.severity === 'error')
    ? { ok: false, issues }
    : { ok: true, value: shape.value, issues };
}

/** Shape plus references, units, round counts and equipment. Reference checks run once the shape is valid. */
export function validateWorkout(input: unknown, context: ValidationContext = {}): ValidationResult<Workout> {
  return run(WorkoutSchema, input, context, (check, workout) => checkWorkout(check, workout, []));
}

/** Everything `validateWorkout` checks, plus schedule, dates, exceptions and benchmarks. */
export function validatePhase(input: unknown, context: ValidationContext = {}): ValidationResult<Phase> {
  return run(PhaseSchema, input, context, checkPhase);
}

/** `validatePhase` for a proposal that has no revision yet. */
export function validatePhaseDraft(input: unknown, context: ValidationContext = {}): ValidationResult<PhaseDraft> {
  return run(PhaseDraftSchema, input, context, checkPhase);
}

/** A session with its results: target links, revisions, load basis and local date. */
export function validateSessionRecord(
  input: unknown,
  context: ValidationContext = {},
): ValidationResult<SessionRecord> {
  return run(SessionRecordSchema, input, context, checkSessionRecord);
}
