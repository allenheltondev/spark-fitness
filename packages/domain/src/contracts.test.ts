import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AthleteProfileSchema,
  EXERCISE_CATALOG,
  ExecutionStateSchema,
  ExerciseSchema,
  InstantSchema,
  MutationEnvelopeSchema,
  PhaseDraftSchema,
  PhaseSchema,
  SCHEMA_VERSION,
  SessionRecordSchema,
  SetResultSchema,
  SetTargetSchema,
  TimeZoneSchema,
  comparabilityKey,
  fixtures,
  getExercise,
  mutationSchema,
  phaseWeekNumber,
  resolveSchedule,
} from './index';

const roundTrip = <S extends z.ZodType>(schema: S, value: unknown) => {
  const parsed = schema.parse(value);
  expect(schema.parse(JSON.parse(JSON.stringify(parsed)))).toStrictEqual(parsed);
  return parsed;
};

describe('primitives', () => {
  it('normalizes instants to sortable milliseconds and rejects offsets', () => {
    expect(InstantSchema.parse('2026-01-05T17:00:00Z')).toBe('2026-01-05T17:00:00.000Z');
    for (const bad of ['2026-01-05T17:00:00+01:00', '2026-02-30T00:00:00Z', '2026-01-05', 'soon']) {
      expect(InstantSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('accepts IANA zones only', () => {
    expect(TimeZoneSchema.safeParse('America/Chicago').success).toBe(true);
    expect(TimeZoneSchema.safeParse('UTC').success).toBe(true);
    for (const bad of ['+05:00', 'CST', 'Mars/Olympus']) expect(TimeZoneSchema.safeParse(bad).success, bad).toBe(false);
  });
});

describe('set target', () => {
  const documented: unknown = JSON.parse(
    '{"schemaVersion":1,"id":"s3","exercise":"bench.flat.barbell","load":{"value":100,"unit":"lb","basis":"total"},"reps":5,"restSeconds":120,"targetRpe":8,"energy":"determined"}',
  );

  it('accepts the architecture example unchanged', () => {
    expect(SetTargetSchema.parse(documented)).toStrictEqual(documented);
  });

  it('needs exactly one measure', () => {
    const target = documented as object;
    expect(SetTargetSchema.safeParse({ ...target, durationSeconds: 30 }).success).toBe(false);
    expect(SetTargetSchema.safeParse({ ...target, reps: undefined }).success).toBe(false);
    expect(SetTargetSchema.safeParse({ ...target, reps: undefined, distance: { value: 0, unit: 'm' } }).success).toBe(false);
  });
});

describe('round trips', () => {
  it('keeps a phase with solo, paired and timed blocks, mixed targets and a skipped day', () => {
    const phase = roundTrip(PhaseSchema, fixtures.buildPhase());
    expect(phase).toStrictEqual(fixtures.buildPhase());
    const blocks = phase.workouts.flatMap((w) => w.blocks);
    expect(new Set(blocks.map((b) => b.type))).toEqual(new Set(['solo', 'superset', 'circuit']));
    const targets = blocks.flatMap((b) => [...b.movements]).flatMap((m) => m.sets);
    expect(targets.some((t) => t.reps)).toBe(true);
    expect(targets.some((t) => t.durationSeconds)).toBe(true);
    expect(targets.some((t) => t.distance)).toBe(true);
    expect(new Set(targets.map((t) => t.load?.basis))).toEqual(
      new Set([undefined, 'total', 'per-hand', 'bodyweight']),
    );
    expect(phase.exceptions.map((e) => e.type)).toEqual(['skipped', 'moved']);
  });

  it('keeps sessions, execution state and profiles', () => {
    roundTrip(SessionRecordSchema, fixtures.ATHLETE_AURORA.record);
    roundTrip(AthleteProfileSchema, fixtures.ATHLETE_AURORA.profile);
    const base = { schemaVersion: 1, sessionId: 'session-1', revision: 3, updatedAt: '2026-01-12T17:05:00.000Z' };
    const position = { blockId: 'bench-block', round: 1, movementId: 'row', targetId: 'row-1' };
    roundTrip(ExecutionStateSchema, {
      ...base,
      stage: 'resting',
      position,
      timer: { state: 'running', kind: 'rest', durationSeconds: 120, deadline: '2026-01-12T17:07:00.000Z' },
    });
    roundTrip(ExecutionStateSchema, {
      ...base,
      stage: 'resting',
      position,
      pausedAt: '2026-01-12T17:06:00.000Z',
      timer: { state: 'paused', kind: 'rest', durationSeconds: 120, remainingMs: 60_000 },
    });
    roundTrip(ExecutionStateSchema, { ...base, stage: 'finished' });
  });

  it('describes contracts as JSON Schema for MCP tools', () => {
    for (const schema of [PhaseSchema, PhaseDraftSchema, SessionRecordSchema, mutationSchema(PhaseDraftSchema)]) {
      expect(z.toJSONSchema(schema, { io: 'input' })).toHaveProperty('type', 'object');
    }
  });
});

describe('strictness', () => {
  it('rejects another schema version', () => {
    expect(SCHEMA_VERSION).toBe(1);
    expect(PhaseSchema.safeParse({ ...fixtures.buildPhase(), schemaVersion: 2 }).success).toBe(false);
  });

  it('refuses an athlete ID in a profile', () => {
    const profile = { ...fixtures.ATHLETE_AURORA.profile, athleteId: 'someone-else' };
    expect(AthleteProfileSchema.safeParse(profile).success).toBe(false);
  });

  it('requires a revision on mutations', () => {
    expect(MutationEnvelopeSchema.safeParse({ operationId: 'op-1', expectedRevision: 0 }).success).toBe(true);
    expect(MutationEnvelopeSchema.safeParse({ operationId: 'op-1' }).success).toBe(false);
  });

  it('allows zero reps but not a completed set with no measurement', () => {
    const [result] = fixtures.ATHLETE_AURORA.record.results;
    expect(SetResultSchema.safeParse({ ...result, reps: 0 }).success).toBe(true);
    expect(SetResultSchema.safeParse({ ...result, reps: undefined }).success).toBe(false);
    expect(SetResultSchema.safeParse({ ...result, status: 'skipped' }).success).toBe(false);
  });
});

describe('exercise catalog', () => {
  it('is valid and has unique IDs', () => {
    for (const exercise of EXERCISE_CATALOG) ExerciseSchema.parse(exercise);
    expect(new Set(EXERCISE_CATALOG.map((e) => e.id)).size).toBe(EXERCISE_CATALOG.length);
  });

  it('supports strength estimates for one standard variant of each lift', () => {
    expect(EXERCISE_CATALOG.filter((e) => e.strengthLift).map((e) => [e.strengthLift, e.id])).toEqual([
      ['bench', 'bench.flat.barbell'],
      ['squat', 'squat.back.barbell'],
      ['deadlift', 'deadlift.conventional.barbell'],
    ]);
  });

  it('keeps paused and per-hand benches apart from the standard bench', () => {
    const keys = ['bench.flat.barbell', 'bench.flat.barbell.paused', 'bench.flat.dumbbell'].map((id) => {
      const exercise = getExercise(id);
      return exercise && comparabilityKey(exercise);
    });
    expect(new Set(keys).size).toBe(3);
  });
});

describe('schedule', () => {
  const phase = fixtures.buildPhase();

  it('moves and skips one occurrence without shifting the others', () => {
    const resolved = resolveSchedule(phase);
    expect(resolved.map((o) => [o.occurrenceId, o.date, o.moved, o.skipped])).toEqual([
      ['day-1', '2026-01-05', false, false],
      ['day-2', '2026-01-07', false, false],
      ['day-3', '2026-01-09', false, true],
      ['day-4', '2026-01-12', false, false],
      ['day-5', '2026-01-15', true, false],
      ['day-6', '2026-01-16', false, false],
    ]);
    expect(resolved[4]?.originalDate).toBe('2026-01-14');
  });

  it('keeps the moved date when the workout is then skipped', () => {
    const exceptions = [...phase.exceptions, { type: 'skipped' as const, occurrenceId: 'day-5' }];
    const day5 = resolveSchedule({ ...phase, exceptions }).find((o) => o.occurrenceId === 'day-5');
    expect(day5).toMatchObject({ date: '2026-01-15', moved: true, skipped: true });
  });

  it('numbers weeks from the start date', () => {
    expect(['2026-01-04', '2026-01-05', '2026-01-11', '2026-01-12', '2026-01-18', '2026-01-19'].map((d) => phaseWeekNumber(phase, d))).toEqual(
      [undefined, 1, 1, 2, 2, undefined],
    );
  });
});
