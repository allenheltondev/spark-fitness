import { Button, Card } from '@spark/ui';
import { useSyncExternalStore } from 'react';
import type { MusicController } from './controller';
import { MusicPlayer, NOTICES } from './MusicPlayer';
import { WorkoutPlaylists } from './WorkoutPlaylists';

export function MusicCard({ controller }: { controller: MusicController }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const connected = state.status === 'connected';
  return (
    <Card title="Music">
      {connected ? (
        <>
          <MusicPlayer controller={controller} compact={false} />
          <WorkoutPlaylists controller={controller} />
          <p className="settings__hint">
            This device stays connected until you disconnect or sign out. To take its access away for good, remove Spark on your Spotify
            account page.
          </p>
          <Button variant="secondary" block onClick={controller.disconnect}>
            Disconnect Spotify
          </Button>
        </>
      ) : (
        <>
          <p>A private test. Control the music already playing in your Spotify app while you train. It needs Spotify Premium.</p>
          <p className="settings__hint">
            Spark sees what is playing and can play, pause or skip when you tap. It changes playlists by itself only if you turn that on. It also reads the names of your playlists, so you can choose some to train to. Your
            connection and those choices stay encrypted on this device, and your coach never sees it.
          </p>
          <p role="status" className="settings__error">
            {state.notice && NOTICES[state.notice]}
          </p>
          <Button variant="secondary" block disabled={state.status === 'connecting'} onClick={() => void controller.connect()}>
            Connect Spotify
          </Button>
        </>
      )}
    </Card>
  );
}
