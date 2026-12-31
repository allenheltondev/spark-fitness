/**
 * Synthetic data only. Both athletes are fictional and every number is invented.
 * Fixtures are exported as builders' output, so treat them as read-only and rebuild to vary.
 */
import type { ExerciseId } from './exercise';
import type { Load, WeightUnit } from './load';
import type { Phase } from './phase';
import type { Id, Instant, LocalDate, TimeZone } from './primitives';
import { SCHEMA_VERSION } from './primitives';
import type { AthleteProfile } from './profile';
import { correctResult, resultFromTarget, startSession } from './results';
import type { ResultCorrection } from './results';
import type { Session, SessionRecord, SetResult } from './session';
import { flattenWorkout } from './steps';
import { addDays } from './time';
import type { SetRole, SetTarget, Workout } from './workout';

type TargetSpec = Pick<SetTarget, 'reps' | 'durationSeconds' | 'distance'> &
  Partial<Pick<SetTarget, 'load' | 'restSeconds' | 'targetRpe' | 'energy' | 'role' | 'cues'>>;

/** One target per spec, with IDs `<prefix>-1`, `<prefix>-2` and so on. */
export function buildTargets(prefix: string, exercise: ExerciseId, specs: TargetSpec[]): SetTarget[] {
  return specs.map((spec, i) => ({
    id: `${prefix}-${i + 1}`,
    exercise,
    restSeconds: 0,
    energy: 'determined',
    ...spec,
  }));
}

const load = (value: number, unit: WeightUnit, basis: Load['basis'] = 'total'): Load => ({ value, unit, basis });
const repeat = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

/** Athletic day: solo warmup, paired superset and timed circuit. */
export function buildAthleticWorkout(unit: WeightUnit = 'lb', scale = 1): Workout {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'workout-athletic',
    name: 'Athletic engine',
    equipment: ['resistance-band', 'dumbbells', 'bench', 'pull-up-bar', 'battle-ropes', 'kettlebell', 'rower'],
    estimatedMinutes: 42,
    blocks: [
      {
        id: 'warmup',
        name: 'Warm-up',
        type: 'solo',
        rounds: 2,
        movements: [
          {
            id: 'band',
            exercise: 'pull-apart.standing.band',
            sets: buildTargets(
              'band',
              'pull-apart.standing.band',
              repeat(2, { reps: 15, restSeconds: 30, energy: 'chill', role: 'warmup' as const }),
            ),
          },
        ],
      },
      {
        id: 'pair',
        name: 'Press and pull',
        type: 'superset',
        rounds: 3,
        transitionSeconds: 15,
        roundRestSeconds: 90,
        movements: [
          {
            id: 'incline',
            exercise: 'bench.incline.dumbbell',
            substitutions: ['bench.flat.dumbbell'],
            sets: buildTargets('incline', 'bench.incline.dumbbell', [
              { reps: 10, load: load(40 * scale, unit, 'per-hand'), targetRpe: 7, energy: 'excited' },
              { reps: 8, load: load(45 * scale, unit, 'per-hand'), targetRpe: 8 },
              { reps: 8, load: load(50 * scale, unit, 'per-hand'), targetRpe: 8.5, energy: 'ember' },
            ]),
          },
          {
            id: 'pullup',
            exercise: 'pull-up.strict.bodyweight',
            sets: buildTargets('pullup', 'pull-up.strict.bodyweight', [
              { reps: 5, load: load(10 * scale, unit, 'bodyweight') },
              { reps: 6, load: load(0, unit, 'bodyweight') },
              { reps: 8, load: load(-20 * scale, unit, 'bodyweight'), cues: ['Slow on the way down'] },
            ]),
          },
        ],
      },
      {
        id: 'circuit',
        name: 'Finisher',
        type: 'circuit',
        rounds: 2,
        transitionSeconds: 10,
        roundRestSeconds: 60,
        movements: [
          {
            id: 'ropes',
            exercise: 'ropes.alternating.battle-ropes',
            sets: buildTargets('ropes', 'ropes.alternating.battle-ropes', [
              { durationSeconds: 30, energy: 'excited' },
              { durationSeconds: 40, energy: 'ember' },
            ]),
          },
          {
            id: 'swing',
            exercise: 'swing.two-hand.kettlebell',
            sets: buildTargets(
              'swing',
              'swing.two-hand.kettlebell',
              repeat(2, { reps: 12, load: load(35 * scale, unit), energy: 'excited' as const }),
            ),
          },
          {
            id: 'erg',
            exercise: 'row.steady.rower',
            sets: buildTargets('erg', 'row.steady.rower', [
              { distance: { value: 200, unit: 'm' } },
              { distance: { value: 250, unit: 'm' }, energy: 'ignition', targetRpe: 9 },
            ]),
          },
        ],
      },
    ],
  };
}

