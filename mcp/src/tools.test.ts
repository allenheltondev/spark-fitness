import { exerciseAnalytics, exerciseHistory, listRecords, progressSummary } from '@spark/analytics';
import {
  annotateSession,
  correctSetResult,
  loadAnalyticsInput,
  loadProgressQuery,
  logBodyMetric,
  logSetResult,
  PRIVATE_BODY_WEIGHT,
  rescheduleWorkout,
  seedDemo,
  skipWorkout,
  startSession,
} from '@spark/api';
import type { Phase, PhaseDraft, PlannedWorkout, SetResult, WorkoutExceptions } from '@spark/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AURORA, BOREALIS, createWorld, draftOf, MONDAY, mutation, plan, read, sensitive, SUNDAY, write, type World } from './testing';

let world: World;
beforeEach(async () => {
  world = await createWorld();
});
afterEach(() => world.close());

const strip = ({ revision: _, updatedAt: __, ...draft }: Phase): PhaseDraft => draft;
const DAY_4 = { phaseId: 'phase-1', occurrenceId: 'day-4' };

async function startDay4(subject = AURORA.subject) {
  world.state.now = new Date(MONDAY);
  const app = await world.app(subject);
  await startSession(app.store, mutation(0, { sessionId: 'session-1', ...DAY_4 }), app.ctx());
  return app;
}

/** Both athletes in the middle of the demo phase, under the same record IDs. */
async function seedBoth() {
  await world.close();
  world = await createWorld(MONDAY);
  world.state.now = new Date(MONDAY);
  for (const athlete of [AURORA, BOREALIS]) {
    // The world already stored a profile, so remove it for the seed to create.
    const item = (await world.table.get({ pk: `USER#${athlete.subject}`, sk: 'PROFILE' }))!;
    await world.table.write([{ type: 'delete', key: item, condition: { state: 'revision', revision: 1 } }]);
    await seedDemo((await world.app(athlete.subject)).store, athlete, world.state.now);
  }
}

describe('publishing', () => {
  it('previews without writing, publishes, and reads back exactly what was sent', async () => {
    const { call } = await world.connect(AURORA.subject);
    const draft = draftOf();
    const before = world.state.writes;
    const preview = await call('evaluate_workout', { phase: draft, expectedRevision: 0 });
    expect(preview.data).toMatchObject({ valid: true, currentRevision: 0, summary: { added: { length: 6 } } });
    expect(world.state.writes).toBe(before);
    expect((await call('get_phase', { phaseId: 'phase-1' })).error?.code).toBe('not_found');

    const published = await call('publish_phase', { phase: draft, ...write(0) });
    expect(published.data).toMatchObject({ phaseId: 'phase-1', revision: 1 });
    const { phase } = (await call('get_phase', { phaseId: 'phase-1' })).data as { phase: Phase };
    expect(strip(phase)).toEqual(draft);
    // Round trip: what was read is a valid draft that changes nothing.
    const again = await call('evaluate_workout', { phase: strip(phase), expectedRevision: phase.revision });
    expect(again.data).toMatchObject({ valid: true, issues: [], summary: { added: [], updated: [], removed: [], unchanged: 6 } });
  });

  it('returns structured issues with paths for an invalid draft, in the preview and on publish', async () => {
    const { call } = await world.connect(AURORA.subject);
    const draft = draftOf() as unknown as { workouts: { blocks: { movements: { sets: Record<string, unknown>[] }[] }[] }[] };
    draft.workouts[1]!.blocks[0]!.movements[0]!.sets[1]!.restSecond = 60;
    const preview = await call('evaluate_workout', { phase: draft });
    const publish = await call('publish_phase', { phase: draft, ...write(0) });
    expect(preview.error).toBeUndefined();
    expect(preview.data.valid).toBe(false);
    expect(publish.raw.isError).toBe(true);
    expect(publish.error?.issues).toEqual(preview.data.issues);
    expect(publish.error?.issues).toEqual([
      expect.objectContaining({ path: 'workouts[1].blocks[0].movements[0].sets[1].restSecond', severity: 'error', code: 'unknown_field' }),
    ]);
    expect(publish.text).toContain('Remove the field');
  });

  it('answers a repeated operation with the first result and one write', async () => {
    const { call } = await world.connect(AURORA.subject);
    const request = { phase: draftOf(), ...write(0) };
    const first = await call('publish_phase', request);
    const { writes } = world.state;
    const repeat = await call('publish_phase', request);
    expect(repeat.raw).toEqual(first.raw);
    expect(world.state.writes).toBe(writes);
    const reused = await call('publish_phase', { ...request, phase: draftOf(AURORA, { name: 'Another plan' }) });
    expect(reused.error?.code).toBe('operation_conflict');
  });

  it('refuses a stale plan, names the current revision, and accepts a reconciled one', async () => {
    const { call } = await world.connect(AURORA.subject);
    await call('publish_phase', { phase: draftOf(), ...write(0) });
    await call('publish_phase', { phase: draftOf(AURORA, { name: 'Second coach' }), ...write(1) });

    const mine = draftOf(AURORA, { name: 'Stale plan' });
    const { writes } = world.state;
    const stale = await call('publish_phase', { phase: mine, ...write(1) });
    expect(stale.error).toMatchObject({ code: 'revision_conflict', currentRevision: 2 });
    expect(stale.text).toContain('Reread it, reconcile');
    expect(world.state.writes).toBe(writes);
    expect((await call('evaluate_workout', { phase: mine, expectedRevision: 1 })).data).toMatchObject({
      valid: false,
      issues: [{ code: 'stale_revision' }],
    });

    const { phase } = (await call('get_phase', { phaseId: 'phase-1' })).data as { phase: Phase };
    expect(phase).toMatchObject({ name: 'Second coach', revision: 2 });
    const retry = await call('publish_phase', { phase: { ...strip(phase), name: 'Reconciled' }, ...write(phase.revision) });
    expect(retry.data.revision).toBe(3);
  });
});

