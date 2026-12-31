import { Button } from '@spark/ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MusicMood } from '../musicSlot';
import type { MusicController } from './controller';
import { MOODS } from './moods';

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
  const name = MOODS.find(({ id }) => id === mood)!.name;
  return (
    <div className="music__switch">
      {!switched && pick && ready && !already && (
        <Button variant="secondary" block aria-busy={state.status === 'connected' && state.busy} onClick={() => void controller.play(mood).then((done) => done && setSwitched(true))}>
          {playback.playing ? `Switch to ${name} playlist` : `Play ${name} playlist`}
        </Button>
      )}
      <p ref={note} tabIndex={-1} role="status" className="music__notice">
        {switched && `${name} playlist is on.`}
      </p>
    </div>
  );
}
