import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import type { MusicController } from './controller';

/** One line about a playlist and a small control beside it. It informs first, and never competes with training. */
export function Offer({ mark, reason, name, children }: { mark?: ReactNode; reason: string; name: string; children: ReactNode }) {
  return (
    <div className="music__offer">
      {mark}
      <span className="music__text">
        <span className="music__artist">{reason}</span>
        <span className="music__title">{name}</span>
      </span>
      {children}
    </div>
  );
}

/** Asked for once per connection, and only while something shows it. Undefined until known. */
export function usePlaylistName(controller: MusicController, id: string | undefined, shown: boolean): string | undefined {
  const names = useSyncExternalStore(controller.subscribe, controller.getNames);
  useEffect(() => {
    if (id && shown) controller.askNames();
  }, [controller, id, shown]);
  return id && names?.get(id);
}