describe('future edits', () => {
  const lighter = (id: string) => {
    const workout = structuredClone(draftOf().workouts[1]!);
    workout.id = id;
    workout.blocks[0]!.movements[0]!.sets[3]!.reps = 2;
    return workout;
  };

  it('previews and updates an upcoming day, and keeps a started session and the athlete’s changes', async () => {
    const { call } = await world.connect(AURORA.subject);
    await call('publish_phase', { phase: draftOf(), ...write(0) });
    const app = await startDay4();
    const started = await call('get_workout', DAY_4);
    // The athlete moves Wednesday to Thursday.
    await rescheduleWorkout(app.store, { phaseId: 'phase-1', occurrenceId: 'day-5' }, mutation(1, { toDate: '2026-01-15' }), app.ctx());

    const edit = { phaseId: 'phase-1', changes: [{ occurrenceId: 'day-6', workout: lighter('workout-strength-light') }] };
    const { writes } = world.state;
    const preview = await call('evaluate_workout', { ...edit, expectedRevision: 2 });
    expect(preview.data).toMatchObject({ valid: true, currentRevision: 2, summary: { updated: [{ id: 'day-6', date: '2026-01-16' }], unchanged: 5 } });
    expect(world.state.writes).toBe(writes);
    const updated = await call('update_workouts', { ...edit, ...write(2) });
    expect(updated.data).toMatchObject({ revision: 3, occurrenceIds: ['day-6'] });

    const [moved] = (await call('get_workout', { phaseId: 'phase-1', occurrenceId: 'day-5' })).data.workouts as PlannedWorkout[];
    expect(moved).toMatchObject({ date: '2026-01-15', exceptions: [{ type: 'moved', by: 'athlete' }] });
    const session = (answer: { data: Record<string, unknown> }) => (answer.data.workouts as { sessionView: unknown }[])[0]!.sessionView;
    expect(session(await call('get_workout', DAY_4))).toEqual(session(started));

    // Republishing the original plan keeps both, too.
    const publish = await call('publish_phase', { phase: draftOf(), ...write(3) });
    expect(publish.data).toMatchObject({ revision: 4, summary: { preserved: expect.arrayContaining([expect.objectContaining({ id: 'day-4', reason: 'started' })]) as unknown[] } });
    const { phase } = (await call('get_phase', { phaseId: 'phase-1' })).data as { phase: Phase };
    expect(phase.exceptions).toMatchObject([{ occurrenceId: 'day-5', type: 'moved', by: 'athlete', toDate: '2026-01-15' }]);
  });

  it('refuses to touch a started day, with paths relative to the arguments', async () => {
    const { call } = await world.connect(AURORA.subject);
    await call('publish_phase', { phase: draftOf(), ...write(0) });
    await startDay4();
    const edit = { phaseId: 'phase-1', changes: [{ occurrenceId: 'day-4', workout: lighter('other') }] };
    const issue = { path: 'changes[0].occurrenceId', code: 'session_started', severity: 'error' };
    expect((await call('evaluate_workout', edit)).data).toMatchObject({ valid: false, issues: [issue] });
    expect((await call('update_workouts', { ...edit, ...write(1) })).error).toMatchObject({ code: 'validation_failed', issues: [issue] });
    const move = await call('reschedule_workout', { ...DAY_4, toDate: '2026-01-20', ...write(1) });
    expect(move.error?.issues).toMatchObject([{ code: 'session_started' }]);
    const malformed = await call('update_workouts', { phaseId: 'phase-1', changes: [{ occurrenceId: 'day-6', workout: { id: 'x' } }], ...write(1) });
    expect(malformed.error?.issues?.map(({ path }) => path)).toContain('changes[0].workout.blocks');
  });

  it('moves one workout and leaves the others', async () => {
    const { call } = await world.connect(AURORA.subject);
    await call('publish_phase', { phase: draftOf(), ...write(0) });
    const request = { phaseId: 'phase-1', occurrenceId: 'day-2', toDate: '2026-01-08', reason: 'Synthetic trip', ...write(1) };
    const moved = await call('reschedule_workout', request);
    expect(moved.data).toMatchObject({ workout: { date: '2026-01-08', phaseRevision: 2, exceptions: [{ by: 'coach' }] } });
    expect((await call('reschedule_workout', request)).raw).toEqual(moved.raw);
    const { phase } = (await call('get_phase', { phaseId: 'phase-1' })).data as { phase: Phase };
    expect(phase.schedule).toEqual(draftOf().schedule);
    expect(phase.exceptions).toHaveLength(1);
    expect((await call('get_workout', { date: '2026-01-08' })).data.workouts).toMatchObject([{ occurrenceId: 'day-2' }]);
    expect((await call('reschedule_workout', { ...request, toDate: '2025-12-01', ...write(2) })).error?.issues).toMatchObject([{ path: 'toDate' }]);
  });
});

