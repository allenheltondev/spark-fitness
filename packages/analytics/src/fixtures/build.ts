/** Synthetic data for tests. Every number is invented and no athlete is real. */
import { SCHEMA_VERSION, correctResult, fixtures } from '@spark/domain';
import type {
  Block,
  Effort,
  ExerciseId,
  Load,
  ResultCorrection,
  ResultFlag,
  Session,
  SessionRecord,
  SetResult,
  SetRole,
  SetTarget,
} from '@spark/domain';
import type { AnalyticsInput } from '../dataset';

export const BENCH = 'bench.flat.barbell';
export const PAUSED = 'bench.flat.barbell.paused';
export const DB_BENCH = 'bench.flat.dumbbell';
export const SQUAT = 'squat.back.barbell';
export const DEADLIFT = 'deadlift.conventional.barbell';
export const PULL_UP = 'pull-up.strict.bodyweight';

export const lb = (value: number, basis: Load['basis'] = 'total'): Load => ({ value, unit: 'lb', basis });
export const kg = (value: number, basis: Load['basis'] = 'total'): Load => ({ value, unit: 'kg', basis });

export interface SetSpec {
  exercise?: ExerciseId;
  load?: Load;
  reps?: number;
  /** Prescribed reps when they differ from the reps done. */
  target?: number;
  effort?: Effort;
  flags?: ResultFlag[];
  role?: SetRole;
  /** Prescribed box, in inches. */
  box?: number;
  /** The box used instead. Null when it was not recorded. */
  usedBox?: number | null;
  /** Performed instead of `exercise`. */
  did?: ExerciseId;
  log?: 'skipped' | 'unlogged';
}

/**
 * A finished session on `date`, one solo block per run of the same movement. Targets are `t1`, `t2`
 * and so on, and sets end two minutes apart from 17:00 UTC.
 */
export function session(
  id: string,
  date: string,
  sets: SetSpec[],
  options: { source?: Session['source']; pauses?: Session['pauses'] } = {},
): SessionRecord {
  const blocks: Block[] = [];
  const overrides: Record<string, ResultCorrection | null> = {};
  sets.forEach((spec, i) => {
    const { exercise = BENCH, load, reps = 5, target: planned = Math.max(1, reps), effort, flags, role, did, log, box, usedBox } = spec;
    const target: SetTarget = {
      id: `t${i + 1}`,
      exercise,
      reps: planned,
      restSeconds: 60,
      energy: 'determined',
      ...(load && { load }),
      ...(role && { role }),
      ...(box !== undefined && { boxHeight: { value: box, unit: 'in' as const } }),
    };
    const last = blocks.at(-1);
    if (last?.movements[0]?.exercise === exercise) {
      last.movements[0].sets.push(target);
      last.rounds += 1;
    } else {
      blocks.push({
        id: `b${blocks.length + 1}`,
        type: 'solo',
        rounds: 1,
        movements: [{ id: `m${blocks.length + 1}`, exercise, sets: [target] }],
      });
    }
    if (log === 'unlogged') overrides[target.id] = null;
    else if (log === 'skipped') overrides[target.id] = { status: 'skipped' };
    else overrides[target.id] = { reps, ...(effort && { effort }), ...(flags && { flags }), ...(did && { exercise: did }), ...(usedBox !== undefined && { boxHeight: usedBox === null ? undefined : { value: usedBox, unit: 'in' } }) };
  });
  const record = fixtures.buildSessionRecord({
    id,
    startedAt: `${date}T17:00:00.000Z`,
    workout: { schemaVersion: SCHEMA_VERSION, id: `workout-${id}`, name: 'Synthetic', equipment: [], blocks },
    overrides,
    ...(options.source && { source: options.source }),
  });
  return options.pauses ? { ...record, session: { ...record.session, pauses: options.pauses } } : record;
}

/** The record plus a correction of one set. */
export function corrected(
  record: SessionRecord,
  targetId: string,
  changes: ResultCorrection,
  recordedAt: string,
): SessionRecord {
  const previous = record.results.filter((r) => r.targetId === targetId).at(-1) as SetResult;
  return { ...record, results: [...record.results, correctResult(previous, changes, recordedAt)] };
}

export function input(sessions: SessionRecord[], options: Partial<AnalyticsInput> = {}): AnalyticsInput {
  return { sessions, asOf: '2026-12-31T00:00:00.000Z', unit: 'lb', ...options };
}

/**
 * Four bench weeks that touch every rule: a tie, a 6 to 4 correction, mixed units, unknown effort,
 * a skipped session, a single, a paused variant, a warm-up and flagged sets.
 */
export function benchBlock(): SessionRecord[] {
  const week2 = session('week-2', '2026-02-09', [
    { load: lb(95), reps: 8, role: 'warmup', effort: 'hard' },
    { load: lb(150), reps: 6, target: 5, effort: 'hard' },
    { load: lb(145), reps: 5, target: 5 },
  ]);
  return [
    session('week-1', '2026-02-02', [
      { load: lb(145), reps: 5, effort: 'hard' },
      { load: lb(145), reps: 5, effort: 'maxed' },
      { exercise: PAUSED, load: lb(155), reps: 5, effort: 'maxed' },
    ]),
    corrected(week2, 't2', { reps: 4 }, '2026-02-10T09:00:00.000Z'),
    session('week-3', '2026-02-16', [
      { load: lb(150), reps: 5, log: 'skipped' },
      { load: lb(150), reps: 5, log: 'skipped' },
    ]),
    session('week-4', '2026-02-23', [
      { load: kg(65.77089365), reps: 5, effort: 'hard' },
      { load: lb(160), reps: 5, effort: 'maxed', flags: ['form-breakdown'] },
      { load: lb(185), reps: 1, effort: 'maxed' },
    ]),
  ];
}
