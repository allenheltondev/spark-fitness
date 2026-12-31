import { getPhase, publishPhase, startSession, type TenantStore } from '@spark/api';
import type { Phase, PhaseDraft } from '@spark/domain';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AURORA, BOREALIS, createWorld, draftOf, MONDAY, mutation, write, type World } from './testing';
import { TOOLS } from './tools';

/** IDs that only Borealis has. */
const HIDDEN = 'only-borealis';
const BENCH = 'bench.flat.barbell';

/** Aurora's demo data, with or without Borealis training under the same IDs on the same table. */
async function seeded(athletes: readonly (typeof AURORA)[]): Promise<World> {
  const world = await createWorld(MONDAY);
  await world.seed(athletes);
  return world;
}

let shared: World;
let alone: World;
let aurora: TenantStore;
let borealis: TenantStore;
beforeEach(async () => {
  [shared, alone] = await Promise.all([seeded([AURORA, BOREALIS]), seeded([AURORA])]);
  aurora = (await shared.app(AURORA.subject)).store;
  const app = await shared.app(BOREALIS.subject);
  borealis = app.store;
  const draft = draftOf(BOREALIS, { id: HIDDEN, name: 'Only Borealis' });
  await publishPhase(borealis, mutation(0, draft), app.ctx());
  const snapshot = { phaseRevision: 1, prescription: draft.workouts[0]! };
  await startSession(borealis, mutation(0, { sessionId: HIDDEN, phaseId: HIDDEN, occurrenceId: 'day-6', snapshot }), app.ctx());
});
afterEach(() => Promise.all([shared.close(), alone.close()]));

const everything = async (store: TenantStore) => JSON.stringify((await store.exportAll()).records);
const strip = ({ revision: _, updatedAt: __, ...draft }: Phase): PhaseDraft => draft;

/** A valid call of every tool, in an order that works. */
async function calls(): Promise<[tool: string, args: Record<string, unknown>][]> {
  const { revision, ...phase } = await getPhase(aurora, 'phase-1');
  const draft = strip({ revision, ...phase });
  const { revision: profileRevision, ...profile } = AURORA.profile;
  return [
    ['get_coaching_brief', {}],
    ['get_athlete_context', {}],
    ['get_phase', { phaseId: 'phase-1' }],
    ['get_workout', { phaseId: 'phase-1', occurrenceId: 'day-2', comparables: true }],
    ['get_workout', { date: '2026-01-12' }],
    ['get_exercise_history', { exercise: BENCH }],
    ['get_workout_exceptions', { sessionId: 'session-2' }],
    ['get_workout_exceptions', {}],
    ['get_exercise_analytics', { exercise: BENCH }],
    ['get_progress_summary', { phaseId: 'phase-1' }],
    ['list_records', {}],
    ['get_body_metrics', { kind: 'body-weight' }],
    ['get_target_weights', { requests: [{ exercise: BENCH, sets: 3, reps: 5, restSeconds: 120, targetRpe: 8 }] }],
    ['get_trends', {}],
    ['get_trends', { exercise: BENCH }],
    ['evaluate_workout', { phase: draft, expectedRevision: revision }],
    ['publish_phase', { phase: { ...draft, name: 'Changed by Aurora' }, ...write(revision) }],
    ['reschedule_workout', { phaseId: 'phase-1', occurrenceId: 'day-6', toDate: '2026-01-15', ...write(revision + 1) }],
    [
      'update_workouts',
      {
        phaseId: 'phase-1',
        changes: [{ occurrenceId: 'day-6', workout: { ...draft.workouts[1], id: 'changed-by-aurora' } }],
        ...write(revision + 2),
      },
    ],
    ['update_profile', { profile, ...write(profileRevision) }],
  ];
}

it('answers one athlete with every tool as if nobody else existed', async () => {
  const all = await calls();
  // A new tool needs a call here.
  expect([...new Set(all.map(([name]) => name))].sort()).toEqual(TOOLS.map(({ name }) => name).sort());
  const theirs = await everything(borealis);
  const here = await shared.connect(AURORA.subject);
  const there = await alone.connect(AURORA.subject);
  for (const [name, args] of all) {
    const answer = await here.call(name, args);
    expect(answer.error, name).toBeUndefined();
    expect(answer.raw, name).toEqual((await there.call(name, args)).raw);
  }
  expect(await everything(borealis)).toBe(theirs);
});

it('knows nothing of a record that only the other athlete has', async () => {
  const named = (await calls()).filter(([, args]) => args.phaseId ?? args.sessionId);
  const mine = await everything(aurora);
  const theirs = await everything(borealis);
  const here = await shared.connect(AURORA.subject);
  const there = await alone.connect(AURORA.subject);
  for (const [name, args] of [...named, ['get_trends', { phaseId: '' }] as const]) {
    const hidden = { ...args, ...('sessionId' in args ? { sessionId: HIDDEN } : { phaseId: HIDDEN }) };
    const answer = await here.call(name, hidden);
    // For these two the phase is a filter, which then matches nothing.
    if (!['get_progress_summary', 'get_trends'].includes(name)) expect(answer.error, name).toMatchObject({ code: 'not_found' });
    expect(answer.raw, name).toEqual((await there.call(name, hidden)).raw);
  }
  const taken = await here.call('publish_phase', { phase: draftOf(BOREALIS, { id: HIDDEN }), ...write(1) });
  // A revision of 0 says that Aurora has no such phase, whoever else does.
  expect(taken.error).toMatchObject({ code: 'revision_conflict', currentRevision: 0 });
  expect(await everything(aurora)).toBe(mine);
  expect(await everything(borealis)).toBe(theirs);
});
