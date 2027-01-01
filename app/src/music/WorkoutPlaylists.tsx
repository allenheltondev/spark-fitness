import { Button, VisuallyHidden } from '@spark/ui';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { MusicController, MusicNotice } from './controller';
import { MOODS } from './moods';
import { NOTICES, OpenSpotify } from './MusicPlayer';
import { playlistUrl, type Playlist } from './types';

/** One playlist per mood. Spark keeps the choice and never the names, so it asks for them each time. */
export function WorkoutPlaylists({ controller }: { controller: MusicController }) {
  const picks = useSyncExternalStore(controller.subscribe, controller.getPicks);
  const auto = useSyncExternalStore(controller.subscribe, controller.getAuto);
  const [answer, setAnswer] = useState<Playlist[] | MusicNotice>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void controller.playlists().then((next) => current && setAnswer(next));
    return () => void (current = false);
  }, [controller, attempt]);

  const failed = typeof answer === 'string';
  const playlists = failed ? undefined : answer;
  return (
    <section className="music__picks" aria-labelledby="music-picks">
      <h3 id="music-picks">Workout playlists</h3>
      <p className="settings__hint">Today offers the one that fits how your workout starts.</p>
      <p role="status" className="music__notice">
        {failed ? NOTICES[answer] : !playlists ? 'Loading your playlists…' : playlists.length === 0 ? 'Spotify shows no playlists for you yet. Make one there first.' : ''}
      </p>
      {failed && (
        <Button
          variant="secondary"
          onClick={() => {
            setAnswer(undefined);
            setAttempt(attempt + 1);
          }}
        >
          Try again
        </Button>
      )}
      {MOODS.map(({ id, name, use }) => {
        const pick = picks[id];
        return (
          <div key={id} className="music__pick">
            <label className="field">
              <span>
                {name} <span className="settings__hint">{use}</span>
              </span>
              <select value={pick ?? ''} disabled={!playlists} onChange={(event) => controller.pick(id, event.target.value || undefined)}>
                <option value="">None</option>
                {pick && !playlists?.some((playlist) => playlist.id === pick) && (
                  <option value={pick}>{playlists ? 'Your choice, not in this list' : 'Your choice'}</option>
                )}
                {playlists?.map((playlist) => (
                  <option key={playlist.id} value={playlist.id}>
                    {playlist.name}
                  </option>
                ))}
              </select>
            </label>
            {pick && (
              <a className="music__link" href={playlistUrl(pick)} target="_blank" rel="noreferrer">
                <OpenSpotify />{' '}
                <VisuallyHidden>at your {name} playlist</VisuallyHidden>
              </a>
            )}
          </div>
        );
      })}
      <div>
        <label className="settings__check">
          <input type="checkbox" checked={auto} aria-describedby="music-auto" onChange={(event) => controller.setAuto(event.target.checked)} />
          Switch automatically
        </label>
        <p id="music-auto" className="settings__hint">
          {auto ? 'Spark changes to the next playlist by itself when the effort changes. Paused music stays paused.' : 'Off: when the effort changes, a rest offers the next playlist and you tap to switch.'}
        </p>
      </div>
    </section>
  );
}
