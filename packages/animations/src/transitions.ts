/** Contextual rules the workout and rest-day screens apply. Pure: time and dates come from the caller. */
import { daysBetween, getExercise, type Exercise, type ExerciseId, type LocalDate } from '@spark/domain';
import type { SparkProp } from './art/SparkPose';
import { createRandom } from './selection';
import type { Energy } from './types';

/** How long before the end of rest Spark starts showing what is coming. */
export const REST_PREVIEW_MS = 15_000;

export interface RestPreview {
  energy: Energy;
  /** True while `energy` is the next set's. Extending rest past the window turns it off again. */
  previewing: boolean;
}

export function restPreviewEnergy({
  remainingMs,
  restingEnergy,
  nextEnergy,
}: {
  remainingMs: number;
  restingEnergy: Energy;
  /** Undefined when no set follows. */
  nextEnergy: Energy | undefined;
}): RestPreview {
  return nextEnergy !== undefined && remainingMs <= REST_PREVIEW_MS
    ? { energy: nextEnergy, previewing: true }
    : { energy: restingEnergy, previewing: false };
}

export interface CelebrationLog {
  /** True the first time a record is claimed, false ever after. */
  claim(recordId: string): boolean;
}

export type CelebrationStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Remembers celebrated records. `scope` must identify the signed-in athlete, because record IDs can
 * repeat between athletes. Without storage (or if it is unavailable) memory lasts for this object.
 */
export function createCelebrationLog(scope: string, storage?: CelebrationStorage): CelebrationLog {
  const key = `spark.celebrated.${scope}`;
  const seen = new Set<string>();
  const load = () => {
    try {
      const stored: unknown = JSON.parse(storage?.getItem(key) ?? '[]');
      if (Array.isArray(stored)) for (const id of stored) if (typeof id === 'string') seen.add(id);
    } catch {
      // Unreadable or corrupt storage: celebrating twice beats breaking a workout.
    }
  };
  return {
    claim(recordId) {
      load();
      if (seen.has(recordId)) return false;
      seen.add(recordId);
      try {
        storage?.setItem(key, JSON.stringify([...seen]));
      } catch {
        // Quota or private mode: the in-memory set still holds.
      }
      return true;
    },
  };
}

/** The prop matching an exercise's equipment, or `none` for a neutral pose. */
export function propForExercise(exercise: Exercise | ExerciseId | undefined): SparkProp {
  const equipment = (typeof exercise === 'string' ? getExercise(exercise) : exercise)?.equipment ?? [];
  if (equipment.includes('barbell')) return 'barbell';
  if (equipment.includes('dumbbells')) return 'dumbbell';
  if (equipment.includes('kettlebell')) return 'kettlebell';
  return 'none';
}

export const REST_DAY_SCENES = ['hammock', 'coffee', 'nap'] as const;
export type RestDayScene = (typeof REST_DAY_SCENES)[number];

/** Stable for a local date, advancing daily. The seed (per athlete) offsets where the rotation starts. */
export function restDayScene(localDate: LocalDate, seed: string | number): RestDayScene {
  const count = REST_DAY_SCENES.length;
  const offset = Math.floor(createRandom(seed)() * count);
  const day = daysBetween('2000-01-01', localDate) + offset;
  return REST_DAY_SCENES[((day % count) + count) % count]!;
}

export const restDayClipId = (scene: RestDayScene) => `rest-${scene}`;

/** The reaction to tapping Spark in this clip, if Spark is asleep in it. */
export function sleepTapClipId(clipId: string): string | undefined {
  return clipId === 'rest-hammock' || clipId === 'rest-nap' ? `${clipId}-side-eye` : undefined;
}
