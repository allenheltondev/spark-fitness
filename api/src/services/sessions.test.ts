import { fixtures, flattenWorkout, resolveEffectiveResults } from '@spark/domain';
import type { Session, ValidationIssue } from '@spark/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import { OperationConflictError, ValidationFailedError } from '../errors';
import type { TenantStore } from '../store/tenantStore';
import { createStubbedDynamoTable } from '../store/testing';
import { getCalendar } from './calendar';
import { getPhase, getWorkout, publishPhase, skipWorkout, substituteMovement, updateWorkouts } from './plan';
import {
  getExerciseHistory,
  getSession,
  getSessionComparables,
  getSessionRecords,
  getWorkoutComparables,
  getWorkoutExceptions,
  listSessions,
  loadSessionRecords,
} from './sessionReads';
import {
  abandonSession,
  annotateSession,
  completeSession,
  correctSetResult,
  logSetResult,
  pauseSession,
  resumeSession,
  saveExecutionState,
  skipSet,
  startSession,
  undoSetResult,
} from './sessions';
import { at, createWorld, DAY_4, draftOf, MONDAY, op, publish, start } from './testing';

let world: Awaited<ReturnType<typeof createWorld>>;
let a: TenantStore;
let b: TenantStore;
beforeEach(async () => {
  world = await createWorld();
  ({ a, b } = world);
  await publish(a);
});

const ctx = at(MONDAY);
const later = (minutes: number) => at(new Date(Date.parse(MONDAY) + minutes * 60_000).toISOString());
const S = 'session-1';
const failure = async (promise: Promise<unknown>) => {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  return error as Error & { code: string; currentRevision?: number; issues: ValidationIssue[] };
};
const code = async (promise: Promise<unknown>) => {
  const error = await failure(promise);
  return error instanceof ValidationFailedError ? error.issues[0]!.code : error.code;
};

