import { createContext, useContext, useLayoutEffect } from 'react';

/** Registers one active training view; returns the release function. */
export const TrainingContext = createContext<(() => () => void) | undefined>(undefined);

/** Hides bottom navigation while the calling component is mounted and `active`. */
export function useTrainingMode(active = true): void {
  const enter = useContext(TrainingContext);
  if (!enter) throw new Error('useTrainingMode must be used inside <App>');
  useLayoutEffect(() => (active ? enter() : undefined), [active, enter]);
}
