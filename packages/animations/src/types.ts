/** Programmed effort for a set. TODO(domain): alias to the `@spark/domain` energy type once it settles. */
export const ENERGIES = ['chill', 'excited', 'determined', 'ember', 'ignition'] as const;
export type Energy = (typeof ENERGIES)[number];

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
