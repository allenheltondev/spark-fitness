import { Button } from '@spark/ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MusicChange } from '../musicSlot';
import type { MusicController } from './controller';
import { MOODS } from './moods';
import { Offer, usePlaylistName } from './Offer';

/**
 * When the effort changes, one tap to the playlist for what comes next. Ignored, music plays on. With automatic
 * switching it happens without the tap, and the offer stays for when that did not work.
 */
export function SwitchMusic({ controller, change }: { controller: MusicController; change: MusicChange }) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const picks = useSyncExternalStore(controller.subscribe, controller.getPicks);
  const automatic = useSyncExternalStore(controller.subscribe, () => controller.isAutomatic(change));
  const [switched, setSwitched] = useState<'tap' | 'automatic'>();
  const note = useRef<HTMLParagraphElement>(null);
  const { key, mood, resting } = change;
  useEffect(() => controller.expect({ key, mood, resting }, () => setSwitched('automatic')), [controller, key, mood, resting]);
  // The button that was used is gone, so its place takes the focus. Nothing was used when it was automatic.
  useEffect(() => {
    if (switched === 'tap') note.current?.focus({ preventScroll: true });
  }, [switched]);

  const pick = picks[mood];
  const playback = state.status === 'connected' ? state.playback : undefined;
  // The player says what is wrong when no device takes commands. An offer would only be in the way.
  const ready = playback && (playback.can.play || playback.can.pause) && !(state.notice === 'limited' || state.notice === 'premium');
  const already = playback?.playing && playback.playlist === pick;
  const offered = resting && !switched && !(automatic && playback?.playing) && pick !== undefined && ready && !already;
  const mine = MOODS.find(({ id }) => id === mood)!.name;
  const name = usePlaylistName(controller, pick, resting && Boolean(offered || automatic)) ?? `Your ${mine} playlist`;
  if (!resting) return null;
  return (
    <>
      {offered && (
        <Offer reason={`${mine} sets next`} name={name}>
          <Button
            variant="quiet"
            aria-label={playback.playing ? `Switch to ${name}` : `Play ${name}`}
            aria-busy={state.status === 'connected' && state.busy}
            onClick={() => void controller.play(mood).then((done) => done && setSwitched('tap'))}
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
