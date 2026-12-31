import { Button } from '@spark/ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MusicMood } from '../musicSlot';
import type { MusicController } from './controller';
import { MOODS } from './moods';
import { Offer, usePlaylistName } from './Offer';

/** Between sets, when the effort changes: one tap to the playlist for what comes next. Ignored, music plays on. */
export function SwitchMusic({ controller, mood }: { controller: MusicController; mood: MusicMood }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const picks = useSyncExternalStore(controller.subscribe, controller.getPicks);
  const [switched, setSwitched] = useState(false);
  const note = useRef<HTMLParagraphElement>(null);
  // The button that was used is gone, so its place takes the focus.
  useEffect(() => {
    if (switched) note.current?.focus({ preventScroll: true });
  }, [switched]);

  const pick = picks[mood];
  const playback = state.status === 'connected' ? state.playback : undefined;
  // The player says what is wrong when no device takes commands. An offer would only be in the way.
  const ready = playback && (playback.can.play || playback.can.pause) && !(state.notice === 'limited' || state.notice === 'premium');
  const already = playback?.playing && playback.playlist === pick;
  const offered = !switched && pick !== undefined && ready && !already;
  const mine = MOODS.find(({ id }) => id === mood)!.name;
  const name = usePlaylistName(controller, pick, Boolean(offered)) ?? `Your ${mine} playlist`;
  return (
    <>
      {offered && (
        <Offer reason={`${mine} sets next`} name={name}>
          <Button
            variant="quiet"
            aria-label={playback.playing ? `Switch to ${name}` : `Play ${name}`}
            aria-busy={state.status === 'connected' && state.busy}
            onClick={() => void controller.play(mood).then((done) => done && setSwitched(true))}
          >
            {playback.playing ? 'Switch' : 'Play'}
          </Button>
        </Offer>
      )}
      <p ref={note} tabIndex={-1} role="status" className="music__notice music__switched">
        {switched && `Switched to ${name}.`}
      </p>
    </>
  );
}
