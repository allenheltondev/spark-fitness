import {
  createClipSelector,
  POSED_MANIFEST,
  EMOTIONS,
  ENERGIES,
  ENERGY_LABELS,
  Spark,
  SparkStage,
  type Emotion,
  type Energy,
  useReducedMotion,
} from '@spark/animations';
import { Button, Card, Screen } from '@spark/ui';
import { useMemo, useState } from 'react';
import { demoManifest, MISSING_SRC, SPRITE_CLIP_ID } from './demoAtlas';
import { MusicPreview } from './MusicPreview';
import { SpritePreviews } from './SpritePreviews';
import './playground.css';

const ANCHORS = { Left: 0.25, Centre: 0.5, Right: 0.75 } as const;
type Anchor = keyof typeof ANCHORS;

const PAIRINGS: Record<Energy, Emotion> = {
  chill: 'happy',
  excited: 'happy',
  determined: 'focused',
  ember: 'focused',
  ignition: 'focused',
};

const SPRITES = { static: 'Posed', demo: 'Demo sprite', missing: 'Missing sprite' } as const;
type SpriteMode = keyof typeof SPRITES;

function Choices<T extends string>(props: {
  legend: string;
  options: readonly T[];
  value: T;
  label?: (option: T) => string;
  onChange: (option: T) => void;
}) {
  return (
    <fieldset className="choices">
      <legend>{props.legend}</legend>
      {props.options.map((option) => (
        <Button
          key={option}
          variant="quiet"
          aria-pressed={props.value === option}
          onClick={() => props.onChange(option)}
        >
          {props.label?.(option) ?? option}
        </Button>
      ))}
    </fieldset>
  );
}

const capitalize = (word: string) => word[0]!.toUpperCase() + word.slice(1);

/** Deterministic preview using a simulated clock, one selection every 4 s so cooldowns show. */
function sequence(seed: string, energy: Energy, length = 8): string[] {
  const selector = createClipSelector(POSED_MANIFEST, seed);
  return Array.from({ length }, (_, i) => selector.next(energy, i * 4000)?.id ?? 'static');
}

export default function Playground() {
  const [energy, setEnergy] = useState<Energy>('chill');
  const [emotion, setEmotion] = useState<Emotion>('neutral');
  const [anchor, setAnchor] = useState<Anchor>('Centre');
  const [reduced, setReduced] = useState(false);
  const [sprite, setSprite] = useState<SpriteMode>('static');
  const [seed, setSeed] = useState('spark');
  const [step, setStep] = useState(0);
  const [taps, setTaps] = useState(0);
  const motionOff = useReducedMotion() || reduced;

  const clips = useMemo(() => sequence(seed, energy), [seed, energy]);
  const manifest = useMemo(() => {
    if (sprite === 'static') return POSED_MANIFEST;
    return sprite === 'missing' ? demoManifest(MISSING_SRC) : demoManifest();
  }, [sprite]);
  const clipId = sprite === 'static' ? clips[step % clips.length] : SPRITE_CLIP_ID;

  return (
    <Screen title="Playground" eyebrow="Development only">
      <div className="stage">
        <button type="button" className="stage__target" onClick={() => setTaps((n) => n + 1)}>
          Tap target under Spark
        </button>
        <SparkStage at={{ x: ANCHORS[anchor], y: 0.97 }} reducedMotion={reduced}>
          <Spark
            energy={energy}
            emotion={emotion}
            clipId={clipId}
            playKey={step}
            manifest={manifest}
            reducedMotion={reduced}
            size="min(9rem, 40vw)"
            cue="hidden"
          />
        </SparkStage>
      </div>
      <p className="readout">
        <output aria-label="Taps received">Taps: {taps}</output>
        {motionOff && <span>Motion off · {ENERGY_LABELS[energy].name}: {ENERGY_LABELS[energy].cue}</span>}
      </p>

      <Choices legend="Energy" options={ENERGIES} value={energy} label={(e) => ENERGY_LABELS[e].name} onChange={setEnergy} />
      <Choices legend="Emotion" options={EMOTIONS} value={emotion} label={capitalize} onChange={setEmotion} />
      <Choices legend="Anchor" options={Object.keys(ANCHORS) as Anchor[]} value={anchor} onChange={setAnchor} />
      <Choices
        legend="Artwork"
        options={Object.keys(SPRITES) as SpriteMode[]}
        value={sprite}
        label={(mode) => SPRITES[mode]}
        onChange={setSprite}
      />
      <Button variant="quiet" aria-pressed={reduced} onClick={() => setReduced((on) => !on)}>
        Simulate reduced motion
      </Button>

      <Card title="Seeded clips">
        <label className="field">
          Seed
          <input
            value={seed}
            onChange={(event) => {
              setSeed(event.target.value);
              setStep(0);
            }}
          />
        </label>
        <ol className="sequence" aria-label="Clip sequence">
          {clips.map((id, index) => (
            <li key={index} aria-current={index === step % clips.length ? 'step' : undefined}>
              {id}
            </li>
          ))}
        </ol>
        <Button variant="secondary" onClick={() => setStep((n) => n + 1)}>
          Play next clip
        </Button>
      </Card>

      <Card title="All five energies">
        <ul className="gallery">
          {ENERGIES.map((name) => (
            <li key={name}>
              <Spark energy={name} emotion={PAIRINGS[name]} reducedMotion={reduced} size="100%" cue="hidden" />
              <span aria-hidden="true">{ENERGY_LABELS[name].name}</span>
            </li>
          ))}
        </ul>
      </Card>

      <MusicPreview />
      <SpritePreviews reducedMotion={reduced} />
    </Screen>
  );
}
