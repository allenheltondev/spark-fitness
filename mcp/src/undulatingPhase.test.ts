import { addDays, EXERCISES_BY_ID, type Block, type Energy, type Load, type Phase, type PhaseDraft, type SetTarget, type Workout } from '@spark/domain';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AURORA, createWorld, plan, read, write, type World } from './testing';

/** A coach's whole loop for eight weeks that alternate athletic and strength work. Every figure is made up. */

let world: World;
beforeEach(async () => {
  world = await createWorld();
});
afterEach(() => world.close());

const START = '2026-01-05';
const PROFILE = {
  schemaVersion: 1,
  timeZone: 'America/Chicago',
  preferredUnit: 'lb',
  preferredLengthUnit: 'in',
  equipment: [
    { equipment: 'barbell', loading: { type: 'plates', unit: 'lb', bar: 45, plates: [45, 25, 10, 5, 2.5].map((weight) => ({ weight, pairs: weight === 45 ? 3 : 1 })) } },
    { equipment: 'dumbbells', loading: { type: 'steps', unit: 'lb', min: 5, max: 50, step: 5 } },
    { equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads: [25, 35, 60], singles: [60] } },
    { equipment: 'box', heights: { unit: 'in', values: [12, 18] } },
    { equipment: 'tire', note: 'Synthetic: outdoors, warm weather only' },
    // The athlete has not said how heavy it is.
    { equipment: 'medicine-ball' },
    ...['rack', 'bench', 'pull-up-bar', 'battle-ropes', 'bike', 'resistance-band'].map((equipment) => ({ equipment })),
  ],
  availability: { sessionMinutes: 60, days: ['mon', 'tue', 'wed', 'thu', 'fri'].map((day) => ({ day, from: '06:00', to: '07:00' })) },
  goals: 'Synthetic: more explosive, keep strength.',
  restrictions: 'Synthetic: add jumps slowly.',
  preferences: 'Synthetic: likes benchmarks. Tire outdoors in warm weather only.',
  background: 'Synthetic: three strength phases done. Reference, not a max: bench 100 lb for 4 x 3.',
};

type Move = [exercise: string, amount: Partial<SetTarget>, load?: number];

function sets(id: string, [exercise, amount, value]: Move, rounds: number, rest: number, energy: Energy, timed: boolean): SetTarget[] {
  const { loadBasis } = EXERCISES_BY_ID.get(exercise)!;
  const load: Load | undefined = value === undefined || loadBasis === 'none' ? undefined : { value, unit: 'lb', basis: loadBasis };
  return Array.from({ length: rounds }, (_, i) => ({
    id: `${id}-s${i + 1}`,
    exercise,
    ...amount,
    ...(load && { load }),
    restSeconds: timed ? 0 : rest,
    targetRpe: energy === 'ignition' ? 9 : energy === 'determined' ? 8 : 6,
    energy: energy === 'ignition' && i < rounds - 1 ? 'determined' : energy,
    cues: ['Synthetic cue: brace, move fast and stop while the reps look good'],
  }));
}

function solo(id: string, rounds: number, rest: number, energy: Energy, move: Move, intervalSeconds?: number): Block {
  const timed = intervalSeconds !== undefined;
  return { id, type: 'solo', rounds, ...(timed && { intervalSeconds }), movements: [{ id: `${id}-m`, exercise: move[0], sets: sets(id, move, rounds, rest, energy, timed) }] };
}

function group(id: string, type: 'superset' | 'circuit', rounds: number, rest: number, moves: Move[], intervalSeconds?: number): Block {
  const movements = moves.map((move, i) => ({ id: `${id}-m${i}`, exercise: move[0], sets: sets(`${id}-${i}`, move, rounds, 0, 'excited', true) }));
  return { id, type, rounds, transitionSeconds: 0, roundRestSeconds: rest, movements, ...(intervalSeconds !== undefined && { intervalSeconds }) };
}

const reps = (count: number) => ({ reps: count });
const seconds = (durationSeconds: number) => ({ durationSeconds });

