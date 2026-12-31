import { correctSetResult, logSetResult, startSession } from '@spark/api';
import type { EquipmentItem, SetTarget, Workout } from '@spark/domain';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AURORA, createWorld, draftOf, MONDAY, mutation, write, type World } from './testing';

/** An assistant follows the athlete's equipment rules with nothing but the tools. Every figure is made up. */

let world: World;
beforeEach(async () => {
  world = await createWorld();
});
afterEach(() => world.close());

const BALLS = { type: 'fixed' as const, unit: 'lb' as const, loads: [10, 25] };
const EQUIPMENT: EquipmentItem[] = [
  { equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads: [15, 30, 55], singles: [55] } },
  { equipment: 'medicine-ball', loading: BALLS },
  { equipment: 'box', heights: { unit: 'in', values: [12, 18] } },
];

const sets = (id: string, exercise: string, rounds: number, spec: Partial<SetTarget>): SetTarget[] =>
  Array.from({ length: rounds }, (_, i) => ({ id: `${id}-${i + 1}`, exercise, reps: 3, restSeconds: 0, energy: 'excited', targetRpe: 6, ...spec }));

function day({ jump = 12, pair = 30, slam = 10 } = {}): Workout {
  const hands = { load: { value: pair, unit: 'lb', basis: 'per-hand' } } as const;
  return {
    schemaVersion: 1,
    id: 'equipment-day',
    name: 'Synthetic kettlebell day',
    equipment: ['kettlebell', 'medicine-ball', 'box'],
    blocks: [
      {
        id: 'jumps',
        type: 'solo',
        rounds: 2,
        movements: [{ id: 'jump', exercise: 'jump.box.bodyweight', sets: sets('jump', 'jump.box.bodyweight', 2, { restSeconds: 60, boxHeight: { value: jump, unit: 'in' }, cues: ['Step down'] }) }],
      },
      {
        id: 'complex',
        type: 'circuit',
        rounds: 2,
        transitionSeconds: 0,
        roundRestSeconds: 90,
        movements: ['clean.double.kettlebell', 'squat.front.double-kettlebell', 'press.double.kettlebell'].map((exercise, i) => ({ id: `kb-${i}`, exercise, sets: sets(`kb-${i}`, exercise, 2, hands) })),
      },
      {
        id: 'heavy',
        type: 'superset',
        rounds: 2,
        transitionSeconds: 15,
        roundRestSeconds: 60,
        movements: [
          { id: 'swing', exercise: 'swing.two-hand.kettlebell', sets: sets('swing', 'swing.two-hand.kettlebell', 2, { load: { value: 55, unit: 'lb', basis: 'total' } }) },
          { id: 'slam', exercise: 'slam.overhead.medicine-ball', sets: sets('slam', 'slam.overhead.medicine-ball', 2, { load: { value: slam, unit: 'lb', basis: 'total' } }) },
        ],
      },
    ],
  };
}

