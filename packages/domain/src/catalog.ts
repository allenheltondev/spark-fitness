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
];

export const EXERCISES_BY_ID: ExerciseLookup = new Map(EXERCISE_CATALOG.map((exercise) => [exercise.id, exercise]));

export function getExercise(id: ExerciseId): Exercise | undefined {
  return EXERCISES_BY_ID.get(id);
}