describe('start', () => {
  it('snapshots the prescription for good', async () => {
    const session = await start(a);
    expect(session).toMatchObject({ status: 'active', localDate: '2026-01-12', source: { phaseRevision: 1, occurrenceId: 'day-4' } });
    const draft = draftOf(undefined, { name: 'Rewritten' });
    draft.workouts[1] = { ...fixtures.buildStrengthWorkout('lb', 0.5), name: 'Rewritten' };
    await publish(a, draft, 1, at(MONDAY, 'coach'));
    expect((await getSession(a, S)).session.prescription).toEqual(draftOf().workouts[1]);
    await logSetResult(a, S, 'bench-1', op(0, {}), ctx);
    expect((await getSession(a, S)).results).toMatchObject([{ load: { value: 100 }, reps: 5 }]);
  });

  it('snapshots substitutions and remembers them', async () => {
    await substituteMovement(a, DAY_4, op(1, { movementId: 'bench', to: 'bench.flat.dumbbell' }), ctx);
    const session = await start(a);
    expect(session.prescription.blocks[1]!.movements[0]!.exercise).toBe('bench.flat.dumbbell');
    expect((await getWorkoutExceptions(a, S)).planChanges).toMatchObject([{ from: 'bench.flat.barbell', to: 'bench.flat.dumbbell' }]);
  });

  it('returns the same session for a retry, a second device and a race', async () => {
    const mutation = op(0, { sessionId: S, ...DAY_4 });
    const first = await startSession(a, mutation, ctx);
    expect(first.created).toBe(true);
    expect(await startSession(a, mutation, later(5))).toEqual(first);
    const second = await startSession(a, op(0, { sessionId: 'session-2', ...DAY_4 }), later(5));
    expect(second).toEqual({ session: first.session, created: false });
    expect(await code(startSession(a, op(0, { sessionId: S, ...DAY_4 }), ctx))).toBe('revision_conflict');

    const day6 = { phaseId: 'phase-1', occurrenceId: 'day-6' };
    const race = await Promise.all(['x', 'y'].map((sessionId) => startSession(a, op(0, { sessionId, ...day6 }), ctx)));
    expect(race[0]!.session.id).toBe(race[1]!.session.id);
    expect(race.map(({ created }) => created).sort()).toEqual([false, true]);
  });

  it('refuses a finished workout and restarts one that was left', async () => {
    await start(a);
    await abandonSession(a, S, op(1, {}), ctx);
    expect(await start(a, MONDAY, 'day-4', 'session-2')).toMatchObject({ id: 'session-2', status: 'active' });
    await completeSession(a, 'session-2', op(1, {}), later(10));
    expect(await code(start(a, MONDAY, 'day-4', 'session-3'))).toBe('already_finished');
  });

  it('keeps training that began offline, even if the plan has changed since', async () => {
    const seen = (await getWorkout(a, { phaseId: 'phase-1', occurrenceId: 'day-6' }, ctx.now)).workout;
    const draft = draftOf();
    draft.schedule.pop();
    await publish(a, { ...draft, benchmarks: [] }, 1, at(MONDAY, 'coach'));
    const payload = { sessionId: 'offline', phaseId: 'phase-1', occurrenceId: 'day-6', at: '2026-01-12T14:00:00.000Z' };
    expect(await code(startSession(a, op(0, payload), ctx))).toBe('not_found');
    const snapshot = { phaseRevision: 1, prescription: seen };
    const { session } = await startSession(a, op(0, { ...payload, snapshot }), ctx);
    expect(session).toMatchObject({ startedAt: payload.at, prescription: seen, source: { phaseRevision: 1 } });
    await completeSession(a, 'offline', op(1, {}), ctx);
  });

  it('shows a day as it was trained when the coach changed it before an offline start arrived', async () => {
    const seen = (await getWorkout(a, DAY_4, ctx.now)).workout;
    const revised = { ...fixtures.buildStrengthWorkout('lb', 0.5), id: 'revised', name: 'Revised' };
    await updateWorkouts(a, 'phase-1', op(1, { changes: [{ occurrenceId: 'day-4', workout: revised }] }), at(MONDAY, 'coach'));
    const begin = (sessionId: string) =>
      startSession(a, op(0, { sessionId, ...DAY_4, snapshot: { phaseRevision: 1, prescription: seen } }), ctx);

    // The plan keeps the coach's version, and a workout that was left follows it again.
    await begin('left');
    expect((await getWorkout(a, DAY_4, ctx.now)).workout).toEqual(seen);
    await abandonSession(a, 'left', op(1, {}), ctx);
    expect((await getWorkout(a, DAY_4, ctx.now)).workout).toEqual(revised);

    await begin(S);
    await completeSession(a, S, op(1, {}), later(10));
    expect(await getWorkout(a, DAY_4, ctx.now)).toMatchObject({ status: 'finished', workout: seen });
    const { days } = await getCalendar(a, { from: '2026-01-12', to: '2026-01-12' }, ctx.now);
    expect(days[0]!.entries).toMatchObject([{ occurrenceId: 'day-4', workoutId: seen.id, workoutName: seen.name }]);
    expect((await getPhase(a, 'phase-1')).workouts).toContainEqual(revised);
  });

  it('accepts a slightly fast clock but not the future', async () => {
    const attempt = (sessionId: string, time: string) => startSession(a, op(0, { sessionId, ...DAY_4, at: time }), ctx);
    expect(await code(attempt('far', '2026-01-12T16:00:00.000Z'))).toBe('future_time');
    expect((await attempt('near', '2026-01-12T15:01:00.000Z')).session.startedAt).toBe(MONDAY);
  });
});