it('respects pairs, slam ratings and box heights, and sees how landings went', async () => {
  const { call } = await world.connect(AURORA.subject);
  const { revision: _, updatedAt: __, ...profile } = AURORA.profile;
  const save = (equipment: EquipmentItem[], revision: number) => call('update_profile', { profile: { ...profile, equipment }, ...write(revision) });
  expect((await save(EQUIPMENT, 1)).error).toBeUndefined();

  const draft = draftOf();
  const on = draft.schedule.find(({ id }) => id === 'day-4')!;
  const phase = (workout: Workout) => ({ ...draft, workouts: [...draft.workouts, workout], schedule: draft.schedule.map((entry) => (entry === on ? { ...on, workoutId: workout.id } : entry)) });
  const found = async (workout: Workout) => {
    const { data } = await call('evaluate_workout', { phase: phase(workout) });
    expect(data.valid, JSON.stringify(data.issues)).toBe(true);
    const mine = `workouts[${draft.workouts.length}]`;
    return (data.diagnostics as { path: string; severity: string; code: string }[]).filter(({ path, severity }) => path.startsWith(mine) && severity !== 'info').map(({ code }) => code);
  };

  // Slams wait for an answer.
  const brief = await call('get_coaching_brief');
  expect((brief.data.flags as { code: string }[]).map(({ code }) => code)).toContain('slam_rating_unknown');
  expect(await found(day())).toEqual(['slam_rating_unknown']);
  await save(EQUIPMENT.map((item) => (item.equipment === 'medicine-ball' ? { ...item, loading: { ...BALLS, slamRated: [10] } } : item)), 2);
  expect(await found(day())).toEqual([]);

  // One heavy bell cannot be two, an unrated ball is not slammed, and there is no 16 in box.
  expect(new Set(await found(day({ pair: 55 })))).toEqual(new Set(['load_not_feasible']));
  expect(new Set(await found(day({ slam: 25 })))).toEqual(new Set(['load_not_feasible']));
  expect(new Set(await found(day({ jump: 16 })))).toEqual(new Set(['height_not_available']));

  // Leaving out the weight does not make an impossible movement possible.
  const unloaded = (workout: Workout, exercise: string, change: Partial<SetTarget> = {}): Workout => ({
    ...workout,
    blocks: workout.blocks.map((block) => ({
      ...block,
      movements: block.movements.map((movement) => ({
        ...movement,
        sets: movement.sets.map((target) => (target.exercise === exercise ? { ...target, load: undefined, ...change } : target)),
      })),
    })),
  });
  const SLAM = 'slam.overhead.medicine-ball';
  const PRESS = 'press.double.kettlebell';
  const timedSlams = unloaded(day(), SLAM, { reps: undefined, durationSeconds: 20 });
  expect(await found(timedSlams)).toEqual([]);
  await save(EQUIPMENT.map((item) => (item.equipment === 'medicine-ball' ? { ...item, loading: { ...BALLS, slamRated: [] } } : item)), 3);
  expect(await found(timedSlams)).toEqual(['equipment_unavailable']);
  const allSingle = EQUIPMENT.map((item) => (item.loading?.type === 'fixed' ? { ...item, loading: { ...item.loading, ...(item.equipment === 'kettlebell' ? { singles: item.loading.loads } : { slamRated: [10] }) } } : item));
  await save(allSingle, 4);
  const presses = unloaded(day(), PRESS);
  presses.blocks = presses.blocks.map((block) => (block.id === 'complex' ? { id: block.id, type: 'solo' as const, rounds: block.rounds, movements: block.movements.filter(({ exercise }) => exercise === PRESS) } : block));
  expect(await found(presses)).toEqual(['equipment_unavailable']);
  await save(EQUIPMENT.map((item) => (item.equipment === 'medicine-ball' ? { ...item, loading: { ...BALLS, slamRated: [10] } } : item)), 5);

  // The athlete jumps, and one landing hurts.
  expect((await call('publish_phase', { phase: phase(day({ jump: 18 })), ...write(0) })).error).toBeUndefined();
  world.state.now = new Date(MONDAY);
  const { store, ctx } = await world.app(AURORA.subject);
  await startSession(store, mutation(0, { sessionId: 'session-1', phaseId: 'phase-1', occurrenceId: 'day-4' }), ctx());
  await logSetResult(store, 'session-1', 'jump-1', mutation(0, {}), ctx());
  await correctSetResult(store, 'session-1', 'jump-1', mutation(1, { actual: { boxHeight: { value: 12, unit: 'in' }, flags: ['discomfort'], feedback: 'Synthetic: calf felt tight' } }), ctx());

  const history = await call('get_exercise_history', { exercise: 'jump.box.bodyweight' });
  const jumped = (history.data.history as { value: { sets: { target: object; performance: object }[] }[] }).value[0]!.sets[0];
  expect(jumped).toMatchObject({ target: { boxHeight: { value: 18 } }, performance: { boxHeight: { value: 12, unit: 'in' }, flags: ['discomfort'] } });
  const next = { ...day({ jump: 18 }), id: 'next-day' };
  const occurrenceId = draft.schedule.find(({ date }) => date > on.date)!.id;
  const later = await call('evaluate_workout', { phaseId: 'phase-1', changes: [{ occurrenceId, workout: next }] });
  expect(later.data.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'discomfort', severity: 'warning' })]));
});

