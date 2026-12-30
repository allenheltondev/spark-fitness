import { describe, expect, it } from 'vitest';
import {
  ValidationIssueSchema,
  fixtures,
  validatePhase,
  validatePhaseDraft,
  validateSessionRecord,
  validateWorkout,
} from './index';
import type { Phase, SessionRecord, ValidationResult, Workout } from './index';

type Json = Record<string | number, unknown>;

/** Set `path` to `value` on a copy. Loosely typed because most cases are deliberately invalid. */
function withChange<T>(source: T, path: string, value: unknown): T {
  const copy = JSON.parse(JSON.stringify(source)) as T;
  const keys = path.split(/[.[\]]+/).filter(Boolean);
  const last = keys.pop() ?? '';
  const parent = keys.reduce<Json>((node, key) => node[key] as Json, copy as Json);
  if (!(typeof parent === 'object')) throw new Error(`No ${path}`);
  parent[last] = value;
  return copy;
}

const found = (result: ValidationResult<unknown>) => result.issues.map((i) => [i.severity, i.code, i.path]);
const phaseIssues = (path: string, value: unknown) => found(validatePhase(withChange<Phase>(fixtures.buildPhase(), path, value)));

describe('validatePhase', () => {
  it('accepts both fixture phases without warnings', () => {
    for (const athlete of [fixtures.ATHLETE_AURORA, fixtures.ATHLETE_BOREALIS]) {
      expect(validatePhase(athlete.phase)).toEqual({ ok: true, value: athlete.phase, issues: [] });
    }
  });

  it('accepts a draft with no revision', () => {
    const { revision: _, ...draft } = fixtures.buildPhase();
    expect(validatePhaseDraft(draft).ok).toBe(true);
    expect(validatePhase(draft).ok).toBe(false);
  });

  const squat = 'workouts[1].blocks[0].movements[0]';
  const bench = 'workouts[1].blocks[1].movements[0]';
  it.each([
    ['unknown workout', 'schedule[0].workoutId', 'nope', 'unknown_workout'],
    ['unknown occurrence', 'exceptions[0].occurrenceId', 'nope', 'unknown_occurrence'],
    ['unknown substitution', `${bench}.substitutions[0]`, 'bench.imaginary.barbell', 'unknown_exercise'],
    ['unknown benchmark target', 'benchmarks[0].target.targetId', 'nope', 'unknown_target'],
    ['unknown benchmark workout', 'benchmarks[0].target.workoutId', 'nope', 'unknown_workout'],
    ['benchmark for another exercise', 'benchmarks[0].exercise', 'bench.flat.barbell', 'exercise_mismatch'],
    ['target for another exercise', `${bench}.sets[1].exercise`, 'squat.back.barbell', 'exercise_mismatch'],
    ['mixed units for one exercise', `${squat}.sets[2].load.unit`, 'kg', 'inconsistent_unit'],
    ['per-hand load on a barbell', `${squat}.sets[2].load.basis`, 'per-hand', 'inconsistent_basis'],
    ['duplicate workout', 'workouts[1].id', 'workout-athletic', 'duplicate_id'],
    ['duplicate target', `${squat}.sets[1].id`, 'squat-1', 'duplicate_id'],
    ['duplicate occurrence', 'schedule[1].id', 'day-1', 'duplicate_id'],
    ['schedule outside the phase', 'schedule[5].date', '2026-01-19', 'date_outside_phase'],
    ['recovery outside the phase', 'recoveryDays[0]', '2026-01-04', 'date_outside_phase'],
    ['negative set rest', `${squat}.sets[0].restSeconds`, -1, 'too_small'],
    ['negative transition', 'workouts[1].blocks[1].transitionSeconds', -5, 'too_small'],
    ['negative round rest', 'workouts[1].blocks[1].roundRestSeconds', -5, 'too_small'],
    ['negative load', `${squat}.sets[0].load.value`, -45, 'negative_load'],
    ['weight in a distance unit', `${squat}.sets[0].load.unit`, 'm', 'invalid_value'],
    ['misspelled field', `${squat}.sets[0].rest`, 60, 'unknown_field'],
    ['missing block type', 'workouts[0].blocks[0].type', 'dropset', 'invalid_union'],
  ])('rejects %s', (_, path, value, code) => {
    const result = validatePhase(withChange<Phase>(fixtures.buildPhase(), path, value));
    expect(result.ok).toBe(false);
    const issue = result.issues.find((i) => i.code === code && i.path === path);
    expect(issue, JSON.stringify(result.issues)).toBeDefined();
    expect(ValidationIssueSchema.parse(issue).severity).toBe('error');
    expect(issue?.remediation).not.toBe('');
  });

  it('rejects mixed units for one exercise across workouts', () => {
    const phase = fixtures.buildPhase();
    phase.workouts.push({ ...fixtures.buildStrengthWorkout('kg', 0.5), id: 'workout-metric' });
    const issues = found(validatePhase(phase));
    expect(issues).toContainEqual(['error', 'inconsistent_unit', 'workouts[2].blocks[0].movements[0].sets[0].load.unit']);
  });

  it('rejects a duplicate exception and gaps in weeks', () => {
    const { exceptions } = fixtures.buildPhase();
    expect(phaseIssues('exceptions', [...exceptions, exceptions[0]])).toEqual([
      ['error', 'duplicate_exception', 'exceptions[2].occurrenceId'],
    ]);
    expect(phaseIssues('weeks[1].week', 3)).toEqual([['error', 'week_sequence', 'weeks']]);
  });

  it('warns without blocking for recovery conflicts and moves past the end', () => {
    expect(phaseIssues('recoveryDays[0]', '2026-01-12')).toEqual([['warning', 'recovery_day_conflict', 'schedule[3].date']]);
    const moved = validatePhase(withChange(fixtures.buildPhase(), 'exceptions[1].toDate', '2026-01-20'));
    expect(moved.ok).toBe(true);
    expect(found(moved)).toEqual([['warning', 'date_outside_phase', 'exceptions[1].toDate']]);
  });

  it('never echoes a rejected value', () => {
    const result = validatePhase(withChange(fixtures.buildPhase(), 'name', { secret: 'hunter2' }));
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });
});

