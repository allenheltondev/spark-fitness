import { ENERGY_LABELS } from '@spark/animations';
import { formatBoxHeight, formatLoad, setRole, type Block, type Movement, type ScheduleException, type SetTarget, type Workout } from '@spark/domain';
import { Button, Disclosure, Tag } from '@spark/ui';
import type { ReactNode } from 'react';
import { useViewState } from '../data';
import { estimateMinutes, requiredEquipment } from './estimate';
import { equipmentLabel, exerciseName, formatMeasure, formatSeconds, summarizeTargets } from './format';
import './workout.css';

const BLOCK_LABELS: Record<Block['type'], string> = { solo: 'Solo', superset: 'Superset', circuit: 'Circuit' };

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export const blockTitle = (block: Block) =>
  block.name ?? (block.type === 'solo' ? exerciseName(block.movements[0]!.exercise) : BLOCK_LABELS[block.type]);

export const blockKind = (block: Block) =>
  `${BLOCK_LABELS[block.type]} · ${plural(block.rounds, block.type === 'solo' ? 'set' : 'round')}${
    block.intervalSeconds === undefined ? '' : ` · Every ${formatSeconds(block.intervalSeconds)}`
  }`;

export function WorkoutSummary({ workout }: { workout: Workout }) {
  const equipment = requiredEquipment(workout);
  return (
    <div className="summary">
      <p className="summary__stats">
        <span>About {estimateMinutes(workout)} min</span>
        <span>{plural(workout.blocks.length, 'block')}</span>
      </p>
      {equipment.length > 0 && (
        <ul className="summary__equipment" aria-label="Equipment needed">
          {equipment.map((item) => (
            <li key={item}>
              <Tag>{equipmentLabel(item)}</Tag>
            </li>
          ))}
        </ul>
      )}
      {workout.notes && <p className="muted">{workout.notes}</p>}
    </div>
  );
}

export interface WorkoutPreviewProps {
  workout: Workout;
  /** Keeps each block open or closed across visits. */
  stateKey: string;
  substitutions?: readonly ScheduleException[];
  /** The block being trained. It is marked and starts open. */
  currentBlockId?: string;
  /** Added under each prescribed set, such as what was actually done. */
  renderSet?: RenderSet;
}
/** `label` is `Set 2` or `Round 2`. */
type RenderSet = (target: SetTarget, label: string) => ReactNode;

/** The complete ordered block list. Collapsed blocks still name every movement and its targets. */
export function WorkoutPreview({ workout, stateKey, substitutions = [], currentBlockId, renderSet }: WorkoutPreviewProps) {
  const [open, setOpen] = useViewState<readonly string[]>(`open:${stateKey}`, currentBlockId ? [currentBlockId] : []);
  const allOpen = workout.blocks.every(({ id }) => open.includes(id));
  const swappedFrom = new Map(substitutions.flatMap((e) => (e.type === 'substituted' ? [[e.movementId, e.from] as const] : [])));

  return (
    <div className="preview">
      <Button variant="quiet" className="preview__all" onClick={() => setOpen(allOpen ? [] : workout.blocks.map(({ id }) => id))}>
        {allOpen ? 'Collapse all' : 'Expand all'}
      </Button>
      <ol className="preview__blocks">
        {workout.blocks.map((block, index) => (
          <li key={block.id} data-block={block.id} aria-current={block.id === currentBlockId ? 'step' : undefined}>
            <Disclosure
              marker={String(index + 1).padStart(2, '0')}
              title={blockTitle(block)}
              meta={block.id === currentBlockId ? `${blockKind(block)} · You are here` : blockKind(block)}
              open={open.includes(block.id)}
              onToggle={() =>
                setOpen(open.includes(block.id) ? open.filter((id) => id !== block.id) : [...open, block.id])
              }
              summary={
                <ul className="preview__summary">
                  {block.movements.map((movement) => (
                    <li key={movement.id}>
                      <span className="preview__name">{exerciseName(movement.exercise)}</span>
                      <span className="muted">{summarizeTargets(movement)}</span>
                      {swappedFrom.has(movement.id) && (
                        <span className="preview__swap">Swapped from {exerciseName(swappedFrom.get(movement.id)!)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              }
            >
              <BlockDetail block={block} swappedFrom={swappedFrom} renderSet={renderSet} />
            </Disclosure>
          </li>
        ))}
      </ol>
    </div>
  );
}

function BlockDetail({
  block,
  swappedFrom,
  renderSet,
}: {
  block: Block;
  swappedFrom: ReadonlyMap<string, string>;
  renderSet: RenderSet | undefined;
}) {
  return (
    <div className="detail">
      {block.intervalSeconds !== undefined && (
        <p className="muted">
          A new {block.type === 'solo' ? 'set' : 'round'} starts every {formatSeconds(block.intervalSeconds)}. Rest with the time you have left.
        </p>
      )}
      {block.type !== 'solo' && block.intervalSeconds === undefined && (
        <p className="muted">
          Rest {formatSeconds(block.transitionSeconds)} between moves, {formatSeconds(block.roundRestSeconds)} after each round
        </p>
      )}
      {block.notes && <p className="muted">{block.notes}</p>}
      {block.movements.map((movement, index) => (
        <MovementDetail
          key={movement.id}
          movement={movement}
          letter={block.type === 'solo' ? undefined : String.fromCharCode(65 + index)}
          swappedFrom={swappedFrom.get(movement.id)}
          setWord={block.type === 'solo' ? 'Set' : 'Round'}
          renderSet={renderSet}
        />
      ))}
    </div>
  );
}

function MovementDetail({
  movement,
  letter,
  setWord,
  swappedFrom,
  renderSet,
}: {
  movement: Movement;
  letter: string | undefined;
  setWord: string;
  swappedFrom: string | undefined;
  renderSet: RenderSet | undefined;
}) {
  const options = (movement.substitutions ?? []).filter((id) => id !== swappedFrom);
  return (
    <div className="movement">
      <h3>
        {letter && <span className="movement__letter">{letter}</span>}
        {exerciseName(movement.exercise)}
      </h3>
      {swappedFrom && <p className="preview__swap">Swapped from {exerciseName(swappedFrom)}</p>}
      {options.length > 0 && <p className="muted">Can swap for {options.map(exerciseName).join(', ')}</p>}
      <ol className="sets">
        {movement.sets.map((target, index) => (
          <SetRow key={target.id} target={target} label={`${setWord} ${index + 1}`}>
            {renderSet?.(target, `${setWord} ${index + 1}`)}
          </SetRow>
        ))}
      </ol>
    </div>
  );
}

function SetRow({ target, label, children }: { target: SetTarget; label: string; children: ReactNode }) {
  return (
    <li className="set">
      <span className="set__label">
        {label}
        {setRole(target) === 'warmup' && ' · Warm-up'}
      </span>
      <span className="set__target">
        {formatMeasure(target)}
        {target.boxHeight && ` · ${formatBoxHeight(target.boxHeight)}`}
        {target.load && ` · ${formatLoad(target.load)}`}
      </span>
      <span className="set__meta">
        <Tag tone={target.energy}>{ENERGY_LABELS[target.energy].name}</Tag>
        {target.targetRpe !== undefined && <span>RPE {target.targetRpe}</span>}
        {target.restSeconds > 0 && <span>Rest {formatSeconds(target.restSeconds)}</span>}
      </span>
      {target.cues?.map((cue) => (
        <span key={cue} className="set__cue">
          {cue}
        </span>
      ))}
      {children}
    </li>
  );
}