describe('exceptions', () => {
  it('shows target five, actual four and one exception after a correction', async () => {
    const { call } = await world.connect(AURORA.subject);
    await call('publish_phase', { phase: draftOf(), ...write(0) });
    const app = await startDay4();
    await logSetResult(app.store, 'session-1', 'bench-1', mutation(0, {}), app.ctx());
    await correctSetResult(app.store, 'session-1', 'bench-1', mutation(1, { actual: { reps: 4 } }), app.ctx());

    const one = (await call('get_workout_exceptions', { sessionId: 'session-1' })).data.sessions as WorkoutExceptions[];
    expect(one[0]!.exceptions).toHaveLength(1);
    expect(one[0]!.exceptions[0]).toMatchObject({
      targetId: 'bench-1',
      target: { reps: 5 },
      result: { reps: 4, revision: 2 },
      differences: [{ kind: 'reps', planned: 5, actual: 4, delta: -1 }],
    });
    const listed = await call('get_workout_exceptions');
    expect(listed.data.sessions).toEqual(one);
    expect(listed.text).toContain('target 5 reps, actual 4');
    expect((await call('get_coaching_brief')).data.recentSessions).toMatchObject([
      { performedSets: 1, unratedSets: 1, exceptions: [{ targetId: 'bench-1', differences: [{ planned: 5, actual: 4 }] }] },
    ]);
  });
});

