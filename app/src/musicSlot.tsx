import { deleteDB } from 'idb';
import { Component, createContext, useContext, type ReactNode } from 'react';

/** How hard the coming work is, as far as choosing music goes. */
export type MusicMood = 'easy' | 'working' | 'all-out';

/** What an optional music module puts on screen. Training knows this much about music and no more. */
export interface MusicViews {
  /** With a mood when the effort is about to change, to offer other music. What plays goes on until the athlete taps. */
  player: (next?: MusicMood) => ReactNode;
  settings: ReactNode;
  /** Offers music before a workout. Nothing plays until the athlete taps it. */
  start: (mood: MusicMood) => ReactNode;
}

export const MusicContext = createContext<MusicViews | null>(null);

/** Playback above the primary actions. Empty, and silent, unless this build has a music module. */
export const MusicSlot = ({ next }: { next?: MusicMood | undefined }) => useContext(MusicContext)?.player(next) ?? null;
export const MusicSettingsSlot = () => useContext(MusicContext)?.settings ?? null;
export const MusicStartSlot = ({ mood }: { mood: MusicMood }) => useContext(MusicContext)?.start(mood) ?? null;

export const MUSIC_DATABASE = 'spark-music';
/** Here, so that a signed-out app or a build without music can delete what an earlier one kept. */
export const forgetMusic = async (): Promise<void> => {
  if (typeof indexedDB !== 'undefined') await deleteDB(MUSIC_DATABASE);
};

/** Music that fails to load or draw goes away, and everything around it stays. */
export class MusicBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
