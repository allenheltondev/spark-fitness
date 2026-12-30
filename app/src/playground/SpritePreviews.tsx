import {
  createCelebrationLog,
  createClipSelector,
  DEFAULT_MANIFEST,
  ENERGIES,
  ENERGY_LABELS,
  propForExercise,
  REST_DAY_SCENES,
  restDayClipId,
  restDayScene,
  restPreviewEnergy,
  Spark,
  useSleepTap,
  type ClipDefinition,
  type ClipManifest,
  type Energy,
  type RestDayScene,
} from '@spark/animations';
import { getExercise } from '@spark/domain';
import { Button, Card } from '@spark/ui';
import { useEffect, useMemo, useState } from 'react';

const CLIPS = DEFAULT_MANIFEST.clips;
const SIZE = 'min(12rem, 60vw)';

interface PreviewProps {
  reducedMotion: boolean;
}

function EnergySelect(props: { label: string; value: Energy; onChange: (energy: Energy) => void }) {
  return (
    <label className="field">
      {props.label}
      <select value={props.value} onChange={(event) => props.onChange(event.target.value as Energy)}>
        {ENERGIES.map((energy) => (
          <option key={energy} value={energy}>
            {ENERGY_LABELS[energy].name}
          </option>
        ))}
      </select>
    </label>
  );
}

const clipEnergy = (clip: ClipDefinition) => clip.states[0]!;

function ClipPreview({ reducedMotion }: PreviewProps) {
  const [id, setId] = useState(CLIPS[0]!.id);
  const [plays, setPlays] = useState(0);
  const clip = CLIPS.find((candidate) => candidate.id === id)!;
  return (
    <Card title="Sprite clips">
      <label className="field">
        Clip
        <select value={id} onChange={(event) => setId(event.target.value)}>
          {CLIPS.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.id}
            </option>
          ))}
        </select>
      </label>
      <div className="preview" data-testid="clip-preview">
        <Spark energy={clipEnergy(clip)} clipId={id} playKey={plays} reducedMotion={reducedMotion} size={SIZE} />
      </div>
      <p className="preview__note">
        {clip.label} · {clip.frames} frames at {clip.fps} fps · {clip.loop ? 'loops' : 'plays once'}
      </p>
      <Button variant="secondary" onClick={() => setPlays((n) => n + 1)}>
        Replay clip
      </Button>
    </Card>
  );
}

const REST_MS = 45_000;
const EXTENSION_MS = 30_000;
const TICK_MS = 250;
/** The preview clock runs fast so the last 15 seconds arrive quickly. */
const SPEED = 4;

const clock = (ms: number) => {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

function RestCountdown({ reducedMotion }: PreviewProps) {
  const [remainingMs, setRemaining] = useState(REST_MS);
  const [running, setRunning] = useState(false);
  const [next, setNext] = useState<Energy>('ember');
  const [extended, setExtended] = useState(false);
  const { energy, previewing } = restPreviewEnergy({ remainingMs, restingEnergy: 'chill', nextEnergy: next });
  const ticking = running && remainingMs > 0;

  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setRemaining((ms) => Math.max(0, ms - TICK_MS * SPEED)), TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);

  let status = 'Resting';
  if (previewing) status = `Next up: ${ENERGY_LABELS[next].name}, ${ENERGY_LABELS[next].cue}`;
  else if (extended) status = 'Rest extended. Back to resting';

  return (
    <Card title="Rest countdown">
      <p className="preview__clock">
        <time>{clock(remainingMs)}</time>
      </p>
      <div className="preview" data-testid="rest-preview" data-previewing={previewing}>
        <Spark energy={energy} clipId={previewing ? undefined : 'water-break'} reducedMotion={reducedMotion} size={SIZE} />
      </div>
      <p className="preview__note" role="status">
        {status}
      </p>
      <label className="field">
        Rest remaining
        <input
          type="range"
          min={0}
          max={REST_MS + EXTENSION_MS}
          step={1000}
          value={remainingMs}
          aria-valuetext={`${Math.ceil(remainingMs / 1000)} seconds`}
          onChange={(event) => {
            setRemaining(Number(event.target.value));
            setExtended(false);
          }}
        />
      </label>
      <div className="preview__actions">
        <Button variant="secondary" onClick={() => setRunning(!ticking)}>
          {ticking ? 'Pause rest' : 'Run rest clock'}
        </Button>
        <Button
          variant="quiet"
          onClick={() => {
            setRemaining((ms) => ms + EXTENSION_MS);
            setExtended(true);
          }}
        >
          +30s
        </Button>
      </div>
      <EnergySelect label="Next set" value={next} onChange={setNext} />
    </Card>
  );
}

const SCENE_NAMES: Record<RestDayScene, string> = { hammock: 'Hammock', coffee: 'Coffee', nap: 'Nap' };