/** Strength day: ramping solo squats, a bench and row superset, and a short trunk circuit. */
export function buildStrengthWorkout(unit: WeightUnit = 'lb', scale = 1): Workout {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'workout-strength',
    name: 'Strength builder',
    equipment: ['barbell', 'rack', 'bench', 'dumbbells'],
    estimatedMinutes: 55,
    blocks: [
      {
        id: 'squat-block',
        name: 'Squat',
        type: 'solo',
        rounds: 4,
        movements: [
          {
            id: 'squat',
            exercise: 'squat.back.barbell',
            sets: buildTargets('squat', 'squat.back.barbell', [
              { reps: 8, load: load(95 * scale, unit), restSeconds: 60, energy: 'chill', role: 'warmup' },
              { reps: 5, load: load(155 * scale, unit), restSeconds: 120, targetRpe: 7 },
              { reps: 5, load: load(175 * scale, unit), restSeconds: 150, targetRpe: 8, energy: 'ember' },
              { reps: 3, load: load(195 * scale, unit), restSeconds: 180, targetRpe: 9, energy: 'ignition' },
            ]),
          },
        ],
      },
      {
        id: 'bench-block',
        name: 'Bench and row',
        type: 'superset',
        rounds: 3,
        transitionSeconds: 20,
        roundRestSeconds: 120,
        movements: [
          {
            id: 'bench',
            exercise: 'bench.flat.barbell',
            substitutions: ['bench.flat.dumbbell'],
            sets: buildTargets('bench', 'bench.flat.barbell', repeat(3, { reps: 5, load: load(100 * scale, unit), targetRpe: 8 })),
          },
          {
            id: 'row',
            exercise: 'row.bent-over.dumbbell',
            sets: buildTargets('row', 'row.bent-over.dumbbell', repeat(3, { reps: 10, load: load(50 * scale, unit, 'per-hand') })),
          },
        ],
      },
      {
        id: 'trunk',
        name: 'Trunk',
        type: 'circuit',
        rounds: 2,
        transitionSeconds: 10,
        roundRestSeconds: 45,
        movements: [
          {
            id: 'plank',
            exercise: 'plank.front.bodyweight',
            sets: buildTargets('plank', 'plank.front.bodyweight', repeat(2, { durationSeconds: 45 })),
          },
          {
            id: 'carry',
            exercise: 'carry.farmer.dumbbell',
            sets: buildTargets(
              'carry',
              'carry.farmer.dumbbell',
              repeat(2, { distance: { value: 40, unit: 'yd' as const }, load: load(50 * scale, unit, 'per-hand') }),
            ),
          },
        ],
      },
    ],
  };
}

/** Monday 2026-01-05. */
export const PHASE_START: LocalDate = '2026-01-05';

/**
 * Two weeks, athletic then strength. `day-3` is skipped and `day-5` moves from the 14th to the
 * 15th. The sample session runs `day-4` on the 12th.
 */
