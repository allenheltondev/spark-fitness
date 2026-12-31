import { formatLead, ghostRace, type GhostRun, type Metric } from '@spark/analytics';
import type { Id } from '@spark/domain';
import { VisuallyHidden } from '@spark/ui';
import { shortDate } from '../dates';
import { useNow, type Training } from '../session/useTraining';
import { GhostMark } from './GhostMark';
import './ghost.css';

/**
 * The race for one block, beside the set. Nothing here can be tapped, so it never comes between the
 * athlete and the log button. Every figure is from `@spark/analytics`.
 */
export function GhostStrip({ training, blockId, ghost }: { training: Training; blockId: Id; ghost: Metric<GhostRun> }) {
  const { view, state, steps } = training;
  const results = Object.values(state.results);
  const paused = state.execution.stage === 'finished' || state.execution.pausedAt !== undefined;
  const raceAt = (now: number) =>
    ghostRace({ session: view.session, results, blockId, now: new Date(now).toISOString(), ghost });
  const first = raceAt(training.at);
  const now = useNow(!paused && first.status === 'available' && !first.value.finished, training.at);
  const race = raceAt(now);

  if (ghost.status === 'insufficient') {
    // Said once, as the block begins. Blocks that are never raced say nothing.
    const begun = steps.some((step) => step.blockId === blockId && state.results[step.targetId]);
    if (begun || ghost.missing.code === 'not_raced') return null;
    return (
      <p className="ghost ghost--none">
        <GhostMark />
        <span>
          No ghost. {ghost.missing.message}
          {ghost.missing.code !== 'review_required' && ' This run can set the mark.'}
        </span>
      </p>
    );
  }

  if (race.status === 'insufficient' && race.missing.code !== 'checkpoint_not_reached') {
    return (
      <p className="ghost ghost--none" role="status">
        <GhostMark />
        <span>Ghost race off. {race.missing.message}</span>
      </p>
    );
  }

  const best = `Best ${ghost.display.text} · ${shortDate(ghost.value.localDate)}`;
  const value = race.value;
  const share = (count: number) => `${(100 * count) / ghost.value.splitsMs.length}%`;
  return (
    <div className="ghost" role="group" aria-label="Ghost race">
      <p className="ghost__line">
        {/* The track has its own ghost. */}
        {!value && <GhostMark />}
        <strong className={`ghost__lead ghost__lead--${value?.outcome ?? 'even'}`} data-testid="ghost-lead">
          {race.status === 'available' ? race.display.text : 'Ghost ready'}
        </strong>
        <span className="ghost__best">{best}</span>
      </p>
      {value && (
        <>
          <div className="ghost__track" aria-hidden="true" data-you={value.checkpoint} data-ghost={value.ghostCheckpoint}>
            <span className="ghost__you" style={{ width: share(value.checkpoint) }} />
            <span className="ghost__runner" style={{ left: share(value.ghostCheckpoint) }}>
              <GhostMark />
            </span>
          </div>
          {/* Announced when a set is done, not every second. */}
          <VisuallyHidden>
            <span aria-live="polite">
              {value.checkpoint > 0 &&
                `Ghost race: ${value.finished ? race.display.text : formatLead(value.splitLeadSeconds)} after set ${value.checkpoint} of ${value.checkpoints}.`}
            </span>
          </VisuallyHidden>
        </>
      )}
    </div>
  );
}
