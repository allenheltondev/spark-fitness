import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_MANIFEST } from './clips';
import type { ClipManifest } from './manifest';
import { sleepTapClipId } from './transitions';

export interface SleepTap {
  /** Clip to pass to `Spark`. */
  clipId: string;
  /** True while Spark is giving the side-eye. */
  awake: boolean;
  /** Pass to `Spark`'s `onPress`. Ignored when the scene has no sleeper, or one is already looking. */
  tap: () => void;
}

/** Sleep, side-eye on tap, back to sleep. Timed rather than tied to the animation, so it also
 * works under reduced motion and when the atlas is missing. */
export function useSleepTap(sceneClipId: string, manifest: ClipManifest = DEFAULT_MANIFEST): SleepTap {
  const [wokenScene, setWokenScene] = useState<string>();
  const reaction = sleepTapClipId(sceneClipId);
  const awake = wokenScene === sceneClipId && reaction !== undefined;
  const durationMs = manifest.clips.find((clip) => clip.id === reaction)?.durationMs ?? 1600;

  useEffect(() => {
    if (wokenScene === undefined) return;
    const timer = setTimeout(() => setWokenScene(undefined), durationMs);
    return () => clearTimeout(timer);
  }, [wokenScene, durationMs]);

  const tap = useCallback(() => {
    if (reaction) setWokenScene(sceneClipId);
  }, [reaction, sceneClipId]);

  return { clipId: awake ? reaction : sceneClipId, awake, tap };
}
