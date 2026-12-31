import { Component, createContext, useContext, type ReactNode } from 'react';

/** What an optional music module puts on screen. Training knows this much about music and no more. */
export interface MusicViews {
  player: ReactNode;
  settings: ReactNode;
}

export const MusicContext = createContext<MusicViews | null>(null);

/** Playback above the primary actions. Empty, and silent, unless this build has a music module. */
export const MusicSlot = () => useContext(MusicContext)?.player ?? null;
export const MusicSettingsSlot = () => useContext(MusicContext)?.settings ?? null;

/** Music that fails to load or draw goes away, and everything around it stays. */
export class MusicBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
