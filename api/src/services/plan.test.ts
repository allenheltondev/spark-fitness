import { EXERCISES_BY_ID, fixtures } from '@spark/domain';
import type { PhaseDraft } from '@spark/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import { OperationConflictError, RevisionConflictError, ValidationFailedError } from '../errors';
import type { TenantStore } from '../store/tenantStore';
import { getCalendar } from './calendar';
import { evaluatePhase } from './evaluation';
import {
  getPhase,
  getWorkout,
  getWorkoutsOn,
  listPhases,
  publishPhase,
  rescheduleWorkout,
  skipWorkout,
  substituteMovement,
  updateWorkouts,
} from './plan';
import { getSession } from './sessionReads';
import { abandonSession, completeSession } from './sessions';
import { at, BEFORE, createWorld, DAY_4, draftOf, MONDAY, op, publish, start } from './testing';

type World = Awaited<ReturnType<typeof createWorld>>;
let world: World;
let a: TenantStore;
let b: TenantStore;
beforeEach(async () => {
  world = await createWorld();
  ({ a, b } = world);
});

const coach = at(MONDAY, 'coach');
const athlete = at(MONDAY);
const ref = (occurrenceId: string) => ({ phaseId: 'phase-1', occurrenceId });
const issuesOf = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ValidationFailedError);
  return (error as ValidationFailedError).issues;
};
const codes = (issues: { code: string }[]) => issues.map(({ code }) => code);
/** The current phase as a coach would send it back. */
const reread = async (store: TenantStore): Promise<PhaseDraft> => {
  const { revision: _, updatedAt: __, ...draft } = await getPhase(store, 'phase-1');
  return draft;
};
const heavier = (draft: PhaseDraft) => {
  draft.workouts.find(({ id }) => id === 'workout-strength')!.blocks[0]!.movements[0]!.sets[3]!.load!.value = 205;
  return draft;
};
const topSquat = async (occurrenceId: string) =>
  (await getWorkout(a, ref(occurrenceId), coach.now)).workout.blocks[0]!.movements[0]!.sets[3]!.load!.value;

