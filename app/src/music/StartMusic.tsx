import { Button, buttonClassName } from '@spark/ui';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import type { MusicMood } from '../musicSlot';
import { MUSIC_PATH } from './authorization';
import type { MusicController } from './controller';
import { MOODS } from './moods';
import { MusicPlayer, NOTICES } from './MusicPlayer';
import { playlistUrl } from './types';

/** Before a workout: one tap starts the playlist for how it opens. Never in the way of starting to train. */
export function StartMusic({ controller, mood }: { controller: MusicController; mood: MusicMood }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const picks = useSyncExternalStore(controller.subscribe, controller.getPicks);
  const [started, setStarted] = useState(false);
  const pick = picks[mood];
  useEffect(() => (pick ? controller.watch() : undefined), [controller, pick]);

  if (state.status !== 'connected' || state.notice === 'offline') return null;
  if (!pick) {
    if (Object.keys(picks).length > 0) return null;
    return (
      <Link className="music__link" to={MUSIC_PATH}>
        Choose your workout playlists
      </Link>
    );
  }

  const { playback, notice, busy } = state;
  const name = MOODS.find(({ id }) => id === mood)!.name;
  // Spotify has to be open somewhere before Spark can tell it anything, and opening it needs a real link.
  const open = playback === null || notice === 'premium' || notice === 'unavailable';
  // Whatever it is doing now, a device that takes no commands accepts neither of these.
  const ready = playback && (playback.can.play || playback.can.pause) && notice !== 'limited';
  const text = playback === null ? 'Spotify is not active. Press play there, then come back.' : notice ? NOTICES[notice] : '';
  return (
    <div className="music__start">
      {open ? (
        <a className={buttonClassName({ variant: 'secondary', block: true })} href={playlistUrl(pick)} target="_blank" rel="noreferrer">
          Open {name} playlist in Spotify
        </a>
      ) : (
        <Button variant="secondary" block aria-busy={busy} disabled={!ready} onClick={() => void controller.play(mood).then((done) => done && setStarted(true))}>
          Play {name} playlist
        </Button>
      )}
      {started && !open ? (
        <MusicPlayer controller={controller} />
      ) : (
        <p role="status" className="music__notice">
          {text}
        </p>
      )}
    </div>
  );
}