describe('isolation', () => {
  beforeEach(seedBoth);

  it('never lets one athlete read or change the other’s records under the same IDs', async () => {
    const a = await world.connect(AURORA.subject);
    const b = await world.connect(BOREALIS.subject);
    const { phase: hers } = (await a.call('get_phase', { phaseId: 'phase-1' })).data as { phase: Phase };
    const partition = async () => JSON.stringify((await (await world.app(BOREALIS.subject)).store.exportAll()).records);
    const before = await partition();

    const calls: [string, Record<string, unknown>][] = [
      ['get_coaching_brief', {}],
      ['get_athlete_context', {}],
      ['get_phase', { phaseId: 'phase-1' }],
      ['get_workout', { ...DAY_4, comparables: true }],
      ['get_exercise_history', { exercise: 'bench.flat.barbell' }],
      ['get_workout_exceptions', { sessionId: 'session-2' }],
      ['get_workout_exceptions', {}],
      ['get_exercise_analytics', { exercise: 'bench.flat.barbell' }],
      ['get_progress_summary', {}],
      ['list_records', {}],
      ['get_body_metrics', { kind: 'body-weight' }],
      ['get_target_weights', { requests: [{ exercise: 'bench.flat.barbell', sets: 3, reps: 5, restSeconds: 120, targetRpe: 8 }] }],
      ['evaluate_workout', { phase: strip(hers) }],
    ];
    // A supplied identity has no effect on any of them.
    const forged = { athleteId: BOREALIS.subject, subject: BOREALIS.subject, userId: BOREALIS.subject, sub: BOREALIS.subject };
    for (const [name, args] of calls) {
      const mine = await a.call(name, args);
      const theirs = await b.call(name, args);
      expect(mine.error, name).toBeUndefined();
      expect(theirs.error, name).toBeUndefined();
      expect((await a.call(name, { ...args, ...forged })).raw, name).toEqual(mine.raw);
      if (name !== 'evaluate_workout') expect(theirs.raw, name).not.toEqual(mine.raw);
      expect(mine.text, name).not.toContain('"kg"');
      expect(mine.text, name).not.toMatch(/Engine and iron|Europe\/London|borealis/);
      if (name !== 'evaluate_workout') expect(theirs.text, name).not.toMatch(/Spark starter|America\/Chicago|aurora/);
    }

    const upcoming = (await a.call('get_phase', { phaseId: 'phase-1' })).data.phase as Phase;
    const { profile } = (await a.call('get_athlete_context')).data as { profile: Record<string, unknown> };
    const { revision: _, updatedAt: __, ...editable } = profile;
    const writes: [string, Record<string, unknown>][] = [
      ['publish_phase', { phase: { ...strip(upcoming), name: 'Changed by A' }, ...write(1) }],
      ['reschedule_workout', { phaseId: 'phase-1', occurrenceId: 'day-6', toDate: '2026-01-20', ...write(2) }],
      ['update_workouts', { phaseId: 'phase-1', changes: [{ occurrenceId: 'day-6', workout: upcoming.workouts.find(({ id }) => id === 'workout-strength') }], ...write(3) }],
      ['update_profile', { profile: editable, ...write(1) }],
    ];
    for (const [name, args] of writes) expect((await a.call(name, { ...args, ...forged })).error, name).toBeUndefined();
    expect(await partition()).toBe(before);
  });

  it('rejects another athlete’s cursor, another query’s and a damaged one', async () => {
    const a = await world.connect(AURORA.subject);
    const b = await world.connect(BOREALIS.subject);
    for (const [name, args] of [
      ['list_records', {}],
      ['get_exercise_history', { exercise: 'bench.flat.barbell' }],
      ['get_workout_exceptions', {}],
    ] as const) {
      const cursor = (await a.call(name, { ...args, limit: 1 })).data.nextCursor as string;
      expect(cursor, name).toEqual(expect.any(String));
      const rejected = { code: 'validation_failed', issues: [{ path: 'cursor' }] };
      expect((await a.call(name, { ...args, limit: 1, cursor })).error, name).toBeUndefined();
      expect((await b.call(name, { ...args, limit: 1, cursor })).error, name).toMatchObject(rejected);
      expect((await a.call(name, { ...args, cursor: cursor.slice(0, -6) })).error, name).toMatchObject(rejected);
      expect((await a.call('list_records', { exercise: 'squat.back.barbell', cursor })).error, name).toMatchObject(rejected);
    }
  });

  it('keeps pages stable while the athlete goes on training', async () => {
    const { call } = await world.connect(AURORA.subject);
    const pages = async (name: string, args: Record<string, unknown>, items: (data: Record<string, unknown>) => unknown[], between?: () => Promise<unknown>) => {
      const all: unknown[] = [];
      const asOf = new Set<unknown>();
      let cursor: unknown;
      do {
        const { data, error } = await call(name, { ...args, ...(cursor ? { cursor } : {}) });
        expect(error).toBeUndefined();
        all.push(...items(data));
        asOf.add(data.asOf);
        world.state.now = new Date(world.state.now.getTime() + 60_000);
        await between?.();
        between = undefined;
        cursor = data.nextCursor;
      } while (cursor);
      expect(asOf.size).toBe(1);
      return all;
    };
    const history = (data: Record<string, unknown>) => (data.history as { value: { sessionId: string }[] | null }).value ?? [];
    const recordIds = (data: Record<string, unknown>) => (data.items as { id: string; performance: unknown }[]).map(({ id, performance }) => ({ id, performance }));
    const sessions = (data: Record<string, unknown>) => (data.sessions as WorkoutExceptions[]).map(({ session }) => session.id);
    const bench = { exercise: 'bench.flat.barbell' };

    const records = await pages('list_records', { limit: 100 }, recordIds);
    const lifts = await pages('get_exercise_history', { ...bench, limit: 50 }, history);
    const logged = await pages('get_workout_exceptions', { limit: 25 }, sessions);
    expect(lifts.length).toBeGreaterThan(5);

    const app = await world.app(AURORA.subject);
    const heavier = async () => {
      const today = await call('get_workout', { date: '2026-01-12' });
      const { occurrenceId } = (today.data.workouts as PlannedWorkout[])[0]!;
      await startSession(app.store, mutation(0, { sessionId: 'session-new', phaseId: 'phase-1', occurrenceId }), app.ctx());
      await logSetResult(app.store, 'session-new', 'bench-1', mutation(0, { actual: { load: { value: 300, unit: 'lb', basis: 'total' } } }), app.ctx());
      // An old set is corrected too.
      const old = (await app.store.exportAll()).records.map(({ data }) => data as Partial<SetResult>);
      const { sessionId, targetId } = old.find(({ exercise, status }) => exercise === 'bench.flat.barbell' && status === 'completed')!;
      await correctSetResult(app.store, sessionId!, targetId!, mutation(1, { actual: { load: { value: 310, unit: 'lb', basis: 'total' } } }), app.ctx());
    };
    expect(await pages('list_records', { limit: 3 }, recordIds, heavier)).toEqual(records);
    // A fresh query sees the new session; one that began before it does not.
    expect(await pages('get_exercise_history', { ...bench, limit: 3 }, history)).toHaveLength(lifts.length + 1);
    expect(await pages('get_workout_exceptions', { limit: 4 }, sessions)).toEqual(['session-new', ...logged]);
    expect(await pages('list_records', { limit: 100 }, recordIds)).not.toEqual(records);
  });

  it('returns the figures and provenance that analytics computes for the app', async () => {
    const { call } = await world.connect(AURORA.subject);
    const { store } = await world.app(AURORA.subject);
    const input = await loadAnalyticsInput(store, world.state.now, { sensitive: true });
    const same = (actual: unknown, expected: unknown) => expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    const query = { exercise: 'squat.back.barbell', pinReps: 5, pinLoad: { value: 175, unit: 'lb' as const, basis: 'total' as const } };
    same((await call('get_exercise_analytics', query)).data, exerciseAnalytics(input, query));
    same((await call('get_progress_summary')).data, progressSummary(input, await loadProgressQuery(store)));
    const window = { from: '2025-12-20', to: '2026-01-10' };
    same((await call('get_progress_summary', window)).data, progressSummary({ ...input, window }, await loadProgressQuery(store)));
    same((await call('list_records', { limit: 100 })).data.items, listRecords(input, { limit: 100 }).items);
    const { history } = exerciseHistory(input, { exercise: query.exercise, order: 'desc', limit: 5 });
    same((await call('get_exercise_history', { exercise: query.exercise, limit: 5 })).data.history, history);
  });
});

