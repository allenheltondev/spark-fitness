import { describe, expect, it } from 'vitest';
import {
  applyActual,
  applySubstitutions,
  ExecutionStateSchema,
  fixtures,
  occurrenceStatus,
  PhaseSchema,
  resolveSchedule,
  resultFromTarget,
  validatePhase,
  validateSubstitution,
  validateWorkout,
} from './index';
import type { Substitution } from './index';

const workout = fixtures.buildStrengthWorkout();
const swap: Substitution = {
  type: 'substituted',
  occurrenceId: 'day-4',
  movementId: 'bench',
  from: 'bench.flat.barbell',
  to: 'bench.flat.dumbbell',
};

describe('substitutions', () => {
  it('apply to one movement, drop its load and leave the source untouched', () => {
    const before = structuredClone(workout);
    const applied = applySubstitutions(workout, [swap]);
    expect(workout).toEqual(before);
    const [bench, row] = applied.blocks[1]!.movements;
    expect(bench).toMatchObject({ exercise: swap.to, substitutions: [swap.from] });
    expect(bench!.sets.every(({ exercise, load }) => exercise === swap.to && load === undefined)).toBe(true);
    expect(row).toEqual(workout.blocks[1]!.movements[1]);
    expect(validateWorkout(applied).ok).toBe(true);
    expect(applySubstitutions(workout, [{ ...swap, from: 'row.bent-over.barbell' }])).toEqual(workout);
  });

  it('are checked as part of a phase, once per movement', () => {
    const phase = fixtures.buildPhase();
    const check = (...added: Substitution[]) => validatePhase({ ...phase, exceptions: [...phase.exceptions, ...added] });
    expect(check(swap, { ...swap, movementId: 'row', from: 'row.bent-over.dumbbell', to: 'row.bent-over.barbell' }).ok).toBe(true);
    expect(check(swap, swap).issues).toMatchObject([{ code: 'duplicate_exception' }]);
    expect(check({ ...swap, movementId: 'nope' }).issues).toMatchObject([{ path: 'exceptions[2].movementId', code: 'unknown_movement' }]);
    expect(validateSubstitution(workout, swap)).toEqual([]);
    expect(validateSubstitution(workout, { ...swap, to: 'dip.parallel.bodyweight' })).toMatchObject([{ severity: 'warning' }]);
  });
});

it('ranks what happened above what was planned', () => {
  const today = '2026-01-12';
  const status = (day: Partial<Parameters<typeof occurrenceStatus>[0]>) => occurrenceStatus({ date: today, skipped: false, ...day }, today);
  expect(status({})).toBe('planned');
  expect(status({ date: '2026-01-11' })).toBe('missed');
  expect(status({ date: '2026-01-11', skipped: true })).toBe('skipped');
  expect(status({ skipped: true, session: 'completed' })).toBe('finished');
  expect(status({ session: 'active' })).toBe('in-progress');
});

it('starts actual numbers at the target or the last result', () => {
  const target = workout.blocks[1]!.movements[0]!.sets[0]!;
  const at = '2026-01-12T17:00:00.000Z';
  const base = { target, sessionId: 's', completedAt: at, recordedAt: at };
  const nailed = applyActual(base);
  expect(nailed).toEqual(resultFromTarget(target, { sessionId: 's', recordedAt: at }));
  const four = applyActual({ ...base, previous: nailed, actual: { reps: 4, effort: 'hard' } });
  expect(four).toMatchObject({ revision: 2, reps: 4, effort: 'hard', load: target.load });
  const kept = applyActual({ ...base, previous: four, actual: { effort: null, reps: undefined } });
  expect(kept).toMatchObject({ revision: 3, reps: 4 });
  expect(kept).not.toHaveProperty('effort');
  expect(applyActual({ ...base, previous: { ...four, status: 'voided' } })).toMatchObject({ revision: 3, reps: 5 });
});

it('shifts a phase without changing its shape', () => {
  const shifted = fixtures.shiftPhase(fixtures.buildPhase(), 60);
  expect(validatePhase(shifted)).toEqual({ ok: true, value: shifted, issues: [] });
  expect(resolveSchedule(shifted)[3]!.date).toBe('2026-03-13');
});

it('still reads records written before the optional fields existed', () => {
  expect(PhaseSchema.parse(fixtures.buildPhase())).toEqual(fixtures.buildPhase());
  const state = { schemaVersion: 1, sessionId: 's', revision: 1, updatedAt: '2026-01-12T17:00:00.000Z', stage: 'finished' };
  expect(ExecutionStateSchema.parse(state)).toEqual(state);
});
