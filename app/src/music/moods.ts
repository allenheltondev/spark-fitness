import type { MusicMood } from '../musicSlot';

export const MOODS: readonly { id: MusicMood; name: string; use: string }[] = [
  { id: 'easy', name: 'Easy', use: 'Warm-ups and recovery' },
  { id: 'working', name: 'Working', use: 'Most sets and circuits' },
  { id: 'all-out', name: 'All out', use: 'Top sets and finishers' },
];