describe('permissions', () => {
  it('refuses every write from a read-only token, even when it knows the names', async () => {
    const { call } = await world.connect(AURORA.subject, [read]);
    const { writes } = world.state;
    for (const name of ['publish_phase', 'update_workouts', 'reschedule_workout', 'update_profile']) {
      expect((await call(name, { phase: draftOf(), ...write(0) })).error, name).toMatchObject({ code: 'forbidden' });
    }
    expect((await call('evaluate_workout', { phase: draftOf() })).data.valid).toBe(true);
    expect(world.state.writes).toBe(writes);
  });

  it('withholds private fields without the sensitive permission, and shows them with it', async () => {
    const full = await world.connect(AURORA.subject);
    const partial = await world.connect(AURORA.subject, [read, plan]);
    await full.call('publish_phase', { phase: draftOf(), ...write(0) });
    const app = await startDay4();
    await logSetResult(app.store, 'session-1', 'bench-1', mutation(0, { actual: { reps: 4, flags: ['discomfort'], feedback: 'SECRET feedback' } }), app.ctx());
    await annotateSession(app.store, 'session-1', mutation(1, { notes: 'SECRET notes', mood: { before: 2 }, readiness: { level: 3, notes: 'SECRET readiness' } }));
    await logBodyMetric(app.store, mutation(0, { id: 'weight-1', kind: 'body-weight', value: 171.5, unit: 'lb', observedOn: '2026-01-11' } as const), app.ctx());
    const { profile } = AURORA;
    const { revision: _, ...editable } = profile;
    const updated = await full.call('update_profile', { profile: { ...editable, goals: 'SECRET goal', restrictions: 'SECRET restriction' }, ...write(1) });
    expect(updated.data).toMatchObject({ profile: { goals: 'SECRET goal' } });

    const reads: [string, Record<string, unknown>][] = [
      ['get_coaching_brief', {}],
      ['get_athlete_context', {}],
      ['get_phase', { phaseId: 'phase-1' }],
      ['get_workout', { ...DAY_4, comparables: true }],
      ['get_exercise_history', { exercise: 'bench.flat.barbell' }],
      ['get_workout_exceptions', {}],
      ['get_workout_exceptions', { sessionId: 'session-1' }],
      ['get_exercise_analytics', { exercise: 'bench.flat.barbell' }],
      ['get_progress_summary', {}],
      ['list_records', {}],
    ];
    for (const [name, args] of reads) {
      const { text, raw } = await partial.call(name, args);
      expect(text, name).not.toMatch(/SECRET|"mood"|"readiness":|171\.5/);
      expect(JSON.stringify(raw), name).not.toContain('SECRET');
    }
    const brief = (await full.call('get_coaching_brief')).data;
    expect(brief).toMatchObject({
      profile: { goals: 'SECRET goal' },
      bodyWeight: { value: 171.5 },
      recentSessions: [{ notes: 'SECRET notes', mood: { before: 2 }, readiness: { level: 3 }, flagged: [{ feedback: 'SECRET feedback' }] }],
    });

    // Editing what one can see neither erases nor reveals the rest.
    const edit = await partial.call('update_profile', { profile: { ...editable, preferredLengthUnit: 'cm' }, ...write(2) });
    expect(edit.text).not.toContain('SECRET');
    expect((await full.call('get_athlete_context')).data.profile).toMatchObject({ goals: 'SECRET goal', preferredLengthUnit: 'cm' });
    expect((await partial.call('update_profile', { profile: { ...editable, goals: 'Mine' }, ...write(3) })).error?.code).toBe('forbidden');
  });
});

