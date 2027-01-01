import { timerRemainingMs, type Block, type Timer, type TrainingEvent, type WorkoutStep } from '@spark/domain';
import { Button, Tag } from '@spark/ui';
import type { ReactNode, Ref } from 'react';
import { shortDate } from '../dates';
import { MusicSlot } from '../musicSlot';
import { requiredEquipment } from '../workout/estimate';
import { equipmentLabel, exerciseName, formatSeconds } from '../workout/format';
import { musicChange } from '../workout/musicMood';
import { blockTitle } from '../workout/WorkoutPreview';
import { describeWork } from './format';
import { BigTarget, EnergyLine, Heading, LastSet, MoveCards, SetDots, TimerRing } from './parts';
import { SetSpark, type Celebration } from './TrainingSpark';
import type { Training } from './useTraining';

export interface LastTime {
  display: string;
  localDate: string;
}

export interface StageProps {
  training: Training;
  step: WorkoutStep;
  block: Block;
  now: number;
  heading: Ref<HTMLHeadingElement>;
  celebration: Celebration | undefined;
  dispatch: (event: TrainingEvent) => void;
  /** The race for this block, if there is anything to say about one. */
  ghost: ReactNode;
}

/** The set to do now. "Nailed it" is always one tap away, whatever the timer says. */
export function WorkView({ training, step, block, now, heading, celebration, dispatch, ghost, lastTime, onAdjust }: StageProps & {
  lastTime: LastTime | undefined;
  onAdjust: () => void;
}) {
  const { state, steps } = training;
  const { target, blockType, round, rounds } = step;
  const { execution } = state;
  const timer = execution.stage === 'finished' ? undefined : execution.timer;
  const timed = target.durationSeconds !== undefined;
  const superset = blockType === 'superset';
  const position =
    blockType === 'solo'
      ? `Set ${round} of ${rounds}`
      : `Round ${round} of ${rounds}${blockType === 'circuit' ? ` · Move ${step.movementIndex + 1} of ${block.movements.length}` : ''}`;
  const name = exerciseName(target.exercise);
  const spark = <SetSpark step={step} celebration={celebration} size={timed || superset ? 'var(--train-spark-small)' : 'var(--train-spark)'} />;

  return (
    <>
      <Heading ref={heading} eyebrow={blockLabel(block, step, steps)} title={superset ? blockTitle(block) : name}>
        <p className="train__position">
          <span>
            {position}
            {step.intervalSeconds !== undefined && ` · Every ${formatSeconds(step.intervalSeconds)}`}
          </span>
          <SetDots steps={steps.filter(({ movementId }) => movementId === step.movementId)} state={state} current={step.targetId} />
        </p>
      </Heading>
      {ghost}
      {timer?.kind === 'rest' && (
        <div className="last last--rest">
          <p role="status">Rest is done. Start when you are ready.</p>
          <Button variant="quiet" onClick={() => dispatch({ type: 'extend-rest', seconds: 30 })}>
            +30 s
          </Button>
        </div>
      )}

      {timed ? (
        <Interval step={step} timer={timer?.kind === 'interval' ? timer : undefined} now={now} dispatch={dispatch}>
          {spark}
        </Interval>
      ) : (
        <div className="train__spark">{spark}</div>
      )}
      <EnergyLine target={target} />
      {superset ? (
        <MoveCards block={block} round={round} state={state} current={step.targetId} />
      ) : (
        (!timed || target.load) && <BigTarget target={target} />
      )}
      {target.cues?.map((cue) => (
        <p key={cue} className="centered muted">
          {cue}
        </p>
      ))}
      {lastTime && (
        <p className="last-time">
          {superset && `${name}, last time`}
          {!superset && 'Last time'} <strong>{lastTime.display}</strong> · {shortDate(lastTime.localDate)}
        </p>
      )}
      {blockType === 'circuit' && <CircuitNext step={step} block={block} steps={steps} />}

      <div className="tools">
        <LastSet state={state} onUndo={(targetId) => dispatch({ type: 'undo', targetId })} />
        <Button variant="quiet" className="tools__skip" onClick={() => dispatch({ type: 'skip-set' })}>
          Skip set
        </Button>
      </div>
      <div className="dock">
        <MusicSlot next={musicChange(training.view.session.id, steps, state.lastTargetId, step, false)} />
        <div className="dock__actions">
          <Button className="dock__main" onClick={() => dispatch({ type: 'log' })}>
            <span aria-hidden="true">✓</span> Nailed it
          </Button>
          <Button variant="secondary" onClick={onAdjust}>
            Adjust
          </Button>
        </div>
      </div>
    </>
  );
}

const TYPES = { solo: 'Solo', superset: 'Superset', circuit: 'Circuit' };

function blockLabel(block: Block, step: WorkoutStep, steps: readonly WorkoutStep[]): string {
  const total = steps.at(-1)!.blockIndex + 1;
  return `${step.blockIndex + 1} / ${total} · ${block.type === 'superset' ? TYPES.superset : `${TYPES[block.type]} · ${blockTitle(block)}`}`;
}

function Interval({ step, timer, now, dispatch, children }: {
  step: WorkoutStep;
  timer: Timer | undefined;
  now: number;
  dispatch: StageProps['dispatch'];
  children: ReactNode;
}) {
  const seconds = step.target.durationSeconds!;
  const remainingMs = timer ? timerRemainingMs(timer, now) : seconds * 1000;
  const over = timer !== undefined && remainingMs === 0;
  return (
    <div className="interval">
      <TimerRing label={`Time left, ${exerciseName(step.target.exercise)}`} remainingMs={remainingMs} durationSeconds={seconds} />
      <div className="interval__side">
        {children}
        <Button variant="secondary" onClick={() => dispatch({ type: timer ? 'stop-interval' : 'start-interval' })}>
          {timer ? 'Reset timer' : 'Start timer'}
        </Button>
      </div>
      <p role="status" className="interval__note">
        {over && 'Time. Log what you did.'}
      </p>
    </div>
  );
}

/** What to reach for after this station. */
function CircuitNext({ step, block, steps }: { step: WorkoutStep; block: Block; steps: readonly WorkoutStep[] }) {
  const next = steps[step.index + 1];
  if (next?.blockId !== step.blockId) return null;
  return <UpNext next={next} block={block} />;
}

export function UpNext({ next, block }: { next: WorkoutStep; block: Block }) {
  const movement = block.movements[next.movementIndex]!;
  const equipment = requiredEquipment({ schemaVersion: 1, id: 'next', name: 'Next', equipment: [], blocks: [{ ...block, movements: [movement] }] });
  return (
    <div className="up-next">
      <p className="up-next__label">Up next</p>
      <div>
        <p className="up-next__name">{exerciseName(next.target.exercise)}</p>
        <p className="up-next__work">{describeWork(next.target)}</p>
        {equipment.length > 0 && (
          <ul className="up-next__gear" aria-label="Equipment">
            {equipment.map((item) => (
              <li key={item}>
                <Tag>{equipmentLabel(item)}</Tag>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
