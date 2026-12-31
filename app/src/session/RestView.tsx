import { ENERGY_LABELS, REST_PREVIEW_MS } from '@spark/animations';
import { isPerformed, timerRemainingMs, type Timer } from '@spark/domain';
import { Button } from '@spark/ui';
import { MusicSlot, MusicSwitchSlot } from '../musicSlot';
import { exerciseName } from '../workout/format';
import { moodChange } from '../workout/musicMood';
import { blockTitle } from '../workout/WorkoutPreview';
import { EffortChips, Heading, LastSet, MoveCards, TimerRing } from './parts';
import { RestSpark } from './TrainingSpark';
import { UpNext, type StageProps } from './WorkView';

const TITLES = { set: 'Rest', transition: 'Switch moves', round: 'Round rest', block: 'Block rest', none: 'Rest' };

/** Recovery, with an optional word about the set just done. Ignoring every control here is fine. */
export function RestView({ training, step: next, block, now, heading, celebration, dispatch, ghost, timer, record }: StageProps & { timer: Timer; record: string | undefined }) {
  const { state, steps } = training;
  const remainingMs = timerRemainingMs(timer, now);
  const last = steps.find(({ targetId }) => targetId === state.lastTargetId);
  const result = last && state.results[last.targetId];
  const previewing = remainingMs <= REST_PREVIEW_MS && timer.state === 'running';
  const mood = moodChange(steps, state.lastTargetId, next);
  const newBlock = last && last.blockId !== next.blockId;
  return (
    <>
      <div className="rest__top">
        <Heading
          ref={heading}
          eyebrow={
            newBlock
              ? `Next block: ${blockTitle(block)}`
              : next.blockType === 'solo'
                ? `Then set ${next.round} of ${next.rounds}`
                : `Then round ${next.round} of ${next.rounds}`
          }
          title={TITLES[last?.restAfter.kind ?? 'set']}
        />
        <RestSpark next={next} remainingMs={remainingMs} paused={timer.state === 'paused'} celebration={celebration} size="var(--train-spark-rest)" />
      </div>
      {record && <p className="record">New record · {record}</p>}
      <TimerRing label="Rest left" remainingMs={remainingMs} durationSeconds={timer.durationSeconds}>
        {/* Says what Spark shows. It is a preview, not a call to start. */}
        <span className="ring__note">{previewing ? `Next: ${ENERGY_LABELS[next.target.energy].name}` : ''}</span>
      </TimerRing>
      {ghost}
      <div className="rest__controls">
        <Button variant="secondary" onClick={() => dispatch({ type: 'extend-rest', seconds: 15 })}>
          +15 s
        </Button>
        <Button variant="secondary" onClick={() => dispatch({ type: 'extend-rest', seconds: 30 })}>
          +30 s
        </Button>
        <Button variant="secondary" onClick={() => dispatch({ type: 'end-rest' })}>
          Skip rest
        </Button>
      </div>
      {mood && <MusicSwitchSlot key={next.targetId} mood={mood} />}
      {result && isPerformed(result) && (
        <EffortChips
          legend={next.blockType === 'solo' ? 'How was that set?' : `How was ${exerciseName(result.exercise)}?`}
          value={result.effort}
          onChange={(effort) => dispatch({ type: 'correct', targetId: result.targetId, actual: { effort } })}
        />
      )}
      {next.blockType === 'superset' ? (
        <MoveCards block={block} round={next.round} state={state} current={next.targetId} resting />
      ) : (
        <UpNext next={next} block={block} />
      )}
      <LastSet state={state} onUndo={(targetId) => dispatch({ type: 'undo', targetId })} />
      <MusicSlot />
    </>
  );
}