const ATHLETIC: Block[][] = [
  [
    solo('throw', 4, 60, 'excited', ['throw.chest-pass.medicine-ball', reps(5)]),
    solo('main', 4, 150, 'ignition', ['press.push.barbell', reps(3), 95]),
    group('upper', 'superset', 3, 60, [['bench.incline.dumbbell', reps(8), 30], ['chin-up.strict.bodyweight', reps(5), 10]]),
    group('emom', 'circuit', 8, 60, [['swing.two-hand.kettlebell', reps(8), 35], ['push-up.plyometric.bodyweight', reps(4)]], 60),
    group('delts', 'superset', 3, 45, [['raise.lateral.dumbbell', reps(12), 10], ['raise.rear-delt.dumbbell', reps(12), 10]]),
  ],
  [
    solo('jump', 5, 60, 'excited', ['jump.box.bodyweight', reps(3)]),
    solo('main', 4, 150, 'ignition', ['clean.hang-power.barbell', reps(3), 95]),
    solo('squat', 3, 150, 'determined', ['squat.front.barbell', reps(5), 95]),
    group('calves', 'superset', 3, 45, [['calf-raise.standing.dumbbell', reps(15), 30], ['tibialis-raise.standing.bodyweight', reps(15)]]),
    group('core', 'circuit', 3, 45, [['leg-raise.hanging.bodyweight', reps(8)], ['plank.side.bodyweight', seconds(30)]]),
  ],
  [
    solo('row', 4, 120, 'determined', ['row.bent-over.barbell', reps(6), 95]),
    solo('carry', 4, 90, 'determined', ['carry.farmer.dumbbell', { distance: { value: 40, unit: 'yd' } }, 50]),
    solo('suitcase', 3, 60, 'excited', ['carry.suitcase.kettlebell', { distance: { value: 40, unit: 'yd' } }, 35]),
    group('ropes', 'circuit', 5, 60, [['ropes.slam.battle-ropes', seconds(20)], ['slam.overhead.medicine-ball', reps(6)]], 60),
  ],
  [
    group('complex', 'circuit', 4, 120, [['clean.single-arm.kettlebell', reps(5), 25], ['press.single-arm.kettlebell', reps(5), 25], ['squat.goblet.kettlebell', reps(5), 35]]),
    group('arms', 'superset', 4, 60, [['curl.standing.barbell', reps(8), 50], ['extension.overhead.dumbbell', reps(10), 25]]),
    group('pump', 'superset', 3, 45, [['curl.hammer.dumbbell', reps(12), 20], ['pushdown.standing.band', reps(15)]]),
    solo('get-up', 3, 60, 'determined', ['get-up.turkish.kettlebell', reps(2), 25]),
  ],
  [
    solo('broad', 4, 90, 'determined', ['jump.broad.bodyweight', reps(2)]),
    solo('sprint', 6, 90, 'ignition', ['bike.sprint.bike', seconds(20)]),
    group('timed', 'circuit', 3, 60, [['swing.two-hand.kettlebell', seconds(30), 35], ['ropes.alternating.battle-ropes', seconds(30)], ['plank.front.bodyweight', seconds(30)]]),
  ],
];

const STRENGTH: Block[][] = [
  [
    solo('main', 5, 180, 'ignition', ['bench.flat.barbell', reps(3), 135]),
    solo('close', 3, 120, 'determined', ['bench.close-grip.barbell', reps(6), 95]),
    group('chest', 'superset', 3, 60, [['fly.flat.dumbbell', reps(12), 20], ['extension.lying.barbell', reps(10), 50]]),
  ],
  [
    solo('squat', 5, 180, 'ignition', ['squat.back.barbell', reps(3), 155]),
    solo('pull', 3, 180, 'determined', ['deadlift.conventional.barbell', reps(4), 185]),
    solo('split', 3, 90, 'determined', ['split-squat.rear-foot-elevated.dumbbell', reps(8), 25]),
    solo('calves', 4, 60, 'determined', ['calf-raise.single-leg.dumbbell', reps(12), 25]),
  ],
  [
    solo('chin', 5, 150, 'determined', ['chin-up.strict.bodyweight', reps(4), 15]),
    solo('row', 4, 120, 'determined', ['row.single-arm.dumbbell', reps(8), 45]),
    group('biceps', 'superset', 3, 60, [['curl.incline.dumbbell', reps(10), 20], ['face-pull.standing.band', reps(15)]]),
  ],
  [
    solo('press', 5, 150, 'determined', ['press.overhead.barbell', reps(5), 75]),
    group('delts', 'superset', 4, 60, [['raise.lateral.dumbbell', reps(12), 15], ['curl.standing.dumbbell', reps(10), 25]]),
    solo('emom', 10, 0, 'excited', ['swing.single-arm.kettlebell', reps(10), 35], 60),
  ],
  [
    solo('zone2', 1, 60, 'chill', ['bike.steady.bike', seconds(1800)]),
    group('core', 'circuit', 3, 45, [['hollow-hold.supine.bodyweight', seconds(30)], ['dead-bug.supine.bodyweight', reps(10)], ['twist.seated.medicine-ball', reps(16)]]),
  ],
];

/** Mobility, then lighter sets of the first movement that has a barbell. */
function warmUp(blocks: Block[]): Block[] {
  const lift = blocks.flatMap(({ movements }) => movements).find(({ exercise }) => exercise.endsWith('.barbell'));
  const easy: Move[] = [['jump.pogo.bodyweight', seconds(20)], ['dead-bug.supine.bodyweight', reps(8)], ['pull-apart.standing.band', reps(15)]];
  const ramp = lift && solo('ramp', 3, 60, 'chill', [lift.exercise, reps(5), 45]);
  return [group('warm', 'circuit', 2, 30, easy), ...(ramp ? [ramp] : [])].map((block) => {
    block.movements.forEach((movement) => movement.sets.forEach((target) => (target.role = 'warmup')));
    return block;
  });
}