describe('body weight', () => {
  const PULL_UP = { exercise: 'pull-up.strict.bodyweight' };
  const TOOLS: [string, Record<string, unknown>][] = [
    ['get_exercise_analytics', PULL_UP],
    ['get_exercise_history', PULL_UP],
    ['get_progress_summary', {}],
    ['list_records', PULL_UP],
    ['get_target_weights', { requests: [{ ...PULL_UP, sets: 1, reps: 5, restSeconds: 90, targetRpe: 8 }] }],
    ['get_workout', { phaseId: 'phase-1', occurrenceId: 'day-5', comparables: true }],
  ];
  beforeEach(seedBoth);

  it('resolves bodyweight totals for a sensitive caller, from that athlete’s readings', async () => {
    for (const [athlete, total] of [[AURORA, 161.2], [BOREALIS, 93.6]] as const) {
      const { call } = await world.connect(athlete.subject);
      for (const [name, args] of TOOLS) {
        const { text } = await call(name, args);
        expect(text, name).toContain(`"totalLoad":{"value":${total}`);
        expect(text, name).not.toContain(PRIVATE_BODY_WEIGHT);
      }
    }
  });

  it('withholds them from others, says why, and answers the same whatever the body weight is', async () => {
    const { call } = await world.connect(AURORA.subject, [read, plan]);
    const answers = () => Promise.all(TOOLS.map(async ([name, args]) => (await call(name, args)).raw));
    const before = await answers();
    for (const [i, raw] of before.entries()) {
      const text = JSON.stringify(raw.structuredContent);
      expect(text, TOOLS[i]![0]).toContain(PRIVATE_BODY_WEIGHT);
      // Every bodyweight performance is there, without its total.
      const loads = text.match(/"load":\{"value":-?[\d.]+,"unit":"lb","basis":"bodyweight"\},"recordedLoad":(null|\{[^}]*\}),"totalLoad":[^,]*/g) ?? [];
      for (const load of loads) expect(load).toMatch(/"totalLoad":null$/);
      expect(text).not.toMatch(/161\.2|151\.2|131\.2/);
    }
    expect(JSON.stringify(before)).toContain('"basis":"bodyweight"},"totalLoad":null');

    const app = await world.app(AURORA.subject);
    const heavier = { id: 'weight-new', kind: 'body-weight', value: 199.5, unit: 'lb', observedOn: '2026-01-05' } as const;
    await logBodyMetric(app.store, mutation(0, heavier), app.ctx());
    expect(await answers()).toEqual(before);
    const own = await world.connect(AURORA.subject);
    expect((await own.call('get_exercise_history', PULL_UP)).text).toContain('"totalLoad":{"value":209.5');
  });

  it('lists measurements only for a caller with read and sensitive', async () => {
    const { call } = await world.connect(AURORA.subject, [read, sensitive]);
    const all = await call('get_body_metrics', { kind: 'body-weight' });
    expect(all.data).toMatchObject({
      kind: 'body-weight',
      items: [{ value: 151.2, observedOn: '2026-01-05' }, { value: 151.8 }, { value: 152.4 }],
      latestBodyWeight: { value: 151.2, unit: 'lb' },
      nextCursor: null,
    });
    expect((await call('get_body_metrics', { kind: 'waist' })).data).toMatchObject({ items: [{ value: 30.5, unit: 'in' }], latestBodyWeight: { value: 151.2 } });
    expect((await call('get_body_metrics', { kind: 'chest' })).data).toMatchObject({ items: [], nextCursor: null });
    expect((await call('get_body_metrics', { kind: 'photo' })).error?.issues).toMatchObject([{ path: 'kind' }]);

    const first = await call('get_body_metrics', { kind: 'body-weight', limit: 2 });
    expect(first.data.items).toHaveLength(2);
    const cursor = first.data.nextCursor;
    expect((await call('get_body_metrics', { kind: 'body-weight', limit: 2, cursor })).data).toMatchObject({ items: [{ value: 152.4 }] });

    const other = await world.connect(BOREALIS.subject);
    expect((await other.call('get_body_metrics', { kind: 'body-weight', limit: 2, cursor })).error?.code).toBe('validation_failed');
    expect((await other.call('get_body_metrics', { kind: 'body-weight' })).data).toMatchObject({ items: [{ value: 87.9 }, { value: 87.6 }, { value: 88.2 }] });
    const partial = await world.connect(AURORA.subject, [read, plan]);
    expect((await partial.call('get_body_metrics', { kind: 'body-weight' })).error).toMatchObject({ code: 'forbidden' });
  });
});