describe('sets', () => {
  beforeEach(() => start(a));

  it('logs five, corrects to four, and keeps both observations', async () => {
    const logged = await logSetResult(a, S, 'bench-1', op(0, {}), ctx);
    expect(logged).toMatchObject({ revision: 1, status: 'completed', reps: 5, load: { value: 100, unit: 'lb' } });
    expect(logged).not.toHaveProperty('effort');
    const corrected = await correctSetResult(a, S, 'bench-1', op(1, { actual: { reps: 4 } }), later(2));
    expect(corrected).toEqual({ ...logged, revision: 2, reps: 4, recordedAt: later(2).now.toISOString() });

    const view = await getSession(a, S, { revisions: true });
    expect(view.results).toEqual([corrected]);
    expect(view.revisions).toEqual([logged, corrected]);
    expect(view.setRevisions).toEqual({ 'bench-1': 2 });
    const { exceptions, unloggedTargetIds } = await getWorkoutExceptions(a, S);
    expect(exceptions).toHaveLength(1);
    expect(exceptions[0]).toMatchObject({ target: { reps: 5 }, result: { reps: 4 }, differences: [{ kind: 'reps', planned: 5, actual: 4, delta: -1 }] });
    expect(unloggedTargetIds).toHaveLength(flattenWorkout(view.session.prescription).length - 1);
    expect((await getExerciseHistory(a, 'bench.flat.barbell')).items).toEqual([corrected]);
    // What analytics reads resolves to the same single result.
    const [record] = await loadSessionRecords(a);
    expect(record!.results).toHaveLength(2);
    expect([...resolveEffectiveResults(record!.results).values()]).toEqual([corrected]);
  });

  it('records zero, extra, lighter, partial and substituted work as given', async () => {
    const log = (targetId: string, actual: object) => logSetResult(a, S, targetId, op(0, { actual }), ctx);
    expect(await log('squat-2', { reps: 0 })).toMatchObject({ status: 'completed', reps: 0, load: { value: 155 } });
    expect(await log('squat-3', { reps: 7, effort: 'hard', flags: ['form-breakdown'], feedback: 'Knees' })).toMatchObject({ reps: 7, effort: 'hard' });
    expect(await log('squat-4', { status: 'partial', load: { value: 185, unit: 'lb', basis: 'total' } })).toMatchObject({ status: 'partial', load: { value: 185 } });
    const swapped = await log('bench-1', { exercise: 'bench.flat.dumbbell' });
    expect(swapped).toMatchObject({ exercise: 'bench.flat.dumbbell', reps: 5 });
    expect(swapped).not.toHaveProperty('load');
    expect((await getExerciseHistory(a, 'bench.flat.barbell')).items).toEqual([]);
    expect((await getExerciseHistory(a, 'bench.flat.dumbbell')).items).toHaveLength(1);
    // Correcting the movement moves the entry to the right history, and null clears a field.
    const load = { value: 95, unit: 'lb', basis: 'total' } as const;
    await correctSetResult(a, S, 'bench-1', op(1, { actual: { exercise: 'bench.flat.barbell', load } }), ctx);
    expect((await getExerciseHistory(a, 'bench.flat.dumbbell')).items).toEqual([]);
    expect((await getExerciseHistory(a, 'bench.flat.barbell')).items).toMatchObject([{ revision: 2, load }]);
    expect(await correctSetResult(a, S, 'squat-3', op(1, { actual: { effort: null, feedback: null } }), ctx)).not.toHaveProperty('effort');
  });

  it('names the field that makes a result invalid', async () => {
    const attempt = async (actual: object) => (await failure(logSetResult(a, S, 'bench-1', op(0, { actual }), ctx))).issues[0]!.path;
    expect(await attempt({ load: { value: 40, unit: 'lb', basis: 'per-hand' } })).toBe('payload.actual.load.basis');
    expect(await attempt({ exercise: 'bench.imaginary.barbell' })).toBe('payload.actual.exercise');
    expect(await attempt({ reps: null })).toBe('payload.actual');
    expect(await code(logSetResult(a, S, 'nope', op(0, {}), ctx))).toBe('not_found');
    expect((await getSession(a, S)).results).toEqual([]);
  });

  it('undoes, relogs and skips', async () => {
    await logSetResult(a, S, 'bench-1', op(0, { actual: { reps: 6 } }), ctx);
    expect(await undoSetResult(a, S, 'bench-1', op(1, {}), ctx)).toMatchObject({ revision: 2, status: 'voided' });
    expect(await undoSetResult(a, S, 'bench-1', op(2, {}), ctx)).toMatchObject({ revision: 2 });
    expect(await getSession(a, S)).toMatchObject({ results: [], setRevisions: { 'bench-1': 2 } });
    expect((await getExerciseHistory(a, 'bench.flat.barbell')).items).toEqual([]);
    expect(await logSetResult(a, S, 'bench-1', op(2, {}), ctx)).toMatchObject({ revision: 3, reps: 5 });
    expect(await skipSet(a, S, 'bench-1', op(3, { reason: 'Shoulder' }), ctx)).toMatchObject({ revision: 4, status: 'skipped' });
    expect((await getWorkoutExceptions(a, S)).exceptions).toMatchObject([{ differences: [{ kind: 'skipped' }] }]);
    expect(await correctSetResult(a, S, 'bench-1', op(4, { actual: { reps: 3 } }), ctx)).toMatchObject({ revision: 5, reps: 3, status: 'completed' });
    expect(await code(undoSetResult(a, S, 'bench-2', op(0, {}), ctx))).toBe('not_found');
  });

  it('surfaces a stale revision without overwriting', async () => {
    await logSetResult(a, S, 'bench-1', op(0, {}), ctx);
    const race = await Promise.allSettled([4, 3].map((reps) => correctSetResult(a, S, 'bench-1', op(1, { actual: { reps } }), ctx)));
    const lost = race.find((result) => result.status === 'rejected');
    expect(race.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(lost?.reason).toHaveProperty('currentRevision', 2);
    expect((await failure(logSetResult(a, S, 'bench-1', op(0, {}), ctx))).currentRevision).toBe(2);
    expect((await getSession(a, S, { revisions: true })).revisions).toHaveLength(2);
  });

  it('accepts sets in any order, and late ones after the finish', async () => {
    await completeSession(a, S, op(1, {}), later(60));
    await Promise.all(['row-2', 'bench-2', 'squat-1'].map((id) => logSetResult(a, S, id, op(0, { at: MONDAY }), later(61))));
    expect((await getSession(a, S)).results).toHaveLength(3);
    expect((await getSession(a, S)).session.revision).toBe(2);
  });

  it('writes a set completely or not at all', async () => {
    const mutation = op(0, {});
    world.failNextWrite();
    await expect(logSetResult(a, S, 'bench-1', mutation, ctx)).rejects.toThrow('connection lost');
    expect(await getSession(a, S, { revisions: true })).toMatchObject({ results: [], revisions: [], setRevisions: {} });
    await logSetResult(a, S, 'bench-1', mutation, ctx);
    expect((await getSession(a, S)).results).toHaveLength(1);
  });
});

describe('session state', () => {
  beforeEach(() => start(a));
  const position = { blockId: 'bench-block', round: 1, movementId: 'bench', targetId: 'bench-1' };
  const timer = { state: 'running', kind: 'rest', durationSeconds: 120, deadline: '2026-01-12T15:12:00.000Z' } as const;

  it('restores the cursor and timer exactly, and credits nothing', async () => {
    await saveExecutionState(a, S, op(0, { state: { stage: 'working', position } }), later(5));
    await saveExecutionState(a, S, op(1, { state: { stage: 'resting', position, timer } }), later(10));
    const paused = { state: 'paused', kind: 'rest', durationSeconds: 120, remainingMs: 61_500 } as const;
    const saved = await saveExecutionState(a, S, op(2, { state: { stage: 'resting', position, timer: paused } }), later(11));
    expect(saved).toMatchObject({ revision: 3, timer: paused, blockStarts: [{ blockId: 'bench-block', startedAt: later(5).now.toISOString() }] });
    expect(await getSession(a, S)).toMatchObject({ execution: saved, results: [] });
    await saveExecutionState(a, S, op(3, { state: { stage: 'finished' } }), later(12));
    expect(await getSession(a, S)).toMatchObject({ session: { status: 'active' }, results: [] });

    expect((await failure(saveExecutionState(a, S, op(1, { state: { stage: 'finished' } }), ctx))).currentRevision).toBe(4);
    const lost = { ...position, round: 2 };
    expect(await code(saveExecutionState(a, S, op(4, { state: { stage: 'working', position: lost } }), ctx))).toBe('unknown_position');
    const ended = await completeSession(a, S, op(1, {}), later(30));
    expect(ended.blockStarts).toEqual(saved.blockStarts);
    expect(await code(saveExecutionState(a, S, op(4, { state: { stage: 'finished' } }), later(31)))).toBe('session_ended');
  });

  it('finishes once', async () => {
    const first = await completeSession(a, S, op(1, { mood: { change: 'better' } }), later(45));
    expect(first).toMatchObject({ revision: 2, status: 'completed', endedAt: later(45).now.toISOString(), mood: { change: 'better' } });
    for (const revision of [1, 2]) expect(await completeSession(a, S, op(revision, {}), later(90))).toEqual(first);
    expect(await code(abandonSession(a, S, op(2, {}), later(90)))).toBe('session_ended');
    expect((await getWorkout(a, DAY_4, ctx.now)).status).toBe('finished');
  });

  it('pauses, resumes and closes an open pause at the end', async () => {
    const paused = await pauseSession(a, S, op(1, {}), later(5));
    expect(await pauseSession(a, S, op(2, {}), later(6))).toEqual(paused);
    expect(await code(resumeSession(a, S, op(2, { at: later(4).now.toISOString() }), later(7)))).toBe('out_of_order');
    await resumeSession(a, S, op(2, {}), later(7));
    await pauseSession(a, S, op(3, {}), later(20));
    const ended = await completeSession(a, S, op(4, {}), later(30));
    expect(ended.pauses).toEqual([
      { startedAt: later(5).now.toISOString(), endedAt: later(7).now.toISOString() },
      { startedAt: later(20).now.toISOString(), endedAt: later(30).now.toISOString() },
    ]);
    expect(await code(pauseSession(a, S, op(5, {}), later(31)))).toBe('session_ended');
  });

  it('keeps notes for those allowed to see them', async () => {
    await annotateSession(a, S, op(1, { readiness: { level: 4 }, mood: { before: 3 }, notes: 'Slept badly' }));
    await logSetResult(a, S, 'bench-1', op(0, { actual: { feedback: 'Shoulder twinge' } }), ctx);
    const open = JSON.stringify([await getSession(a, S, { revisions: true }), await getWorkoutExceptions(a, S), await getExerciseHistory(a, 'bench.flat.barbell')]);
    for (const secret of ['Slept', 'twinge', 'readiness', 'mood']) expect(open).not.toContain(secret);
    expect(await getSession(a, S, { sensitive: true })).toMatchObject({ session: { notes: 'Slept badly' }, results: [{ feedback: 'Shoulder twinge' }] });
    expect(await annotateSession(a, S, op(2, { mood: null }))).not.toHaveProperty('mood.before');
  });

  it('replays every mutation once and refuses a reused operation', async () => {
    type M = ReturnType<typeof op>;
    const actual = { reps: 4 };
    const steps: ((m: M, now: ReturnType<typeof at>) => Promise<unknown>)[] = [
      (m, c) => logSetResult(a, S, 'bench-1', { ...m, expectedRevision: 0, payload: {} }, c),
      (m, c) => correctSetResult(a, S, 'bench-1', { ...m, expectedRevision: 1, payload: { actual } }, c),
      (m, c) => undoSetResult(a, S, 'bench-1', { ...m, expectedRevision: 2, payload: {} }, c),
      (m, c) => skipSet(a, S, 'bench-1', { ...m, expectedRevision: 3, payload: {} }, c),
      (m, c) => saveExecutionState(a, S, { ...m, expectedRevision: 0, payload: { state: { stage: 'finished' } } }, c),
      (m, c) => pauseSession(a, S, { ...m, expectedRevision: 1, payload: {} }, c),
      (m, c) => resumeSession(a, S, { ...m, expectedRevision: 2, payload: {} }, c),
      (m) => annotateSession(a, S, { ...m, expectedRevision: 3, payload: { notes: 'Fine' } }),
      (m, c) => completeSession(a, S, { ...m, expectedRevision: 4, payload: {} }, c),
    ];
    for (const step of steps) {
      const mutation = op(0, null);
      const [first, twin] = await Promise.all([step(mutation, later(1)), step(mutation, later(1))]);
      expect(twin).toEqual(first);
      const records = (await a.exportAll()).records;
      expect(await step(mutation, later(9))).toEqual(first);
      expect((await a.exportAll()).records).toEqual(records);
      await expect(skipSet(a, S, 'row-1', { ...mutation, payload: { reason: 'other' } }, ctx)).rejects.toBeInstanceOf(OperationConflictError);
    }
  });
});

describe('reads', () => {
  const benchOn = async (day: string, now: string, weight: number): Promise<Session> => {
    const session = await start(a, now, day, `on-${day}`);
    const load = { value: weight, unit: 'lb', basis: 'total' } as const;
    await logSetResult(a, session.id, 'bench-1', op(0, { actual: { load } }), at(now));
    return completeSession(a, session.id, op(1, {}), at(now));
  };

  it('finds the last comparable set and new records, and revokes one after a correction', async () => {
    await benchOn('day-2', '2026-01-07T15:00:00.000Z', 95);
    await benchOn('day-4', MONDAY, 105);
    const { sets } = await getSessionComparables(a, { sessionId: 'on-day-4', targetId: 'bench-1' }, ctx.now);
    expect(sets).toMatchObject([{ comparable: { status: 'available', value: { sessionId: 'on-day-2', performance: { reps: 5 } } } }]);
    const ahead = await getWorkoutComparables(a, { phaseId: 'phase-1', occurrenceId: 'day-6', targetId: 'bench-1' }, ctx.now);
    expect(ahead.sets).toMatchObject([{ comparable: { value: { sessionId: 'on-day-4' } } }]);
    expect((await getSessionComparables(a, { sessionId: 'on-day-4' }, ctx.now)).sets).toHaveLength(14);

    const { records } = await getSessionRecords(a, 'on-day-4', ctx.now);
    expect(records.map(({ category }) => category)).toContain('heaviest-load');
    await correctSetResult(a, 'on-day-4', 'bench-1', op(1, { actual: { load: { value: 90, unit: 'lb', basis: 'total' } } }), later(1));
    expect((await getSessionRecords(a, 'on-day-4', later(2).now)).records).toEqual([]);
  });

  it('pages sessions by time with the athlete’s own cursors', async () => {
    await publish(b, draftOf(fixtures.ATHLETE_BOREALIS));
    for (const [day, date] of [['day-1', '05'], ['day-2', '07'], ['day-4', '12']] as const) {
      await start(a, `2026-01-${date}T15:00:00.000Z`, day, `z-${day}`);
    }
    const first = await listSessions(a, { limit: 2, descending: true });
    expect(first.items.map(({ id }) => id)).toEqual(['z-day-4', 'z-day-2']);
    const rest = await listSessions(a, { limit: 2, descending: true, cursor: first.nextCursor! });
    expect(rest).toEqual({ items: [expect.objectContaining({ id: 'z-day-1' })] });
    expect(await code(listSessions(b, { limit: 2, descending: true, cursor: first.nextCursor! }))).toBe('cursor');
  });
});

it('keeps athletes with the same IDs apart in every read and write', async () => {
  await publish(b, draftOf(fixtures.ATHLETE_BOREALIS));
  await start(a);
  await logSetResult(a, S, 'bench-1', op(0, { actual: { reps: 4 } }), ctx);
  expect(await listSessions(b)).toEqual({ items: [] });
  expect((await getExerciseHistory(b, 'bench.flat.barbell')).items).toEqual([]);
  expect(await loadSessionRecords(b)).toEqual([]);
  for (const attempt of [
    getSession(b, S),
    getWorkoutExceptions(b, S),
    getSessionRecords(b, S, ctx.now),
    getSessionComparables(b, { sessionId: S }, ctx.now),
    logSetResult(b, S, 'bench-1', op(0, {}), ctx),
    correctSetResult(b, S, 'bench-1', op(1, { actual: { reps: 9 } }), ctx),
    completeSession(b, S, op(1, {}), ctx),
  ]) {
    expect(await code(attempt)).toBe('not_found');
  }
  await start(b);
  await logSetResult(b, S, 'bench-1', op(0, {}), ctx);
  await completeSession(b, S, op(1, {}), ctx);
  expect(await getSession(a, S)).toMatchObject({ session: { status: 'active' }, results: [{ reps: 4, load: { unit: 'lb' } }] });
  expect(await getSession(b, S)).toMatchObject({ session: { status: 'completed' }, results: [{ reps: 5, load: { unit: 'kg' } }] });
  expect((await getWorkoutExceptions(b, S)).exceptions).toEqual([]);
});

it('runs the same operations on the DynamoDB table', async () => {
  const { a: store } = await createWorld(createStubbedDynamoTable());
  const mutation = op(0, draftOf());
  await publishPhase(store, mutation, at('2026-01-04T18:00:00.000Z', 'coach'));
  await skipWorkout(store, { phaseId: 'phase-1', occurrenceId: 'day-6' }, op(1, {}), ctx);
  await start(store);
  await logSetResult(store, S, 'bench-1', op(0, {}), ctx);
  await correctSetResult(store, S, 'bench-1', op(1, { actual: { reps: 4 } }), ctx);
  await completeSession(store, S, op(1, {}), ctx);
  expect((await getWorkoutExceptions(store, S)).exceptions).toHaveLength(1);
  expect((await getExerciseHistory(store, 'bench.flat.barbell')).items).toHaveLength(1);
  const { days } = await getCalendar(store, { from: '2026-01-12', to: '2026-01-16' }, ctx.now);
  expect(days.map(({ status }) => status)).toEqual(['finished', 'rest', 'planned', 'rest', 'skipped']);
});