describe('publish', () => {
  it('stores what was published', async () => {
    const draft = draftOf();
    const result = await publish(a, draft);
    expect(result).toMatchObject({ phaseId: 'phase-1', revision: 1, issues: [] });
    expect(result.summary.added).toHaveLength(6);
    expect(await getPhase(a, 'phase-1')).toEqual({ ...draft, revision: 1, updatedAt: BEFORE.now.toISOString() });
    expect((await listPhases(a)).items).toMatchObject([{ id: 'phase-1', endDate: '2026-01-18', workoutCount: 6 }]);
    expect(await getWorkoutsOn(a, '2026-01-12', athlete.now)).toEqual([await getWorkout(a, DAY_4, athlete.now)]);
  });

  it('previews without writing', async () => {
    const before = await a.exportAll();
    const count = world.writes.length;
    const preview = await evaluatePhase(a, { payload: draftOf() }, BEFORE);
    expect(preview).toMatchObject({ valid: true, currentRevision: 0, issues: [] });
    expect((await publish(a)).summary).toEqual(preview.summary);

    await skipWorkout(a, ref('day-5'), op(1, {}), athlete);
    const again = await evaluatePhase(a, { expectedRevision: 2, payload: heavier(draftOf()) }, coach);
    expect(again.summary).toMatchObject({ updated: [{ id: 'day-4', changed: ['workout'] }, { id: 'day-6', changed: ['workout'] }] });
    expect(codes((await evaluatePhase(a, { expectedRevision: 1, payload: draftOf() }, coach)).issues)).toContain('stale_revision');
    // Only the publish and the skip wrote anything.
    expect(world.writes).toHaveLength(count + 2);
    expect(before.records).toHaveLength(1);
  });

  it('refuses an invalid plan with paths and writes nothing', async () => {
    const draft = draftOf();
    draft.workouts[1]!.blocks[0]!.movements[0]!.sets[2]!.exercise = 'bench.flat.barbell';
    draft.schedule[0]!.workoutId = 'nope';
    const issues = await issuesOf(publish(a, draft));
    expect(issues.map(({ path }) => path)).toEqual(['workouts[1].blocks[0].movements[0].sets[2].exercise', 'schedule[0].workoutId']);
    expect(issues.every(({ remediation }) => remediation !== '')).toBe(true);
    const preview = await evaluatePhase(a, { payload: draft }, BEFORE);
    expect(preview).toEqual({ valid: false, currentRevision: 0, issues, summary: null, diagnostics: null, diagnosticsOmitted: 0 });
    expect((await evaluatePhase(a, { payload: { id: 'a#b' } }, BEFORE)).valid).toBe(false);
    expect((await a.exportAll()).records).toHaveLength(1);
  });

  it('refuses unused workouts and publishes too large to commit at once', async () => {
    const unused = draftOf();
    unused.schedule = unused.schedule.filter(({ workoutId }) => workoutId === 'workout-strength');
    expect(codes(await issuesOf(publish(a, unused)))).toEqual(['unused_workout']);
    const schedule = Array.from({ length: 99 }, (_, i) => ({ id: `d${i}`, workoutId: 'workout-strength', date: '2026-01-05' }));
    const long = draftOf(undefined, { schedule, workouts: [fixtures.buildStrengthWorkout()] });
    expect(codes(await issuesOf(publish(a, long)))).toEqual(['too_many_changes']);
    long.schedule.pop();
    expect((await publish(a, long)).summary.added).toHaveLength(98);
    expect((await getPhase(a, 'phase-1')).schedule).toHaveLength(98);
  });

  it('warns when another phase covers the same dates', async () => {
    await publish(a);
    expect((await publish(a, draftOf(undefined, { id: 'phase-2' }))).issues).toMatchObject([{ code: 'phase_overlap', severity: 'warning' }]);
    expect(await getWorkoutsOn(a, '2026-01-12', athlete.now)).toHaveLength(2);
  });

  it('lets exactly one of two concurrent publishers win', async () => {
    await publish(a);
    const attempts = ['Plan X', 'Plan Y'].map((name) => publish(a, draftOf(undefined, { name }), 1, coach));
    const results = await Promise.allSettled(attempts);
    const lost = results.find((result) => result.status === 'rejected');
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(lost?.reason).toBeInstanceOf(RevisionConflictError);
    expect(lost?.reason).toHaveProperty('currentRevision', 2);
    const winner = results[0]!.status === 'fulfilled' ? 'Plan X' : 'Plan Y';
    expect(await getPhase(a, 'phase-1')).toMatchObject({ name: winner, revision: 2 });
  });

  it('refuses a stale publish and replays a repeated one', async () => {
    const first = op(0, draftOf());
    const result = await publishPhase(a, first, BEFORE);
    expect(await publishPhase(a, first, coach)).toEqual(result);
    await expect(publishPhase(a, { ...first, payload: draftOf(undefined, { name: 'Other' }) }, BEFORE)).rejects.toBeInstanceOf(
      OperationConflictError,
    );
    await publish(a, draftOf(), 1);
    await expect(publish(a, draftOf(undefined, { name: 'Stale' }), 1)).rejects.toHaveProperty('currentRevision', 2);
    await expect(publish(a, draftOf(), 0)).rejects.toHaveProperty('currentRevision', 2);
    expect((await getPhase(a, 'phase-1')).name).toBe(draftOf().name);
  });

  it('leaves nothing behind when the commit is interrupted, and succeeds on retry', async () => {
    const mutation = op(0, draftOf());
    world.failNextWrite();
    await expect(publishPhase(a, mutation, BEFORE)).rejects.toThrow('connection lost');
    expect((await a.exportAll()).records).toHaveLength(1);
    expect((await publishPhase(a, mutation, BEFORE)).revision).toBe(1);
  });
});

