import { useEffect, useState } from 'react';
import { MusicBoundary, type MusicViews } from '../musicSlot';
import { RETURN_PATH } from './authorization';
import { MusicController } from './controller';
import { MusicCard } from './MusicCard';
import { MusicPlayer } from './MusicPlayer';
import { StartMusic } from './StartMusic';
import { createSimulatedMusic } from './simulated';
import { createSpotifyMusic } from './spotify';
import { SwitchMusic } from './SwitchMusic';
import type { MusicPort } from './types';

declare global {
  interface Window {
    /** Simulated builds only, so that tests can change what the invented player does. */
    sparkMusic?: MusicPort;
  }
}

const SIMULATED = 'simulated';

function createPort(clientId: string): MusicPort {
  // Dead code in deployed builds, like the synthetic sign-in.
  if ((import.meta.env.DEV || import.meta.env.VITE_E2E_AUTH === 'dev') && clientId === SIMULATED) {
    return createSimulatedMusic();
  }
  return createSpotifyMusic({
    clientId,
    redirectUri: `${window.location.origin}${RETURN_PATH}`,
    navigate: (url) => window.location.assign(url),
  });
}

/** Loaded on its own, beside the app and never around it. Mount with a key per athlete. */
export default function Music({ clientId, subject, onReady }: { clientId: string; subject: string; onReady: (views: MusicViews | null) => void }) {
  const [{ port, controller }] = useState(() => {
    const port = createPort(clientId);
    return { port, controller: new MusicController(port, subject) };
  });
  useEffect(() => controller.start(), [controller]);
  useEffect(() => {
    if ((import.meta.env.DEV || import.meta.env.VITE_E2E_AUTH === 'dev') && clientId === SIMULATED) window.sparkMusic = port;
  }, [clientId, port]);
  useEffect(() => {
    onReady({
      player: (
        <MusicBoundary>
          <MusicPlayer controller={controller} />
        </MusicBoundary>
      ),
      settings: (
        <MusicBoundary>
          <MusicCard controller={controller} />
        </MusicBoundary>
      ),
      start: (mood) => (
        <MusicBoundary>
          <StartMusic controller={controller} mood={mood} />
        </MusicBoundary>
      ),
      change: (mood) => (
        <MusicBoundary>
          <SwitchMusic controller={controller} mood={mood} />
        </MusicBoundary>
      ),
    });
    return () => onReady(null);
  }, [controller, onReady]);
  return null;
}