export function buildPhase(options: { unit?: WeightUnit; scale?: number; name?: string } = {}): Phase {
  const { unit = 'lb', scale = 1, name = 'Spark starter' } = options;
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'phase-1',
    revision: 1,
    name,
    startDate: PHASE_START,
    durationWeeks: 2,
    weeks: [
      { week: 1, emphasis: 'athletic' },
      { week: 2, emphasis: 'strength', notes: 'Heavier, with longer rest' },
    ],
    workouts: [buildAthleticWorkout(unit, scale), buildStrengthWorkout(unit, scale)],
    schedule: [
      { id: 'day-1', workoutId: 'workout-athletic', date: '2026-01-05' },
      { id: 'day-2', workoutId: 'workout-strength', date: '2026-01-07' },
      { id: 'day-3', workoutId: 'workout-athletic', date: '2026-01-09' },
      { id: 'day-4', workoutId: 'workout-strength', date: '2026-01-12' },
      { id: 'day-5', workoutId: 'workout-athletic', date: '2026-01-14' },
      { id: 'day-6', workoutId: 'workout-strength', date: '2026-01-16' },
    ],
    exceptions: [
      { type: 'skipped', occurrenceId: 'day-3', reason: 'Travel', recordedAt: '2026-01-09T14:00:00.000Z' },
      { type: 'moved', occurrenceId: 'day-5', toDate: '2026-01-15', recordedAt: '2026-01-12T20:00:00.000Z' },
    ],
    recoveryDays: ['2026-01-11', '2026-01-18'],
    benchmarks: [
      {
        id: 'benchmark-squat',
        name: 'Squat triple',
        exercise: 'squat.back.barbell',
        date: '2026-01-16',
        target: { workoutId: 'workout-strength', targetId: 'squat-4' },
      },
    ],
  };
}

/** The same phase on other dates, so that a demo can sit around today. */
export function shiftPhase(phase: Phase, days: number): Phase {
  const at = (instant: Instant) => plusSeconds(instant, days * 86_400);
  return {
    ...phase,
    startDate: addDays(phase.startDate, days),
    schedule: phase.schedule.map((day) => ({ ...day, date: addDays(day.date, days) })),
    exceptions: phase.exceptions.map((exception) => ({
      ...exception,
      ...(exception.recordedAt && { recordedAt: at(exception.recordedAt) }),
      ...(exception.type === 'moved' && { toDate: addDays(exception.toDate, days) }),
    })),
    recoveryDays: phase.recoveryDays.map((date) => addDays(date, days)),
    benchmarks: phase.benchmarks.map((benchmark) => ({ ...benchmark, date: addDays(benchmark.date, days) })),
  };
}

const plusSeconds = (instant: Instant, seconds: number): Instant =>
  new Date(Date.parse(instant) + seconds * 1000).toISOString();

/**
 * Log every prescribed set as performed, two minutes apart from the start. `overrides` changes
 * the first revision of individual sets by target ID; `null` leaves a set unlogged.
 */
export function buildResults(session: Session, overrides: Record<Id, ResultCorrection | null> = {}): SetResult[] {
  return flattenWorkout(session.prescription).flatMap((step) => {
    const override = overrides[step.targetId];
    if (override === null) return [];
    const recordedAt = plusSeconds(session.startedAt, (step.index + 1) * 120);
    const result = resultFromTarget(step.target, { sessionId: session.id, recordedAt });
    return [override ? { ...correctResult(result, override, recordedAt), revision: 1 } : result];
  });
}

/** A finished session with every prescribed set logged unless overridden. */
export function buildSessionRecord(options: {
  id: Id;
  workout: Workout;
  startedAt: Instant;
  timeZone?: TimeZone;
  source?: Session['source'];
  overrides?: Record<Id, ResultCorrection | null>;
}): SessionRecord {
  const { overrides, timeZone = 'America/Chicago', ...input } = options;
  const active = startSession({ ...input, timeZone });
  const endedAt = plusSeconds(active.startedAt, (flattenWorkout(active.prescription).length + 1) * 120);
  return {
    session: { ...active, revision: 2, status: 'completed', endedAt },
    results: buildResults(active, overrides),
  };
}

/**
 * The acceptance scenario on `day-4`: every set as prescribed, with `bench-1` logged as five
 * reps and corrected to four 90 seconds later. Yields exactly one exception.
 */