describe('republish', () => {
  beforeEach(() => publish(a));

  it('keeps started sessions, past days and the athlete’s changes', async () => {
    const session = await start(a);
    await skipWorkout(a, ref('day-6'), op(1, { reason: 'Travel' }), athlete);
    await rescheduleWorkout(a, ref('day-5'), op(2, { toDate: '2026-01-15' }), athlete);

    const draft = heavier(draftOf());
    draft.schedule[3]!.date = '2026-01-13';
    draft.schedule[4]!.date = '2026-01-17';
    const { summary, issues } = await publish(a, draft, 3, coach);
    expect(summary.preserved).toEqual([
      { id: 'day-1', date: '2026-01-05', reason: 'past' },
      { id: 'day-2', date: '2026-01-07', reason: 'past' },
      { id: 'day-3', date: '2026-01-09', reason: 'past' },
      { id: 'day-4', date: '2026-01-12', reason: 'started' },
    ]);
    expect(issues.map(({ path, code }) => [path, code])).toEqual([
      ['schedule[1]', 'past_day_kept'],
      ['schedule[3]', 'started_session_kept'],
      ['schedule[4]', 'athlete_change_kept'],
      ['schedule[5]', 'athlete_change_kept'],
    ]);
    expect(issues.every(({ severity }) => severity === 'warning')).toBe(true);

    expect(await topSquat('day-2')).toBe(195);
    expect(await topSquat('day-4')).toBe(195);
    expect(await topSquat('day-6')).toBe(205);
    expect((await getSession(a, 'session-1')).session).toEqual(session);
    expect(await getWorkout(a, ref('day-5'), athlete.now)).toMatchObject({ originalDate: '2026-01-17', date: '2026-01-15', moved: true });
    expect(await getWorkout(a, ref('day-6'), athlete.now)).toMatchObject({ status: 'skipped', exceptions: [{ reason: 'Travel', by: 'athlete' }] });
    // Sending the result straight back changes nothing and explains nothing.
    const again = await publish(a, await reread(a), 4, coach);
    expect(again).toMatchObject({ issues: [], summary: { added: [], updated: [], removed: [], unchanged: 2 } });
  });

  it('replaces the coach’s own changes', async () => {
    await rescheduleWorkout(a, ref('day-5'), op(1, { toDate: '2026-01-15' }), coach);
    expect((await publish(a, draftOf(), 2, coach)).summary.updated).toEqual([
      { id: 'day-5', date: '2026-01-14', changed: ['date', 'exceptions'] },
    ]);
  });

  it('records who made a change from the credentials, not the draft', async () => {
    const draft = draftOf(undefined, { exceptions: [{ type: 'skipped', occurrenceId: 'day-6', by: 'athlete' }] });
    await publish(a, draft, 1, coach);
    expect((await getPhase(a, 'phase-1')).exceptions).toMatchObject([{ occurrenceId: 'day-6', by: 'coach' }]);
  });

  it('removes only upcoming days nobody has touched', async () => {
    await start(a);
    await rescheduleWorkout(a, ref('day-5'), op(1, { toDate: '2026-01-15' }), athlete);
    const draft = draftOf(undefined, { schedule: [{ id: 'new', workoutId: 'workout-strength', date: '2026-01-16' }] });
    draft.workouts.shift();
    const { summary, issues } = await publish(a, draft, 2, coach);
    expect(summary).toMatchObject({ added: [{ id: 'new' }], removed: [{ id: 'day-6', date: '2026-01-16' }] });
    expect(codes(issues)).toEqual(['started_session_kept', 'athlete_change_kept']);
    const phase = await getPhase(a, 'phase-1');
    expect(phase.schedule.map(({ id }) => id).sort()).toEqual(['day-1', 'day-2', 'day-3', 'day-4', 'day-5', 'new']);
    expect(phase.workouts.map(({ id }) => id).sort()).toEqual(['workout-athletic', 'workout-strength']);
  });

  it('refuses dates that would leave kept days outside, or put upcoming ones in the past', async () => {
    const later = draftOf(undefined, {
      startDate: '2026-01-12',
      schedule: [{ id: 'day-6', workoutId: 'workout-strength', date: '2026-01-16' }],
      workouts: [fixtures.buildStrengthWorkout()],
      recoveryDays: [],
    });
    expect(codes(await issuesOf(publish(a, later, 1, coach)))).toContain('kept_day_outside_phase');
    const backdated = draftOf();
    backdated.schedule[5]!.date = '2026-01-06';
    expect((await issuesOf(publish(a, backdated, 1, coach))).filter(({ severity }) => severity === 'error')).toMatchObject([
      { path: 'schedule[5].date', code: 'past_date' },
    ]);
  });

  it('drops a substitution whose movement is gone, and says so', async () => {
    await substituteMovement(a, ref('day-6'), op(1, { movementId: 'bench', to: 'bench.flat.dumbbell' }), athlete);
    const draft = draftOf();
    const block = draft.workouts[1]!.blocks[1]!;
    block.movements[0]!.id = 'bench-new';
    const { issues } = await publish(a, draft, 2, coach);
    expect(codes(issues)).toContain('substitution_dropped');
    expect((await getPhase(a, 'phase-1')).exceptions).toEqual([]);
  });

  it('settles a race with a session start in favor of the session', async () => {
    const [published, session] = await Promise.all([publish(a, heavier(draftOf()), 1, coach), start(a)]);
    expect(published.revision).toBe(2);
    const day = await getWorkout(a, DAY_4, athlete.now);
    expect(day.session?.id).toBe('session-1');
    expect(day.workout).toEqual(session.prescription);
  });
});

