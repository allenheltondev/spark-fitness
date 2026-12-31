import { flattenWorkout, type SetTarget, type Workout } from '@spark/domain';
import type { MusicMood } from '../musicSlot';

const MOODS: Record<SetTarget['energy'], MusicMood> = {
  chill: 'easy',
  excited: 'working',
  determined: 'working',
  ember: 'all-out',
  ignition: 'all-out',
};

/** From the effort the coach programmed. A warm-up set is easy whatever its energy. */
export const musicMood = ({ role, energy }: Pick<SetTarget, 'role' | 'energy'>): MusicMood => (role === 'warmup' ? 'easy' : MOODS[energy]);

/** What the workout opens with. */
export function openingMood(workout: Workout): MusicMood {
  const [first] = flattenWorkout(workout);
  return first ? musicMood(first.target) : 'working';
}
