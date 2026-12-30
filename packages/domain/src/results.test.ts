import { describe, expect, it } from 'vitest';
import {
  correctResult,
  deriveSessionExceptions,
  fixtures,
  resolveEffectiveResults,
  resultFromTarget,
  resultRef,
  startSession,
  validateSessionRecord,
} from './index';
import type { ResultCorrection, SetResult } from './index';

const { phase, record } = fixtures.ATHLETE_AURORA;
const benchRevisions = record.results.filter((r) => r.targetId === 'bench-1');
const [logged, corrected] = benchRevisions as [SetResult, SetResult];

describe('startSession', () => {
  it('snapshots the prescription and the local date', () => {
    const workout = fixtures.buildStrengthWorkout();
    const session = startSession({ id: 's', workout, startedAt: '2026-01-13T03:00:00Z', timeZone: 'America/Chicago' });
    expect(session.localDate).toBe('2026-01-12');
    workout.name = 'Changed later';
    workout.blocks.pop();
    expect(session.prescription).toEqual(fixtures.buildStrengthWorkout());
    expect('source' in session).toBe(false);
  });
});

describe('effective results', () => {
  it('uses the correction and keeps the original observation', () => {
    expect(benchRevisions.map((r) => [resultRef(r), r.reps])).toEqual([
      ['session-1/bench-1@1', 5],
      ['session-1/bench-1@2', 4],
    ]);
    expect(resolveEffectiveResults(record.results).get('bench-1')).toBe(corrected);
    expect(corrected.completedAt).toBe(logged.completedAt);
  });

  it('answers as of an instant, inclusively', () => {
    const repsAsOf = (asOf: string) => resolveEffectiveResults(record.results, asOf).get('bench-1')?.reps;
    expect(repsAsOf('2026-01-12T17:00:00.000Z')).toBeUndefined();
    expect(repsAsOf(logged.recordedAt)).toBe(5);
    expect(repsAsOf(new Date(Date.parse(corrected.recordedAt) - 1).toISOString())).toBe(5);
    expect(repsAsOf(corrected.recordedAt)).toBe(4);
  });

  it('ignores order and replays', () => {
    const replayed = [corrected, ...record.results, corrected, logged].reverse();
    const effective = resolveEffectiveResults(replayed);
    expect(effective.size).toBe(new Set(record.results.map((r) => r.targetId)).size);
    expect(effective.get('bench-1')?.reps).toBe(4);
  });

  it('prefers the higher revision when a device clock ran backwards', () => {
    const early = { ...corrected, recordedAt: '2026-01-12T16:00:00.000Z' };
    expect(resolveEffectiveResults([logged, early]).get('bench-1')).toBe(early);
  });

  it('returns a slot to unlogged after an undo and accepts a new log', () => {
    const undone = correctResult(logged, { status: 'voided' }, '2026-01-12T18:00:00.000Z');
    expect(undone.reps).toBeUndefined();
    expect(resolveEffectiveResults([logged, undone]).has('bench-1')).toBe(false);
    const again = correctResult(undone, { status: 'completed', reps: 5 }, '2026-01-12T18:01:00.000Z');
    expect(resolveEffectiveResults([logged, undone, again]).get('bench-1')?.revision).toBe(3);
  });

  it('never assumes an effort', () => {
    const target = phase.workouts[1]?.blocks[0]?.movements[0]?.sets[3];
    if (!target) throw new Error('fixture changed');
    const result = resultFromTarget(target, { sessionId: 's', recordedAt: '2026-01-12T17:00:00Z' });
    expect(result).toMatchObject({ reps: 3, load: target.load, status: 'completed' });
    expect('effort' in result).toBe(false);
  });
});

describe('session exceptions', () => {
  it('reports one exception for the acceptance scenario: planned five, actual four', () => {
    const { exceptions, unloggedTargetIds } = deriveSessionExceptions(record.session, record.results);
    expect(unloggedTargetIds).toEqual([]);
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]).toMatchObject({
      blockId: 'bench-block',
      round: 1,
      targetId: 'bench-1',
      target: { reps: 5 },
      result: { reps: 4, revision: 2 },
      differences: [{ kind: 'reps', planned: 5, actual: 4, delta: -1 }],
    });
  });

  it('has no exception before the correction', () => {
    const { exceptions, unloggedTargetIds } = deriveSessionExceptions(record.session, record.results, logged.recordedAt);
    expect(exceptions).toEqual([]);
    expect(unloggedTargetIds).toContain('carry-2');
  });

  it("ignores another session's results", () => {
    const foreign = record.results.map((r) => ({ ...r, sessionId: 'session-2' }));
    expect(deriveSessionExceptions(record.session, foreign).exceptions).toEqual([]);
  });

  const differencesFor = (targetId: string, change: ResultCorrection | null, athletic = false) => {
    const built = fixtures.buildSessionRecord({
      id: 'session-x',
      workout: athletic ? fixtures.buildAthleticWorkout() : fixtures.buildStrengthWorkout(),
      startedAt: '2026-01-12T17:00:00.000Z',
      overrides: { [targetId]: change },
    });
    expect(validateSessionRecord(built)).toMatchObject({ ok: true });
    const derived = deriveSessionExceptions(built.session, built.results);
    return { differences: derived.exceptions.map((e) => e.differences), unlogged: derived.unloggedTargetIds };
  };

  it('keeps an unlogged set apart from a skipped one', () => {
    expect(differencesFor('bench-2', null)).toEqual({ differences: [], unlogged: ['bench-2'] });
    expect(differencesFor('bench-2', { status: 'skipped' })).toEqual({ differences: [[{ kind: 'skipped' }]], unlogged: [] });
  });

  it('compares loads across units in the planned unit', () => {
    expect(differencesFor('bench-2', { load: { value: 45.359237, unit: 'kg', basis: 'total' } }).differences).toEqual([]);
    const [[difference] = []] = differencesFor('bench-2', { load: { value: 50, unit: 'kg', basis: 'total' } }).differences;
    expect(difference).toMatchObject({ kind: 'load', unit: 'lb' });
    expect(difference?.kind === 'load' && difference.delta).toBeCloseTo(10.2311, 4);
  });

  it('reports a substitution without comparing its load', () => {
    const change: ResultCorrection = {
      exercise: 'bench.flat.dumbbell',
      load: { value: 40, unit: 'lb', basis: 'per-hand' },
    };
    expect(differencesFor('bench-2', change).differences).toEqual([
      [{ kind: 'substitution', planned: 'bench.flat.barbell', actual: 'bench.flat.dumbbell' }],
    ]);
  });

  it('reports time, distance and assistance differences', () => {
    expect(differencesFor('ropes-1', { status: 'partial', durationSeconds: 20 }, true).differences).toEqual([
      [{ kind: 'duration', planned: 30, actual: 20, delta: -10 }],
    ]);
    expect(differencesFor('erg-1', { distance: { value: 0.2, unit: 'km' } }, true).differences).toEqual([]);
    expect(differencesFor('erg-1', { distance: { value: 150, unit: 'm' } }, true).differences).toMatchObject([
      [{ kind: 'distance', deltaMeters: -50 }],
    ]);
    expect(
      differencesFor('pullup-2', { load: { value: -15, unit: 'lb', basis: 'bodyweight' } }, true).differences,
    ).toMatchObject([[{ kind: 'load', delta: -15 }]]);
  });
});