describe('workout edits', () => {
  beforeEach(() => publish(a));

  const lighter = (id = 'workout-strength') => ({ ...fixtures.buildStrengthWorkout('lb', 0.8), id });

  it('changes named upcoming days only', async () => {
    const result = await updateWorkouts(
      a,
      'phase-1',
      op(1, { changes: [{ occurrenceId: 'day-6', workout: lighter('deload') }] }),
      coach,
    );
    expect(result).toMatchObject({ revision: 2, occurrenceIds: ['day-6'], issues: [] });
    expect((await getWorkout(a, ref('day-6'), coach.now)).workout).toEqual(lighter('deload'));
    expect(await topSquat('day-4')).toBe(195);
    const phase = await getPhase(a, 'phase-1');
    expect(phase.schedule.at(-1)!.workoutId).toBe('deload');
    expect(phase.benchmarks[0]!.target).toEqual({ workoutId: 'deload', targetId: 'squat-4' });
    expect((await publish(a, await reread(a), 2, coach)).summary).toMatchObject({ unchanged: 3, updated: [] });
  });

  it('keeps one meaning per workout ID', async () => {
    const one = [{ occurrenceId: 'day-6', workout: lighter() }];
    expect(await issuesOf(updateWorkouts(a, 'phase-1', op(1, { changes: one }), coach))).toMatchObject([
      { code: 'workout_id_in_use', path: 'payload.changes[0].workout.id' },
    ]);
    const both = [...one, { occurrenceId: 'day-4', workout: lighter() }];
    await updateWorkouts(a, 'phase-1', op(1, { changes: both }), coach);
    expect(await topSquat('day-4')).toBe(156);
    expect(await topSquat('day-2')).toBe(195);
  });

  it('refuses started, past, unknown and invalid changes', async () => {
    await start(a);
    const change = (occurrenceId: string, workout = lighter('x')) => ({ occurrenceId, workout });
    const changes = [change('day-4'), change('day-1'), change('nope')];
    expect(codes(await issuesOf(updateWorkouts(a, 'phase-1', op(1, { changes }), coach)))).toEqual([
      'session_started',
      'past_date',
      'unknown_occurrence',
    ]);
    const kilos = fixtures.buildAthleticWorkout('kg');
    expect(await issuesOf(updateWorkouts(a, 'phase-1', op(1, { changes: [change('day-6', { ...lighter('x'), equipment: [] })] }), coach))).toContainEqual(
      expect.objectContaining({ path: 'payload.changes[0].workout.blocks[0].movements[0].exercise', code: 'equipment_not_listed' }),
    );
    expect(codes(await issuesOf(updateWorkouts(a, 'phase-1', op(1, { changes: [change('day-6', { ...kilos, id: 'k' })] }), coach)))).toContain(
      'inconsistent_unit',
    );
    expect((await getPhase(a, 'phase-1')).revision).toBe(1);
  });

  it('moves one workout and nothing else', async () => {
    const before = await getPhase(a, 'phase-1');
    const history = await getCalendar(a, { from: '2026-01-05', to: '2026-01-12' }, athlete.now);
    const { workout } = await rescheduleWorkout(a, ref('day-5'), op(1, { toDate: '2026-01-13' }), athlete);
    expect(workout).toMatchObject({ date: '2026-01-13', originalDate: '2026-01-14', moved: true, phaseRevision: 2, status: 'planned' });
    const after = await getPhase(a, 'phase-1');
    expect(after.schedule).toEqual(before.schedule);
    expect(after.exceptions).toMatchObject([{ occurrenceId: 'day-5', type: 'moved', by: 'athlete' }]);
    expect(await getCalendar(a, { from: '2026-01-05', to: '2026-01-12' }, athlete.now)).toMatchObject({
      days: history.days.map((day) => ({ ...day, entries: day.entries.map((entry) => ({ ...entry, phaseRevision: 2 })) })),
    });
    const { days } = await getCalendar(a, { from: '2026-01-13', to: '2026-01-14' }, athlete.now);
    expect(days.map(({ status }) => status)).toEqual(['planned', 'moved']);
    expect(days[1]!.entries).toMatchObject([{ status: 'moved', date: '2026-01-13', originalDate: '2026-01-14' }]);
    // Back to the original date: no exception remains.
    await rescheduleWorkout(a, ref('day-5'), op(2, { toDate: '2026-01-14' }), athlete);
    expect((await getPhase(a, 'phase-1')).exceptions).toEqual([]);
  });

  it('refuses to move into the past or once started, and warns outside the phase', async () => {
    expect(codes(await issuesOf(rescheduleWorkout(a, ref('day-5'), op(1, { toDate: '2026-01-11' }), athlete)))).toEqual(['past_date']);
    expect((await rescheduleWorkout(a, ref('day-5'), op(1, { toDate: '2026-01-20' }), athlete)).issues).toMatchObject([
      { code: 'date_outside_phase', severity: 'warning' },
    ]);
    await start(a);
    expect(codes(await issuesOf(rescheduleWorkout(a, DAY_4, op(2, { toDate: '2026-01-13' }), athlete)))).toEqual(['session_started']);
    expect(codes(await issuesOf(skipWorkout(a, DAY_4, op(2, {}), athlete)))).toEqual(['session_started']);
  });

  it('plans a missed or abandoned workout again', async () => {
    const missed = await rescheduleWorkout(a, ref('day-2'), op(1, { toDate: '2026-01-13' }), athlete);
    expect(missed.workout.status).toBe('planned');
    const session = await start(a);
    await abandonSession(a, session.id, op(1, {}), athlete);
    expect((await getWorkout(a, DAY_4, athlete.now)).status).toBe('abandoned');
    const again = await rescheduleWorkout(a, DAY_4, op(2, { toDate: '2026-01-13' }), athlete);
    expect(again.workout).toMatchObject({ status: 'planned', session: null });
    expect((await getSession(a, session.id)).session.status).toBe('abandoned');
  });

  it('skips and restores', async () => {
    expect((await skipWorkout(a, ref('day-5'), op(1, {}), athlete)).workout.status).toBe('skipped');
    expect((await skipWorkout(a, ref('day-5'), op(2, { skipped: false }), athlete)).workout).toMatchObject({ status: 'planned', exceptions: [] });
  });

  it('substitutes on one day and keeps the original prescription', async () => {
    const load = { value: 45, unit: 'lb', basis: 'per-hand' } as const;
    const swap = { movementId: 'bench', to: 'bench.flat.dumbbell', load };
    const { workout, issues } = await substituteMovement(a, DAY_4, op(1, swap), athlete);
    expect(issues).toEqual([]);
    const bench = workout.workout.blocks[1]!.movements[0]!;
    expect(bench).toMatchObject({ exercise: 'bench.flat.dumbbell', substitutions: ['bench.flat.barbell'] });
    expect(bench.sets).toMatchObject([{ id: 'bench-1', load, reps: 5 }, { load }, { load }]);
    expect(await getPhase(a, 'phase-1')).toMatchObject({ workouts: draftOf().workouts, exceptions: [{ from: 'bench.flat.barbell' }] });
    expect((await getWorkout(a, ref('day-6'), athlete.now)).workout).toEqual(draftOf().workouts[1]);

    // Without a load the athlete chooses. The barbell weight never carries over.
    const open = await substituteMovement(a, DAY_4, op(2, { movementId: 'bench', to: 'push-up.standard.bodyweight' }), athlete);
    expect(open.workout.workout.blocks[1]!.movements[0]!.sets[0]).not.toHaveProperty('load');
    expect(codes(open.issues)).toEqual(['unlisted_substitution']);
    const restored = await substituteMovement(a, DAY_4, op(3, { movementId: 'bench', to: 'bench.flat.barbell' }), athlete);
    expect(restored.workout.workout).toEqual(draftOf().workouts[1]);
  });

  it('adds the equipment a substitute needs', async () => {
    const { workout } = await substituteMovement(a, DAY_4, op(1, { movementId: 'row', to: 'row.seated.cable' }), athlete);
    expect(workout.workout.equipment).toEqual(expect.arrayContaining([...EXERCISES_BY_ID.get('row.seated.cable')!.equipment]));
  });

  it('refuses a substitution that cannot stand in', async () => {
    const swap = (payload: { movementId: string; to: string; load?: { value: number; unit: 'lb'; basis: 'total' } }) =>
      issuesOf(substituteMovement(a, DAY_4, op(1, payload), athlete));
    expect(await swap({ movementId: 'nope', to: 'dip.parallel.bodyweight' })).toMatchObject([{ path: 'payload.movementId' }]);
    expect(await swap({ movementId: 'bench', to: 'row.steady.rower' })).toContainEqual(expect.objectContaining({ path: 'payload.to', code: 'unsupported_measure' }));
    expect(await swap({ movementId: 'bench', to: 'bench.imaginary.barbell' })).toMatchObject([{ path: 'payload.to', code: 'unknown_exercise' }]);
    const load = { value: 90, unit: 'lb', basis: 'total' } as const;
    expect(await swap({ movementId: 'bench', to: 'bench.flat.dumbbell', load })).toMatchObject([{ path: 'payload.load.basis' }]);
  });

  it('replays every edit once and refuses a stale or reused one', async () => {
    const edits = [
      (m: ReturnType<typeof op>) => rescheduleWorkout(a, ref('day-5'), { ...m, payload: { toDate: '2026-01-15' } }, athlete),
      (m: ReturnType<typeof op>) => skipWorkout(a, ref('day-5'), { ...m, payload: {} }, athlete),
      (m: ReturnType<typeof op>) => substituteMovement(a, ref('day-6'), { ...m, payload: { movementId: 'row', to: 'row.seated.cable' } }, athlete),
      (m: ReturnType<typeof op>) =>
        updateWorkouts(a, 'phase-1', { ...m, payload: { changes: [{ occurrenceId: 'day-6', workout: lighter('y') }] } }, coach),
    ];
    for (const [i, edit] of edits.entries()) {
      const mutation = op(i + 1, null);
      const first = await edit(mutation);
      expect(await edit(mutation)).toEqual(first);
      await expect(edit({ ...mutation, expectedRevision: 90 })).rejects.toBeInstanceOf(OperationConflictError);
      await expect(edit(op(i + 1, null))).rejects.toHaveProperty('currentRevision', i + 2);
      expect((await getPhase(a, 'phase-1')).revision).toBe(i + 2);
    }
  });

  it('lets one of two concurrent edits win', async () => {
    const results = await Promise.allSettled([
      rescheduleWorkout(a, ref('day-5'), op(1, { toDate: '2026-01-15' }), athlete),
      rescheduleWorkout(a, ref('day-6'), op(1, { toDate: '2026-01-17' }), coach),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await getPhase(a, 'phase-1')).exceptions).toHaveLength(1);
  });
});

describe('isolation', () => {
  it('keeps plans with the same IDs apart', async () => {
    await publish(a);
    await publish(b, draftOf(fixtures.ATHLETE_BOREALIS));
    const before = await getPhase(b, 'phase-1');
    await rescheduleWorkout(a, DAY_4, op(1, { toDate: '2026-01-13' }), athlete);
    await completeSession(a, (await start(a)).id, op(1, {}), athlete);
    expect(await getPhase(b, 'phase-1')).toEqual(before);
    expect(await getWorkout(b, DAY_4, athlete.now)).toMatchObject({ date: '2026-01-12', status: 'planned', phaseName: before.name });
    expect(JSON.stringify(await getCalendar(b, { from: '2026-01-05', to: '2026-01-18' }, athlete.now))).not.toContain('aurora');
  });

  it('answers not found for another athlete’s plan', async () => {
    await publish(a);
    for (const read of [getPhase(b, 'phase-1'), getWorkout(b, DAY_4, athlete.now), skipWorkout(b, DAY_4, op(1, {}), athlete)]) {
      await expect(read).rejects.toHaveProperty('code', 'not_found');
    }
    expect((await listPhases(b)).items).toEqual([]);
  });
});
