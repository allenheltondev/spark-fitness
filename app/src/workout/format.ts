import { formatBoxHeight, formatLoad, getExercise, type Equipment, type ExerciseId, type Movement, type SetTarget } from '@spark/domain';

export const exerciseName = (id: ExerciseId) => getExercise(id)?.name ?? id;

const EQUIPMENT_LABELS: Record<Equipment, string> = {
  barbell: 'Barbell',
  rack: 'Rack',
  bench: 'Bench',
  dumbbells: 'Dumbbells',
  kettlebell: 'Kettlebell',
  'medicine-ball': 'Medicine ball',
  'battle-ropes': 'Battle ropes',
  'pull-up-bar': 'Pull-up bar',
  'dip-bars': 'Dip bars',
  'cable-machine': 'Cable machine',
  'resistance-band': 'Resistance band',
  rower: 'Rower',
  treadmill: 'Treadmill',
  bike: 'Bike',
  sled: 'Sled',
  'jump-rope': 'Jump rope',
  box: 'Box',
  tire: 'Tire',
};
export const equipmentLabel = (item: Equipment) => EQUIPMENT_LABELS[item];

export function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ''}`;
}

export function formatMeasure(target: SetTarget): string {
  if (target.reps !== undefined) return `${target.reps} ${target.reps === 1 ? 'rep' : 'reps'}`;
  if (target.durationSeconds !== undefined) return formatSeconds(target.durationSeconds);
  return `${target.distance!.value} ${target.distance!.unit}`;
}

const distinct = (values: string[]) => [...new Set(values)];

/** One line for a movement, e.g. `3 × 5 reps · 100 lb` or `8 / 5 / 5 / 3 reps · 95 lb to 195 lb`. */
export function summarizeTargets({ sets }: Movement): string {
  const measures = sets.map(formatMeasure);
  let measure: string;
  if (distinct(measures).length === 1) measure = `${sets.length} × ${measures[0]!}`;
  else if (sets.every((set) => set.reps !== undefined)) measure = `${sets.map((set) => set.reps).join(' / ')} reps`;
  else measure = measures.join(' / ');
  const loads = distinct(sets.flatMap((set) => (set.load ? [formatLoad(set.load)] : [])));
  const boxes = distinct(sets.flatMap((set) => (set.boxHeight ? [formatBoxHeight(set.boxHeight)] : [])));
  if (boxes.length > 0) measure += ` · ${boxes.join(', ')}`;
  if (loads.length === 0) return measure;
  return `${measure} · ${loads.length === 1 ? loads[0]! : `${loads[0]!} to ${loads.at(-1)!}`}`;
}