describe('profile', () => {
  const PRIVATE = { goals: 'SECRET goals', restrictions: 'SECRET restrictions', preferences: 'SECRET preferences' };
  const editable = ({ revision: _, updatedAt: __, ...rest }: Record<string, unknown>) => rest;

  it('keeps private text from a coach without the sensitive permission, who can neither write nor erase it', async () => {
    const full = await world.connect(AURORA.subject);
    const partial = await world.connect(AURORA.subject, [read, plan]);
    const base = editable({ ...AURORA.profile });
    await full.call('update_profile', { profile: { ...base, ...PRIVATE }, ...write(1) });

    const { profile, withheld } = (await partial.call('get_athlete_context')).data as { profile: Record<string, unknown>; withheld: string[] };
    expect(withheld).toEqual(Object.keys(PRIVATE));
    for (const field of withheld) {
      expect(profile).not.toHaveProperty(field);
      const refused = await partial.call('update_profile', { profile: { ...editable(profile), [field]: 'Overwritten' }, ...write(2) });
      expect(refused.error?.code, field).toBe('forbidden');
      expect(refused.text, field).not.toContain('SECRET');
    }
    // Read, change, write: what the coach cannot see is left out and survives.
    const edit = await partial.call('update_profile', { profile: { ...editable(profile), preferredLengthUnit: 'cm' }, ...write(2) });
    expect(JSON.stringify(edit.raw)).not.toContain('SECRET');
    expect((await full.call('get_athlete_context')).data.profile).toMatchObject({ ...PRIVATE, preferredLengthUnit: 'cm', revision: 3 });
  });

  it('erases what a caller can see and leaves out, as its description says', async () => {
    const { client, call } = await world.connect(AURORA.subject);
    const { description } = (await client.listTools()).tools.find(({ name }) => name === 'update_profile')!;
    expect(description).toMatch(/REPLACES.*erased.*get_athlete_context.*expectedRevision/);
    const base = editable({ ...AURORA.profile });
    await call('update_profile', { profile: { ...base, ...PRIVATE }, ...write(1) });
    await call('update_profile', { profile: { ...base, goals: 'Kept' }, ...write(2) });
    const { profile } = (await call('get_athlete_context')).data;
    expect(profile).toMatchObject({ goals: 'Kept' });
    expect(profile).not.toHaveProperty('restrictions');
  });

  it('shows equipment with its loads, availability, units and time zone in the brief', async () => {
    await seedBoth();
    const { call } = await world.connect(BOREALIS.subject, [read]);
    for (const name of ['get_coaching_brief', 'get_athlete_context']) {
      const { data, text } = await call(name);
      expect(data.profile, name).toMatchObject({
        timeZone: 'Europe/London',
        preferredUnit: 'kg',
        equipment: expect.arrayContaining([expect.objectContaining({ equipment: 'dumbbells', loading: { type: 'fixed', unit: 'kg', loads: [6, 10, 14, 18, 22] } })]) as unknown[],
        availability: { sessionMinutes: 45, days: [{ day: 'tue', from: '18:00', to: '19:00' }, { day: 'sat' }] },
      });
      expect(text, name).toContain('Time zone Europe/London, loads in kg.');
      expect(text, name).toContain('dumbbells 6, 10, 14, 18, 22 kg');
      expect(text, name).toContain('Available: tue 18:00-19:00, sat, about 45 minutes.');
    }
  });
});

describe('coaching brief', () => {
  const codes = (data: Record<string, unknown>) => (data.flags as { code: string }[]).map(({ code }) => code);

  it('gives the revision to write with, and names what is missing', async () => {
    await seedBoth();
    const { call } = await world.connect(AURORA.subject);
    const { data, text } = await call('get_coaching_brief');
    expect(data).toMatchObject({
      today: '2026-01-12',
      activePhase: { id: 'phase-1', revision: 1, week: 2, name: 'Spark starter' },
      phases: [{ id: 'phase-1', state: 'active' }],
    });
    expect((data.recentSessions as unknown[]).length).toBe(10);
    expect(codes(data)).toEqual(expect.arrayContaining(['profile_incomplete', 'profile_stale', 'phase_ending', 'athlete_changes', 'effort_unrated']));
    expect(text).toContain('revision 1');

    const app = await world.app(AURORA.subject);
    await skipWorkout(app.store, { phaseId: 'phase-1', occurrenceId: 'day-6' }, mutation(1, {}), app.ctx());
    const { activePhase } = (await call('get_coaching_brief')).data as { activePhase: { revision: number } };
    expect(activePhase.revision).toBe(2);
  });

  it('works before anything exists', async () => {
    const { call } = await world.connect('synthetic-sub-newcomer');
    const { data } = await call('get_coaching_brief');
    expect(data).toMatchObject({ profile: null, activePhase: null, recentSessions: [] });
    expect(codes(data)).toEqual(['no_profile']);
    const created = await call('update_profile', { profile: { schemaVersion: 1, timeZone: 'Europe/London', preferredUnit: 'kg' }, ...write(0) });
    expect(created.data).toMatchObject({ profile: { revision: 1, updatedAt: SUNDAY } });
    expect(codes((await call('get_coaching_brief')).data)).toEqual(['profile_incomplete', 'no_active_phase', 'no_recent_session']);
    expect((await call('update_profile', { profile: { timeZone: 'Nowhere' }, ...write(1) })).error?.issues?.map(({ path }) => path)).toContain('profile.timeZone');
    expect((await call('get_progress_summary')).data).toMatchObject({ exercises: [], adherence: { status: 'insufficient' } });
    expect((await call('list_records')).data).toMatchObject({ items: [], nextCursor: null });
  });
});