function buildPhase(): PhaseDraft {
  const weeks = Array.from({ length: 8 }, (_, i) => i + 1);
  const workouts = weeks.flatMap((week) =>
    (week % 2 ? ATHLETIC : STRENGTH).map((main) => [...warmUp(main), ...main]).map((blocks, day): Workout => ({
      schemaVersion: 1,
      id: `w${week}-d${day + 1}`,
      name: `Synthetic week ${week}, day ${day + 1}`,
      equipment: [...new Set(blocks.flatMap((block) => block.movements.flatMap(({ exercise }) => EXERCISES_BY_ID.get(exercise)!.equipment)))],
      blocks: structuredClone(blocks),
    })),
  );
  return {
    schemaVersion: 1,
    id: 'undulating',
    name: 'Synthetic undulating phase',
    startDate: START,
    durationWeeks: 8,
    weeks: weeks.map((week) => ({ week, emphasis: week % 2 ? 'athletic' : 'strength', notes: week % 2 ? '70% athletic, 30% strength and size' : '70% strength and size, 30% athletic' })),
    workouts,
    schedule: workouts.map(({ id }, i) => ({ id: `on-${id}`, workoutId: id, date: addDays(START, Math.floor(i / 5) * 7 + (i % 5)) })),
    exceptions: [],
    recoveryDays: weeks.flatMap((week) => [5, 6].map((day) => addDays(START, (week - 1) * 7 + day))),
    benchmarks: [{ id: 'bench-8', name: 'Bench triple', exercise: 'bench.flat.barbell', date: addDays(START, 49), target: { workoutId: 'w8-d1', targetId: 'main-s5' } }],
  };
}

it('saves the profile, asks about what is unknown, and publishes 40 different days', async () => {
  const { call } = await world.connect(AURORA.subject);
  const saved = await call('update_profile', { profile: PROFILE, ...write(1) });
  expect(saved.error).toBeUndefined();
  expect(saved.data.profile).toMatchObject(PROFILE);

  const brief = await call('get_coaching_brief');
  expect(brief.data).toMatchObject({ missing: ['birthYear', 'height', 'strengthSex'], recentSessions: [] });
  const flags = (brief.data.flags as { code: string; message: string }[]).filter(({ code }) => code === 'increments_unknown');
  expect(flags).toEqual([expect.objectContaining({ message: 'No available loads recorded for: medicine-ball' })]);

  // What the athlete says about the past is context, never evidence.
  const targets = await call('get_target_weights', { requests: [{ exercise: 'bench.flat.barbell', sets: 5, reps: 3, restSeconds: 180, targetRpe: 8 }] });
  expect(targets.data.candidates).toMatchObject([{ candidate: { status: 'insufficient' } }]);
  expect((await call('list_records')).data.items).toEqual([]);

  const phase = buildPhase();
  // More than the 256 KB that a request could once hold.
  expect(JSON.stringify(phase).length).toBeGreaterThan(256 * 1024);
  const preview = await call('evaluate_workout', { phase, expectedRevision: 0 });
  expect(preview.data).toMatchObject({ valid: true, summary: { added: { length: 40 } } });
  const errors = (preview.data.diagnostics as { severity: string }[]).filter(({ severity }) => severity === 'error');
  expect([preview.data.issues, errors].flat().filter((issue) => (issue as { code: string }).code !== 'missing_load')).toEqual([]);

  const published = await call('publish_phase', { phase, ...write(0) });
  expect(published.error).toBeUndefined();
  const stored = (await call('get_phase', { phaseId: 'undulating' })).data.phase as Phase;
  const { revision: _, updatedAt: __, ...draft } = stored;
  expect(draft).toEqual(phase);
  // An edited phase goes back whole.
  expect((await call('publish_phase', { phase: { ...draft, name: 'Synthetic, revised' }, ...write(1) })).data.revision).toBe(2);
});

it('keeps training background from a coach without the sensitive permission', async () => {
  const full = await world.connect(AURORA.subject);
  await full.call('update_profile', { profile: PROFILE, ...write(1) });
  const { call } = await world.connect(AURORA.subject, [read, plan]);
  const context = await call('get_athlete_context');
  expect(context.data.withheld).toContain('background');
  expect(JSON.stringify(context.raw)).not.toContain(PROFILE.background);
  const { goals: _, restrictions: __, preferences: ___, background, ...visible } = PROFILE;
  expect((await call('update_profile', { profile: { ...visible, background }, ...write(2) })).error?.code).toBe('forbidden');
  expect((await call('update_profile', { profile: visible, ...write(2) })).error).toBeUndefined();
  expect((await full.call('get_athlete_context')).data.profile).toMatchObject({ background });
});