it('takes a load for a box only from work on that box', async () => {
  const STEP_UP = 'step-up.box.dumbbell';
  const { call } = await world.connect(AURORA.subject);
  const { revision: _, updatedAt: __, ...profile } = AURORA.profile;
  const equipment: EquipmentItem[] = [{ equipment: 'dumbbells', loading: { type: 'steps', unit: 'lb', min: 5, max: 50, step: 5 } }, { equipment: 'box', heights: { unit: 'in', values: [12, 18] } }];
  expect((await call('update_profile', { profile: { ...profile, equipment }, ...write(1) })).error).toBeUndefined();

  const steps = (id: string, height: number, value: number): Workout => ({
    schemaVersion: 1,
    id,
    name: 'Synthetic step-ups',
    equipment: ['dumbbells', 'box'],
    blocks: [
      {
        id: 'steps',
        type: 'solo',
        rounds: 2,
        movements: [{ id: 'step', exercise: STEP_UP, sets: sets('step', STEP_UP, 2, { reps: 6, restSeconds: 90, targetRpe: 7, load: { value, unit: 'lb', basis: 'per-hand' }, boxHeight: { value: height, unit: 'in' } }) }],
      },
    ],
  });
  const draft = draftOf();
  const on = draft.schedule.find(({ id }) => id === 'day-4')!;
  const phase = { ...draft, workouts: [...draft.workouts, steps('step-day', 18, 25)], schedule: draft.schedule.map((entry) => (entry === on ? { ...on, workoutId: 'step-day' } : entry)) };
  expect((await call('publish_phase', { phase, ...write(0) })).error).toBeUndefined();

  // Planned on 18 in, done on 12 in.
  world.state.now = new Date(MONDAY);
  const { store, ctx } = await world.app(AURORA.subject);
  await startSession(store, mutation(0, { sessionId: 'session-1', phaseId: 'phase-1', occurrenceId: 'day-4' }), ctx());
  for (const id of ['step-1', 'step-2']) await logSetResult(store, 'session-1', id, mutation(0, { actual: { boxHeight: { value: 12, unit: 'in' } } }), ctx());

  const ask = (boxHeight?: object) => ({ exercise: STEP_UP, sets: 2, reps: 6, restSeconds: 90, targetRpe: 7, ...(boxHeight && { boxHeight }) });
  const targets = await call('get_target_weights', { requests: [ask({ value: 12, unit: 'in' }), ask({ value: 18, unit: 'in' }), ask()] });
  expect(targets.data.candidates).toMatchObject([
    { candidate: { status: 'available', value: 25 }, scheme: { boxHeight: { value: 12, unit: 'in' } } },
    { candidate: { status: 'insufficient', missing: { code: 'no_observations' } } },
    { candidate: { status: 'insufficient', missing: { code: 'no_observations' } } },
  ]);
  expect((await call('get_target_weights', { requests: [{ ...ask({ value: 12, unit: 'in' }), exercise: 'bench.flat.barbell' }] })).error).toMatchObject({ code: 'validation_failed' });

  const occurrenceId = draft.schedule.find(({ date }) => date > on.date)!.id;
  const evaluate = async (height: number) => {
    const { data } = await call('evaluate_workout', { phaseId: 'phase-1', changes: [{ occurrenceId, workout: steps('next-steps', height, 45) }] });
    return (data.diagnostics as { code: string }[]).map(({ code }) => code);
  };
  expect(await evaluate(12)).toContain('load_above_evidence');
  const unseen = await evaluate(18);
  expect(unseen).toContain('insufficient_evidence');
  expect(unseen).not.toContain('load_above_evidence');
});
