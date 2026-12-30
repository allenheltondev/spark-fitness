import { propForExercise, restPreviewEnergy, Spark } from '@spark/animations';
import type { WorkoutStep } from '@spark/domain';

/** Shown for the length of the clip, then Spark goes back to what the set or rest calls for. */
export interface Celebration {
  key: string;
  energy: WorkoutStep['target']['energy'];
}

export function SetSpark({ step, celebration, size }: { step: WorkoutStep; celebration: Celebration | undefined; size: string }) {
  if (celebration) return <RecordSpark celebration={celebration} size={size} />;
  const { energy, exercise } = step.target;
  return <Spark energy={energy} emotion={energy === 'chill' ? 'happy' : 'focused'} prop={propForExercise(exercise)} size={size} />;
}

export function RestSpark({ next, remainingMs, paused, celebration, size }: {
  next: WorkoutStep;
  remainingMs: number;
  paused: boolean;
  celebration: Celebration | undefined;
  size: string;
}) {
  if (celebration) return <RecordSpark celebration={celebration} size={size} />;
  const { energy, previewing } = restPreviewEnergy({ remainingMs, restingEnergy: 'chill', nextEnergy: next.target.energy });
  if (paused || !previewing) return <Spark energy="chill" emotion="happy" size={size} />;
  return <Spark energy={energy} emotion="focused" prop={propForExercise(next.target.exercise)} size={size} />;
}

const RecordSpark = ({ celebration, size }: { celebration: Celebration; size: string }) => (
  <Spark energy={celebration.energy} emotion="proud" clipId="record-sneeze" playKey={celebration.key} size={size} />
);