function RestDay({ reducedMotion }: PreviewProps) {
  const [date, setDate] = useState('2030-03-10');
  const [chosen, setChosen] = useState<RestDayScene>();
  const today = restDayScene(date, 'playground');
  const scene = chosen ?? today;
  const { clipId, awake, tap } = useSleepTap(restDayClipId(scene));
  return (
    <Card title="Rest day and sleep tap">
      <div className="preview" data-testid="sleep-preview">
        <Spark
          energy="chill"
          clipId={clipId}
          reducedMotion={reducedMotion}
          size={SIZE}
          onPress={tap}
        />
      </div>
      <p className="preview__note" role="status">
        {awake ? 'Spark opens one eye.' : scene === 'coffee' ? 'Coffee time.' : 'Fast asleep. Tap Spark.'}
      </p>
      <label className="field">
        Scene
        <select
          value={chosen ?? ''}
          onChange={(event) => setChosen((event.target.value || undefined) as RestDayScene | undefined)}
        >
          <option value="">By date: {SCENE_NAMES[today]}</option>
          {REST_DAY_SCENES.map((name) => (
            <option key={name} value={name}>
              {SCENE_NAMES[name]}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Rest date
        <input type="date" value={date} onChange={(event) => event.target.value && setDate(event.target.value)} />
      </label>
    </Card>
  );
}

const SAMPLES = [
  'squat.back.barbell',
  'row.bent-over.dumbbell',
  'swing.two-hand.kettlebell',
  'pull-up.strict.bodyweight',
] as const;

function Props({ reducedMotion }: PreviewProps) {
  return (
    <Card title="Workout props">
      <ul className="gallery">
        {SAMPLES.map((id) => {
          const prop = propForExercise(id);
          return (
            <li key={id}>
              <Spark energy="determined" prop={prop} reducedMotion={reducedMotion} size="100%" cue="hidden" />
              <span>
                {getExercise(id)?.name}: {prop === 'none' ? 'neutral pose' : prop}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Simulates one clip choice every 4 s and keeps the rare ones. */
function rareMoments(energy: Energy, seed: string) {
  const selector = createClipSelector(DEFAULT_MANIFEST, seed);
  return Array.from({ length: 450 }, (_, i) => ({ atMs: i * 4000, clip: selector.next(energy, i * 4000) }))
    .filter(({ clip }) => clip?.id.startsWith('rare-'))
    .slice(0, 5);
}

function RareReactions({ reducedMotion }: PreviewProps) {
  const [seed, setSeed] = useState('spark');
  const [energy, setEnergy] = useState<Energy>('chill');
  const [plays, setPlays] = useState(0);
  const moments = useMemo(() => rareMoments(energy, seed), [energy, seed]);
  const clip = plays > 0 ? moments[0]?.clip : undefined;
  return (
    <Card title="Rare reactions">
      <label className="field">
        Reaction seed
        <input value={seed} onChange={(event) => setSeed(event.target.value)} />
      </label>
      <EnergySelect label="Reaction energy" value={energy} onChange={setEnergy} />
      <ol className="sequence" aria-label="Rare reaction times">
        {moments.map(({ atMs, clip: rare }) => (
          <li key={atMs}>
            {rare!.id} at {clock(atMs)}
          </li>
        ))}
      </ol>
      {moments.length === 0 && <p className="preview__note">No rare reaction drawn for this energy.</p>}
      <div className="preview" data-testid="rare-preview">
        <Spark energy={energy} clipId={clip?.id} playKey={plays} reducedMotion={reducedMotion} size={SIZE} />
      </div>
      <Button variant="secondary" disabled={moments.length === 0} onClick={() => setPlays((n) => n + 1)}>
        Play first reaction
      </Button>
    </Card>
  );
}

function RecordMoment({ reducedMotion }: PreviewProps) {
  const [log] = useState(() => createCelebrationLog('playground'));
  const [celebration, setCelebration] = useState(0);
  const [message, setMessage] = useState('No record yet.');
  const claim = (id: string) => {
    if (log.claim(id)) {
      setCelebration((n) => n + 1);
      setMessage(`Record ${id}: celebrating.`);
    } else {
      setMessage(`Record ${id}: already celebrated.`);
    }
  };
  return (
    <Card title="Record moment">
      <div className="preview" data-testid="record-preview">
        <Spark
          energy="ignition"
          clipId={celebration ? 'record-sneeze' : undefined}
          playKey={celebration}
          reducedMotion={reducedMotion}
          size={SIZE}
        />
      </div>
      <p className="preview__note" role="status">
        {message}
      </p>
      <div className="preview__actions">
        {['A', 'B'].map((id) => (
          <Button key={id} variant="secondary" onClick={() => claim(id)}>
            Claim record {id}
          </Button>
        ))}
      </div>
    </Card>
  );
}

const BROKEN: ClipManifest = {
  version: 1,
  clips: CLIPS.map((clip) =>
    clip.id === 'idle' ? { ...clip, atlas: { ...clip.atlas!, src: '/sprites/not-there.png' } } : clip,
  ),
};

function MissingAtlas({ reducedMotion }: PreviewProps) {
  return (
    <Card title="Missing atlas fallback">
      <div className="preview" data-testid="missing-preview">
        <Spark energy="chill" manifest={BROKEN} reducedMotion={reducedMotion} size={SIZE} cue="visible" />
      </div>
    </Card>
  );
}

function FrameSheet() {
  return (
    <Card title="All clip frames">
      <ul className="sheet">
        {CLIPS.map(({ id, frames, atlas }) => (
          <li key={id}>
            <span>
              {id} · {frames}
            </span>
            <img src={atlas!.src} alt={`${id} frames`} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function SpritePreviews(props: PreviewProps) {
  return (
    <>
      <ClipPreview {...props} />
      <RestCountdown {...props} />
      <RestDay {...props} />
      <Props {...props} />
      <RareReactions {...props} />
      <RecordMoment {...props} />
      <MissingAtlas {...props} />
      <FrameSheet />
    </>
  );
}
