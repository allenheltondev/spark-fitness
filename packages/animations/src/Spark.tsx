import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { SparkPose, type SparkProp } from './art/SparkPose';
import { DEFAULT_MANIFEST } from './clips';
import { AnimationController, type AtlasLoader, type PlayResult } from './controller';
import type { ClipManifest } from './manifest';
import { useReducedMotion } from './motion';
import { defaultClip } from './selection';
import { describeSpark, type Emotion, type Energy } from './types';

export interface SparkProps {
  energy: Energy;
  emotion?: Emotion;
  /** Clip to play. Defaults to the ambient clip that suits the energy, mood and prop. */
  clipId?: string | undefined;
  /** Change to replay the current clip. */
  playKey?: string | number;
  /** Exercise equipment to show. Only pass what matches the current exercise. */
  prop?: SparkProp;
  /** CSS width of the character. */
  size?: string;
  /** Forces reduced motion on top of the system preference. */
  reducedMotion?: boolean;
  /** `auto` shows the text cue only under reduced motion. It is always available to screen readers. */
  cue?: 'auto' | 'visible' | 'hidden';
  manifest?: ClipManifest;
  loadAtlas?: AtlasLoader | undefined;
  /** Makes Spark a button. Without it Spark never receives taps. */
  onPress?: () => void;
}

const hidden: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
};

export function Spark({
  energy,
  emotion = 'neutral',
  clipId,
  playKey,
  prop = 'none',
  size = '10rem',
  reducedMotion = false,
  cue = 'auto',
  manifest = DEFAULT_MANIFEST,
  loadAtlas,
  onPress,
}: SparkProps) {
  const systemReduced = useReducedMotion();
  const reduced = reducedMotion || systemReduced;
  const clip = clipId
    ? manifest.clips.find((candidate) => candidate.id === clipId)
    : defaultClip(manifest, energy, emotion, prop);
  // Scenes and moments carry their own mood, which the still pose should keep.
  const mood = (emotion === 'neutral' && clip?.moment && clip.emotions?.[0]) || emotion;
  const spriteRef = useRef<HTMLSpanElement>(null);
  const poseRef = useRef<HTMLSpanElement>(null);
  const request = `${energy}|${clip?.id}|${reduced}|${playKey}`;
  const [played, setPlayed] = useState<{ request: string; manifest: ClipManifest; result: PlayResult }>();
  const result = played?.request === request && played.manifest === manifest ? played.result : undefined;

  useEffect(() => {
    const sprite = spriteRef.current;
    const pose = poseRef.current;
    if (!sprite || !pose) return;
    const controller = new AnimationController({
      loadAtlas,
      reducedMotion: () => reduced,
      onFinish: (finished) => {
        if (finished.atlas) return;
        setPlayed((current) => {
          if (current?.result.clip !== finished) return current;
          return { ...current, result: { ...current.result, status: 'static' } };
        });
      },
    });
    void controller.play({ sprite, pose }, clip, manifest).then((next) => {
      if (next.status !== 'cancelled') setPlayed({ request, manifest, result: next });
    });
    return () => controller.dispose();
  }, [clip, manifest, reduced, loadAtlas, request]);

  // While the next atlas loads keep showing sprite art, so a clip change never flashes the still pose.
  const shown = result ?? (reduced ? undefined : played?.result);
  const rendering = shown?.status === 'sprite' ? 'sprite' : 'static';
  const description = clip?.moment
    ? `${describeSpark(energy, mood)} ${clip.label}.`
    : describeSpark(energy, mood);
  const showCue = cue === 'visible' || (cue === 'auto' && reduced);
  const art = (
    <span aria-hidden="true" style={{ display: 'block', position: 'relative' }}>
      <span
        ref={poseRef}
        style={{
          display: 'block',
          transformOrigin: '50% 90%',
          visibility: rendering === 'sprite' ? 'hidden' : 'visible',
        }}
      >
        <SparkPose energy={energy} emotion={mood} prop={prop === 'none' ? (clip?.prop ?? 'none') : prop} />
      </span>
      <span
        ref={spriteRef}
        data-spark-sprite=""
        style={{
          position: 'absolute',
          insetInline: 0,
          bottom: 0,
          display: rendering === 'sprite' ? 'block' : 'none',
          backgroundRepeat: 'no-repeat',
        }}
      />
    </span>
  );

  return (
    <span
      data-testid="spark"
      data-energy={energy}
      data-emotion={emotion}
      data-rendering={rendering}
      data-motion={result?.status ?? 'pending'}
      data-clip={result?.clip?.id}
      data-missing-sprite={result?.missingSprite ? 'true' : undefined}
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'center',
        width: size,
        maxWidth: '100%',
        pointerEvents: 'none',
      }}
    >
      {onPress ? (
        <button
          type="button"
          onClick={onPress}
          aria-label={`Spark. ${description}`}
          style={{
            all: 'unset',
            display: 'block',
            width: '100%',
            minHeight: '3rem',
            cursor: 'pointer',
            pointerEvents: 'auto',
            outlineOffset: 2,
          }}
          className="spark-button"
        >
          {art}
        </button>
      ) : (
        <span style={{ display: 'block', width: '100%' }}>{art}</span>
      )}
      <span style={showCue ? { textAlign: 'center', fontWeight: 700 } : hidden}>{description}</span>
    </span>
  );
}