describe('target weights', () => {
  const requests = [
    { exercise: 'bench.flat.barbell', sets: 3, reps: 5, restSeconds: 120, targetRpe: 8 },
    { exercise: 'pull-up.strict.bodyweight', sets: 3, reps: 6, restSeconds: 90, repsInReserve: 1 },
    { exercise: 'press.overhead.barbell', sets: 3, reps: 5, restSeconds: 120, targetRpe: 8 },
  ];
  beforeEach(seedBoth);

  /** The same request over HTTP, on the same server and table. */
  const overHttp = async (path: string, body: unknown) => {
    const response = await world.post(body, { authorization: `Bearer ${world.issuer.mintAppToken({ subject: AURORA.subject })}` }, path);
    expect(response.status).toBe(200);
    return response.text();
  };

  it('are the same bytes over HTTP and MCP, and write nothing', async () => {
    const { call } = await world.connect(AURORA.subject);
    const { writes } = world.state;
    const { data, text } = await call('get_target_weights', { requests });
    expect(await overHttp('/targets/candidates', { requests })).toBe(JSON.stringify(data));
    expect(data).toMatchObject({
      candidates: [
        { candidate: { status: 'available', methodVersion: 'target-epley-inverse-v2' } },
        { candidate: { basis: 'bodyweight' } },
        { candidate: { status: 'insufficient', value: null, missing: { code: 'no_observations' } } },
      ],
    });
    expect(text).toContain('no candidate. No Overhead press is logged');
    expect(world.state.writes).toBe(writes);
  });

  it('evaluate a plan alike over HTTP and MCP, with diagnostics beside the publishing rules', async () => {
    const { call } = await world.connect(AURORA.subject);
    const { phase } = (await call('get_phase', { phaseId: 'phase-1' })).data as { phase: Phase };
    const draft = strip(phase);
    const bench = draft.workouts[1]!.blocks[1]!.movements[0]!;
    bench.sets[0]!.load!.value = 101;
    bench.sets[1]!.load!.value = 225;
    const { writes } = world.state;
    const { data, text } = await call('evaluate_workout', { phase: draft, expectedRevision: 1 });
    const at = (set: number) => `workouts[1].blocks[1].movements[0].sets[${set}].load`;
    expect(data).toMatchObject({ valid: true, diagnosticsOmitted: 0 });
    expect(data.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: at(0), severity: 'error', code: 'load_not_feasible', suggestedLoad: { value: 100, unit: 'lb', basis: 'total' } }),
        expect.objectContaining({ path: at(1), severity: 'error', code: 'load_above_evidence' }),
      ]),
    );
    expect(text).toMatch(/errors to address before publishing/);
    const { asOf: _, ...evaluation } = data;
    expect(JSON.parse(await overHttp('/phases/evaluate', { payload: draft, expectedRevision: 1 }))).toEqual(evaluation);
    expect(world.state.writes).toBe(writes);

    // For changes, paths start at the arguments.
    const workout = { ...draft.workouts[1]!, id: 'workout-heavier' };
    const { data: change } = await call('evaluate_workout', { phaseId: 'phase-1', changes: [{ occurrenceId: 'day-6', workout }] });
    expect((change.diagnostics as { path: string }[]).map(({ path }) => path)).toContain('changes[0].workout.blocks[1].movements[0].sets[0].load');
  });

  it('refuse a batch that is too large and a request without one effort cap', async () => {
    const { call } = await world.connect(AURORA.subject, [read]);
    const many = Array.from({ length: 21 }, () => requests[0]!);
    expect((await call('get_target_weights', { requests: many })).error).toMatchObject({ code: 'validation_failed', issues: [{ path: 'requests', code: 'too_big' }] });
    const { targetRpe: _, ...uncapped } = requests[0]!;
    for (const request of [uncapped, { ...requests[0]!, repsInReserve: 2 }]) {
      expect((await call('get_target_weights', { requests: [request] })).error).toMatchObject({ issues: [{ path: 'requests[0].targetRpe', code: 'effort_cap' }] });
    }
  });
});