export function buildCorrectedSessionRecord(phase: Phase, timeZone: TimeZone = 'America/Chicago'): SessionRecord {
  const workout = phase.workouts.find((w) => w.id === 'workout-strength');
  if (!workout) throw new Error('The phase has no strength workout');
  const record = buildSessionRecord({
    id: 'session-1',
    workout,
    startedAt: '2026-01-12T17:00:00.000Z',
    timeZone,
    source: { phaseId: phase.id, phaseRevision: phase.revision, occurrenceId: 'day-4' },
  });
  const logged = record.results.find((result) => result.targetId === 'bench-1');
  if (!logged) throw new Error('The strength workout has no bench-1 set');
  const corrected = correctResult(logged, { reps: 4, effort: 'hard' }, plusSeconds(logged.recordedAt, 90));
  return { ...record, results: [...record.results, corrected] };
}

export interface HistoryOptions {
  exercise?: ExerciseId;
  sessions?: number;
  /** Date of the first session; the rest follow every `everyDays` days. */
  startDate?: LocalDate;
  everyDays?: number;
  startLoad?: number;
  /** Added each session. */
  increment?: number;
  unit?: WeightUnit;
  basis?: Load['basis'];
  sets?: number;
  reps?: number;
  restSeconds?: number;
  role?: SetRole;
  effort?: SetResult['effort'];
  timeZone?: TimeZone;
  /** Session IDs are `<idPrefix>-1`, `<idPrefix>-2` and so on. */
  idPrefix?: string;
}

/** Weekly solo sessions of one lift with a linear load increase. Defaults to six weeks of bench. */
export function buildLiftHistory(options: HistoryOptions = {}): SessionRecord[] {
  const {
    exercise = 'bench.flat.barbell',
    sessions = 6,
    startDate = '2025-11-03',
    everyDays = 7,
    startLoad = 135,
    increment = 5,
    unit = 'lb',
    basis = 'total',
    sets = 3,
    reps = 5,
    restSeconds = 120,
    role = 'work',
    effort = 'hard',
    timeZone = 'America/Chicago',
    idPrefix = 'history',
  } = options;
  return Array.from({ length: sessions }, (_, i) => {
    const targets = buildTargets(
      'set',
      exercise,
      repeat(sets, { reps, load: load(startLoad + increment * i, unit, basis), restSeconds, role }),
    );
    return buildSessionRecord({
      id: `${idPrefix}-${i + 1}`,
      startedAt: `${addDays(startDate, i * everyDays)}T17:00:00.000Z`,
      timeZone,
      workout: {
        schemaVersion: SCHEMA_VERSION,
        id: `${idPrefix}-workout`,
        name: 'Single lift',
        equipment: ['barbell', 'bench', 'rack', 'dumbbells', 'pull-up-bar'],
        blocks: [
          { id: 'main', type: 'solo', rounds: sets, movements: [{ id: 'lift', exercise, sets: targets }] },
        ],
      },
      overrides: effort ? Object.fromEntries(targets.map((target) => [target.id, { effort }])) : {},
    });
  });
}

export interface SyntheticAthlete {
  /** Stands in for the verified token `sub`. Never part of a payload. */
  subject: string;
  profile: AthleteProfile;
  phase: Phase;
  record: SessionRecord;
}

/** Fictional athlete A. Trains in pounds in Chicago. */
export const ATHLETE_AURORA: SyntheticAthlete = /* @__PURE__ */ buildAthlete('synthetic-sub-aurora', 'America/Chicago', 'lb', 1);

/** Fictional athlete B. Every record ID matches Aurora's; names, loads and zone differ. */
export const ATHLETE_BOREALIS: SyntheticAthlete = /* @__PURE__ */ buildAthlete('synthetic-sub-borealis', 'Europe/London', 'kg', 0.6);

function buildAthlete(subject: string, timeZone: TimeZone, unit: WeightUnit, scale: number): SyntheticAthlete {
  const phase = buildPhase({ unit, scale, name: `Phase for ${subject}` });
  return {
    subject,
    profile: { schemaVersion: SCHEMA_VERSION, revision: 1, timeZone, preferredUnit: unit },
    phase,
    record: buildCorrectedSessionRecord(phase, timeZone),
  };
}
