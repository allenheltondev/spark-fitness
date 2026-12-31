import type { Equipment, Exercise, ExerciseId, ExerciseLookup } from './exercise';

type Extras = Partial<Pick<Exercise, 'rangeOfMotion' | 'tempo' | 'implementCount' | 'strengthLift' | 'measures'>>;

function define(
  id: ExerciseId,
  name: string,
  loadBasis: Exercise['loadBasis'],
  equipment: Equipment[],
  extras: Extras = {},
): Exercise {
  return { id, name, equipment, rangeOfMotion: 'full', tempo: 'standard', loadBasis, measures: ['reps'], ...extras };
}

/** Built-in movements. An ID's meaning is permanent: change a movement by adding a variant. */
export const EXERCISE_CATALOG: readonly Exercise[] = [
  define('bench.flat.barbell', 'Bench press', 'total', ['barbell', 'bench', 'rack'], { strengthLift: 'bench' }),
  define('bench.flat.barbell.paused', 'Paused bench press', 'total', ['barbell', 'bench', 'rack'], { tempo: 'paused' }),
  define('squat.back.barbell', 'Back squat', 'total', ['barbell', 'rack'], { strengthLift: 'squat' }),
  define('squat.back.barbell.paused', 'Paused back squat', 'total', ['barbell', 'rack'], { tempo: 'paused' }),
  define('deadlift.conventional.barbell', 'Deadlift', 'total', ['barbell'], { strengthLift: 'deadlift' }),
  define('deadlift.deficit.barbell', 'Deficit deadlift', 'total', ['barbell'], { rangeOfMotion: 'deficit' }),
  define('deadlift.romanian.barbell', 'Romanian deadlift', 'total', ['barbell']),
  define('press.overhead.barbell', 'Overhead press', 'total', ['barbell', 'rack']),
  define('row.bent-over.barbell', 'Barbell row', 'total', ['barbell']),
  define('bench.flat.dumbbell', 'Dumbbell bench press', 'per-hand', ['dumbbells', 'bench'], { implementCount: 2 }),
  define('bench.incline.dumbbell', 'Incline DB press', 'per-hand', ['dumbbells', 'bench'], { implementCount: 2 }),
  define('row.bent-over.dumbbell', 'DB row', 'per-hand', ['dumbbells'], { implementCount: 2 }),
  define('row.single-arm.dumbbell', 'Single-arm DB row', 'per-hand', ['dumbbells', 'bench'], { implementCount: 1 }),
  define('lunge.walking.dumbbell', 'DB walking lunge', 'per-hand', ['dumbbells'], {
    implementCount: 2,
    measures: ['reps', 'distance'],
  }),
  define('carry.farmer.dumbbell', 'Farmer carry', 'per-hand', ['dumbbells'], {
    implementCount: 2,
    measures: ['distance', 'duration'],
  }),
  define('squat.goblet.kettlebell', 'Goblet squat', 'total', ['kettlebell']),
  define('swing.two-hand.kettlebell', 'KB swing', 'total', ['kettlebell'], { measures: ['reps', 'duration'] }),
  define('slam.overhead.medicine-ball', 'Ball slam', 'total', ['medicine-ball'], { measures: ['reps', 'duration'] }),
  define('row.seated.cable', 'Cable row', 'total', ['cable-machine']),
  define('pull-up.strict.bodyweight', 'Pull-up', 'bodyweight', ['pull-up-bar']),
  define('dip.parallel.bodyweight', 'Dip', 'bodyweight', ['dip-bars']),
  define('push-up.standard.bodyweight', 'Push-up', 'bodyweight', [], { measures: ['reps', 'duration'] }),
  define('plank.front.bodyweight', 'Plank', 'bodyweight', [], { measures: ['duration'] }),
  define('jump.box.bodyweight', 'Box jump', 'bodyweight', ['box']),
  define('pull-apart.standing.band', 'Band pull-apart', 'none', ['resistance-band']),
  define('ropes.alternating.battle-ropes', 'Battle ropes', 'none', ['battle-ropes'], { measures: ['duration'] }),
  define('row.steady.rower', 'Row erg', 'none', ['rower'], { measures: ['distance', 'duration'] }),
  define('run.steady.treadmill', 'Treadmill run', 'none', ['treadmill'], { measures: ['distance', 'duration'] }),
  define('bike.steady.bike', 'Bike', 'none', ['bike'], { measures: ['distance', 'duration'] }),
  define('push.sled.sled', 'Sled push', 'total', ['sled'], { measures: ['distance', 'duration'] }),
  define('jump-rope.standard.rope', 'Jump rope', 'none', ['jump-rope'], { measures: ['duration', 'reps'] }),

  // Barbell strength and power
  define('bench.close-grip.barbell', 'Close-grip bench press', 'total', ['barbell', 'bench', 'rack']),
  define('bench.incline.barbell', 'Incline bench press', 'total', ['barbell', 'bench', 'rack']),
  define('press.push.barbell', 'Push press', 'total', ['barbell', 'rack']),
  define('squat.front.barbell', 'Front squat', 'total', ['barbell', 'rack']),
  define('hip-thrust.bench.barbell', 'Hip thrust', 'total', ['barbell', 'bench']),
  define('clean.power.barbell', 'Power clean', 'total', ['barbell']),
  define('clean.hang-power.barbell', 'Hang power clean', 'total', ['barbell']),
  define('thruster.standing.barbell', 'Thruster', 'total', ['barbell']),

  // Shoulders, arms, back and calves
  define('press.overhead.dumbbell', 'DB shoulder press', 'per-hand', ['dumbbells'], { implementCount: 2 }),
  define('raise.lateral.dumbbell', 'Lateral raise', 'per-hand', ['dumbbells'], { implementCount: 2 }),
  define('raise.rear-delt.dumbbell', 'Rear delt raise', 'per-hand', ['dumbbells'], { implementCount: 2 }),
  define('fly.flat.dumbbell', 'DB fly', 'per-hand', ['dumbbells', 'bench'], { implementCount: 2 }),
  define('curl.standing.barbell', 'Barbell curl', 'total', ['barbell']),
  define('curl.standing.dumbbell', 'DB curl', 'per-hand', ['dumbbells'], { implementCount: 2 }),
  define('curl.hammer.dumbbell', 'Hammer curl', 'per-hand', ['dumbbells'], { implementCount: 2 }),
  define('curl.incline.dumbbell', 'Incline DB curl', 'per-hand', ['dumbbells', 'bench'], { implementCount: 2 }),
  define('extension.lying.barbell', 'Lying triceps extension', 'total', ['barbell', 'bench']),
  define('extension.overhead.dumbbell', 'Overhead triceps extension', 'per-hand', ['dumbbells'], { implementCount: 1 }),
  define('pushdown.standing.band', 'Band pushdown', 'none', ['resistance-band']),
  define('face-pull.standing.band', 'Band face pull', 'none', ['resistance-band']),
  define('chin-up.strict.bodyweight', 'Chin-up', 'bodyweight', ['pull-up-bar']),
  define('split-squat.rear-foot-elevated.dumbbell', 'Bulgarian split squat', 'per-hand', ['dumbbells', 'bench'], { implementCount: 2 }),
  define('step-up.box.dumbbell', 'DB step-up', 'per-hand', ['dumbbells', 'box'], { implementCount: 2 }),
  define('calf-raise.standing.dumbbell', 'Standing calf raise', 'per-hand', ['dumbbells'], { implementCount: 2 }),
  define('calf-raise.single-leg.dumbbell', 'Single-leg calf raise', 'per-hand', ['dumbbells'], { implementCount: 1 }),
  define('calf-raise.standing.bodyweight', 'Bodyweight calf raise', 'bodyweight', [], { measures: ['reps', 'duration'] }),
  define('tibialis-raise.standing.bodyweight', 'Tibialis raise', 'bodyweight', []),

  // Kettlebells and carries
  define('swing.single-arm.kettlebell', 'Single-arm KB swing', 'total', ['kettlebell'], { measures: ['reps', 'duration'] }),
  define('clean.single-arm.kettlebell', 'KB clean', 'total', ['kettlebell']),
  define('snatch.single-arm.kettlebell', 'KB snatch', 'total', ['kettlebell'], { measures: ['reps', 'duration'] }),
  define('press.single-arm.kettlebell', 'KB press', 'total', ['kettlebell']),
  define('clean-and-press.single-arm.kettlebell', 'KB clean and press', 'total', ['kettlebell']),
  define('clean.double.kettlebell', 'Double KB clean', 'per-hand', ['kettlebell'], { implementCount: 2 }),
  define('press.double.kettlebell', 'Double KB press', 'per-hand', ['kettlebell'], { implementCount: 2 }),
  define('squat.front.double-kettlebell', 'Double KB front squat', 'per-hand', ['kettlebell'], { implementCount: 2 }),
  define('row.single-arm.kettlebell', 'Single-arm KB row', 'total', ['kettlebell']),
  define('lunge.reverse.kettlebell', 'KB reverse lunge', 'total', ['kettlebell']),
  define('deadlift.single-leg.kettlebell', 'Single-leg KB deadlift', 'total', ['kettlebell']),
  define('get-up.turkish.kettlebell', 'Turkish get-up', 'total', ['kettlebell']),
  define('carry.farmer.kettlebell', 'KB farmer carry', 'per-hand', ['kettlebell'], { implementCount: 2, measures: ['distance', 'duration'] }),
  define('carry.suitcase.kettlebell', 'KB suitcase carry', 'per-hand', ['kettlebell'], { implementCount: 1, measures: ['distance', 'duration'] }),
  define('carry.suitcase.dumbbell', 'DB suitcase carry', 'per-hand', ['dumbbells'], { implementCount: 1, measures: ['distance', 'duration'] }),

  // Jumps, throws and conditioning
  define('jump.broad.bodyweight', 'Broad jump', 'bodyweight', [], { measures: ['reps', 'distance'] }),
  define('jump.vertical.bodyweight', 'Vertical jump', 'bodyweight', []),
  define('jump.pogo.bodyweight', 'Pogo hop', 'bodyweight', [], { measures: ['reps', 'duration'] }),
  define('push-up.plyometric.bodyweight', 'Plyo push-up', 'bodyweight', []),
  define('throw.chest-pass.medicine-ball', 'Chest pass', 'total', ['medicine-ball']),
  define('throw.rotational.medicine-ball', 'Rotational throw', 'total', ['medicine-ball']),
  define('throw.overhead.medicine-ball', 'Overhead throw', 'total', ['medicine-ball']),
  define('throw.scoop.medicine-ball', 'Scoop toss', 'total', ['medicine-ball']),
  define('carry.bear-hug.medicine-ball', 'Bear-hug carry', 'total', ['medicine-ball'], { measures: ['distance', 'duration'] }),
  define('ropes.slam.battle-ropes', 'Battle rope slam', 'none', ['battle-ropes'], { measures: ['duration', 'reps'] }),
  define('bike.sprint.bike', 'Bike sprint', 'none', ['bike'], { measures: ['duration', 'distance'] }),
  define('flip.standing.tire', 'Tire flip', 'none', ['tire'], { measures: ['reps', 'duration'] }),

  // Core
  define('leg-raise.hanging.bodyweight', 'Hanging leg raise', 'bodyweight', ['pull-up-bar']),
  define('plank.side.bodyweight', 'Side plank', 'bodyweight', [], { measures: ['duration'] }),
  define('hollow-hold.supine.bodyweight', 'Hollow hold', 'bodyweight', [], { measures: ['duration'] }),
  define('dead-bug.supine.bodyweight', 'Dead bug', 'bodyweight', [], { measures: ['reps', 'duration'] }),
  define('sit-up.standard.medicine-ball', 'Medicine ball sit-up', 'total', ['medicine-ball']),
  define('twist.seated.medicine-ball', 'Seated twist', 'total', ['medicine-ball'], { measures: ['reps', 'duration'] }),
];

export const EXERCISES_BY_ID: ExerciseLookup = new Map(EXERCISE_CATALOG.map((exercise) => [exercise.id, exercise]));

export function getExercise(id: ExerciseId): Exercise | undefined {
  return EXERCISES_BY_ID.get(id);
}
