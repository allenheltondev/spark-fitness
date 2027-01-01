import { Button } from '@spark/ui';
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MUSIC_PATH } from './authorization';
import type { MusicChange } from '../musicSlot';
import type { MusicController, MusicNotice } from './controller';
import './music.css';
import { SwitchMusic } from './SwitchMusic';
import { SPOTIFY_HOME, type Track } from './types';

export const NOTICES: Record<MusicNotice, string> = {
  'no-device': 'Start music in Spotify, then tap again.',
  premium: 'Playback control needs Spotify Premium.',
  'no-access': 'This Spotify account has no access to Spark’s music test. It is disconnected.',
  expired: 'Spotify is disconnected.',
  restricted: 'Spotify does not allow that right now.',
  limited: 'Spotify asked for a pause. Controls return soon.',
  unavailable: 'Spotify is not answering.',
  retry: 'That did not go through. Tap again.',
  offline: 'Music controls need a connection.',
  denied: 'Spotify was not connected.',
  failed: 'Connecting to Spotify did not work. Try again.',
};

/** Spotify's own file. Its guidelines ask for at least 21px, clear space of half its height and no changes. */
export const icon = Object.values(import.meta.glob<string>('./brand/spotify-icon.svg', { eager: true, query: '?url', import: 'default' }))[0];

export const OpenSpotify = () => (
  <span className="music__brand">
    {icon && <img src={icon} alt="" width="24" height="24" />}
    OPEN SPOTIFY
  </span>
);

/** `compact` cuts long names to keep the dock low. Settings shows them whole. */
export function MusicPlayer({ controller, compact = true, next }: { controller: MusicController; compact?: boolean; next?: MusicChange }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  useEffect(() => controller.watch(), [controller]);

  if (state.status !== 'connected') {
    // Settings says this itself.
    if (!compact || (state.notice !== 'expired' && state.notice !== 'no-access')) return null;
    return (
      <Frame compact>
        <div className="music__row">
          <p role="status" className="music__notice">
            {NOTICES[state.notice]}
          </p>
          <Link className="music__link" to={MUSIC_PATH}>
            Music settings
          </Link>
        </div>
      </Frame>
    );
  }

  const { playback, notice, busy } = state;
  const track = playback?.track;
  // Podcasts would need seeking, and ads take no commands.
  const other = playback && !track;
  const text = notice ? NOTICES[notice] : other ? 'Controls work with songs only.' : playback === undefined ? 'Asking Spotify what is playing…' : '';
  const blocked = notice === 'limited' || playback === undefined;
  const toggle = playback?.playing ? 'pause' : 'play';
  const can = playback?.can ?? { play: true, pause: false, next: false };
  /** Not `disabled` while one is on its way, which would drop keyboard focus. The controller ignores extra taps. */
  const control = (command: typeof toggle | 'next', label: string, path: string) => (
    <Button variant="quiet" aria-label={label} aria-busy={busy} disabled={blocked || !can[command]} onClick={() => void controller.press(command)}>
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
        <path d={path} />
      </svg>
    </Button>
  );

  return (
    <Frame compact={compact}>
      <div className="music__row">
        <a className="music__track" href={track?.url ?? SPOTIFY_HOME} target="_blank" rel="noreferrer">
          {track && <Cover key={track.art} track={track} />}
          <span className="music__text">
            {track && (
              <span className="music__song">
                <span className="music__title">
                  {track.explicit && (
                    <span className="music__explicit" role="img" aria-label="Explicit">
                      E
                    </span>
                  )}
                  {track.title}
                </span>{' '}
                <span className="music__artist">{track.artist}</span>
              </span>
            )}{' '}
            <OpenSpotify />
          </span>
        </a>
        {notice !== 'premium' && notice !== 'offline' && !other && (
          <div className="music__controls">
            {toggle === 'pause' ? control('pause', 'Pause music', 'M6 4h4.500v16H6zM13.500 4H18v16h-4.500z') : control('play', 'Play music', 'M7 4v16l13-8z')}
            {track && control('next', 'Next track', 'M5 4v16l10-8zM16 4h3.500v16H16z')}
          </div>
        )}
      </div>
      <p role="status" className="music__notice">
        {text}
      </p>
      {next && <SwitchMusic key={next.key} controller={controller} change={next} />}
    </Frame>
  );
}

export const Frame = ({ compact, children }: { compact: boolean; children: ReactNode }) => (
  <section className={compact ? 'music music--compact' : 'music'} aria-label="Music">
    {children}
  </section>
);

/** Uncropped, still, and with nothing on top, as Spotify asks. */
function Cover({ track }: { track: Track }) {
  if (!track.art) return null;
  return <img className="music__art" src={track.art} alt="" width="48" height="48" referrerPolicy="no-referrer" />;
}
