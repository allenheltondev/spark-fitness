import { EnergySchema, type Energy } from '@spark/domain';

export type { Energy };

/** Programmed effort for a set, from the domain contract. */
export const ENERGIES: readonly Energy[] = EnergySchema.options;

/** How Spark feels. Independent of energy. */
export const EMOTIONS = ['neutral', 'happy', 'focused', 'sleepy', 'proud'] as const;
export type Emotion = (typeof EMOTIONS)[number];

export const ENERGY_LABELS: Record<Energy, { name: string; cue: string }> = {
  chill: { name: 'Chill', cue: 'easy effort' },
  excited: { name: 'Excited', cue: 'ready to move' },
  determined: { name: 'Determined', cue: 'heavy load' },
  ember: { name: 'Ember', cue: 'hard effort' },
  ignition: { name: 'Ignition', cue: 'all-out effort' },
};

export function describeSpark(energy: Energy, emotion: Emotion): string {
  const { name, cue } = ENERGY_LABELS[energy];
  const mood = emotion === 'neutral' ? '' : ` Spark looks ${emotion}.`;
  return `${name}: ${cue}.${mood}`;
}