describe('validateWorkout', () => {
  const issues = (path: string, value: unknown) =>
    found(validateWorkout(withChange<Workout>(fixtures.buildAthleticWorkout(), path, value)));

  it('requires one set per round, listed equipment and a supported measure', () => {
    expect(issues('blocks[0].rounds', 3)).toEqual([['error', 'set_count', 'blocks[0].movements[0].sets']]);
    expect(issues('equipment', ['resistance-band', 'dumbbells', 'bench', 'pull-up-bar', 'battle-ropes', 'kettlebell'])).toEqual([
      ['error', 'equipment_not_listed', 'blocks[2].movements[2].exercise'],
    ]);
    const timedPullUp = { id: 'pullup-1', exercise: 'pull-up.strict.bodyweight', durationSeconds: 20, restSeconds: 0, energy: 'chill' };
    expect(issues('blocks[1].movements[1].sets[0]', timedPullUp)).toEqual([
      ['error', 'unsupported_measure', 'blocks[1].movements[1].sets[0].durationSeconds'],
    ]);
  });

  it('warns about a loadable movement with no load', () => {
    expect(issues('blocks[1].movements[0].sets[0].load', undefined)).toEqual([
      ['warning', 'missing_load', 'blocks[1].movements[0].sets[0].load'],
    ]);
  });

  it('uses the supplied exercise catalog', () => {
    expect(validateWorkout(fixtures.buildAthleticWorkout(), { exercises: new Map() }).ok).toBe(false);
  });
});

describe('validateSessionRecord', () => {
  const { record } = fixtures.ATHLETE_AURORA;
  const issues = (path: string, value: unknown) =>
    found(validateSessionRecord(withChange<SessionRecord>(record, path, value)));

  it('accepts the corrected sample for both athletes', () => {
    for (const athlete of [fixtures.ATHLETE_AURORA, fixtures.ATHLETE_BOREALIS]) {
      expect(validateSessionRecord(athlete.record)).toEqual({ ok: true, value: athlete.record, issues: [] });
    }
  });

  it('rejects broken links, repeated revisions and a wrong local date', () => {
    expect(issues('results[0].sessionId', 'other')).toEqual([['error', 'session_mismatch', 'results[0].sessionId']]);
    expect(issues('results[0].targetId', 'nope')).toContainEqual(['error', 'unknown_target', 'results[0].targetId']);
    expect(issues(`results[${record.results.length - 1}].revision`, 1)).toEqual([
      ['error', 'duplicate_revision', `results[${record.results.length - 1}].revision`],
    ]);
    expect(issues(`results[${record.results.length - 1}].id`, 'second-chain')).toEqual([
      ['error', 'result_identity', `results[${record.results.length - 1}].id`],
    ]);
    expect(issues('session.localDate', '2026-01-13')).toEqual([['error', 'local_date_mismatch', 'session.localDate']]);
    expect(issues('session.endedAt', undefined)).toEqual([['error', 'session_end', 'session.endedAt']]);
  });

  it('keeps an unlisted substitution with a warning', () => {
    expect(issues('results[0].exercise', 'deadlift.conventional.barbell')).toEqual([
      ['warning', 'unlisted_substitution', 'results[0].exercise'],
    ]);
  });
});

describe('fixtures', () => {
  it('gives two subjects overlapping IDs and different data', () => {
    const { ATHLETE_AURORA: a, ATHLETE_BOREALIS: b } = fixtures;
    expect(a.subject).not.toBe(b.subject);
    expect([b.phase.id, b.record.session.id]).toEqual([a.phase.id, a.record.session.id]);
    expect(b.record.results.map((r) => r.id)).toEqual(a.record.results.map((r) => r.id));
    expect(b.phase).not.toEqual(a.phase);
  });

  it('builds deterministic, valid history', () => {
    const history = fixtures.buildLiftHistory({ sessions: 3 });
    expect(history).toEqual(fixtures.buildLiftHistory({ sessions: 3 }));
    expect(history.map((h) => [h.session.localDate, h.results[0]?.load?.value, h.results[0]?.effort])).toEqual([
      ['2025-11-03', 135, 'hard'],
      ['2025-11-10', 140, 'hard'],
      ['2025-11-17', 145, 'hard'],
    ]);
    for (const item of history) expect(validateSessionRecord(item)).toMatchObject({ ok: true, issues: [] });
  });
});
