import { ENERGY_LABELS } from '@spark/animations';
import type { Block, Effort, SetTarget, TrainingState, WorkoutStep } from '@spark/domain';
import { Button, VisuallyHidden } from '@spark/ui';
import { Fragment, type ReactNode, type Ref } from 'react';
import { exerciseName } from '../workout/format';
import { bigFigures, describeResult, describeWork, formatClock } from './format';

/** Reserved for playback above the primary actions. Training works in silence until that is decided. */
export const MusicSlot = () => null;

export function Heading({ ref, eyebrow, title, children }: { ref: Ref<HTMLHeadingElement>; eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <header className="train__heading">
      <p className="train__eyebrow">{eyebrow}</p>
      <h1 ref={ref} tabIndex={-1}>
        {title}
      </h1>
      {children}
    </header>
  );
}

/** One mark per set or round of a movement. The text beside it says the same. */
export function SetDots({ steps, state, current }: { steps: readonly WorkoutStep[]; state: TrainingState; current: string }) {
  if (steps.length > 8) return null;
  return (
    <span className="dots" aria-hidden="true">
      {steps.map(({ targetId }) => {
        const result = state.results[targetId];
        const mark = result ? (result.status === 'skipped' ? 'skipped' : 'done') : targetId === current ? 'current' : 'open';
        return (
          <span key={targetId} className={`dots__dot dots__dot--${mark}`}>
            {mark === 'done' ? '✓' : mark === 'skipped' ? '–' : ''}
          </span>
        );
      })}
    </span>
  );
}

export function BigTarget({ target, size = 'full' }: { target: SetTarget; size?: 'full' | 'card' }) {
  const { figures, note } = bigFigures(target);
  return (
    <p className={`figures figures--${size}`}>
      <VisuallyHidden>{describeWork(target)}</VisuallyHidden>
      <span className="figures__row" aria-hidden="true" data-testid="figures">
        {figures.map((figure) => (
          <span key={figure}>{figure}</span>
        ))}
      </span>
      {note && (
        <span className="figures__note" aria-hidden="true">
          {note}
        </span>
      )}
    </p>
  );
}

export function EnergyLine({ target }: { target: SetTarget }) {
  return (
    <p className="energy">
      <span>{ENERGY_LABELS[target.energy].name}</span>
      {target.targetRpe !== undefined && <span className="energy__rpe"> · RPE {target.targetRpe}</span>}
    </p>
  );
}

/** Not a live region: a screen reader would read every second. */
export function TimerRing({ label, remainingMs, durationSeconds, children }: { label: string; remainingMs: number; durationSeconds: number; children?: ReactNode }) {
  const share = durationSeconds > 0 ? Math.min(remainingMs / (durationSeconds * 1000), 1) : 0;
  return (
    <div className="ring">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="ring__track" cx="50" cy="50" r="45" />
        <circle className="ring__left" cx="50" cy="50" r="45" pathLength="1" {...(share < 1 && { strokeDasharray: `${share} 1` })} />
      </svg>
      <div className="ring__face">
        <span role="timer" aria-label={label} className="ring__clock">
          {formatClock(remainingMs)}
        </span>
        {children}
      </div>
    </div>
  );
}

/** Both moves of a superset, or what follows in a circuit. */
export function MoveCards({ block, round, state, current, resting = false }: {
  block: Block;
  round: number;
  state: TrainingState;
  current: string;
  resting?: boolean;
}) {
  return (
    <ol className="moves" aria-label={`Moves in round ${round}`}>
      {block.movements.map((movement, index) => {
        const target = movement.sets[round - 1]!;
        const result = state.results[target.id];
        const now = target.id === current;
        const open = resting ? (now ? 'Next' : 'Then') : now ? 'Now' : 'Next';
        return (
          <li key={movement.id} className="move" aria-current={now ? 'step' : undefined}>
            <span className="move__letter">{String.fromCharCode(65 + index)}</span>
            <div>
              <p className="move__name">{exerciseName(movement.exercise)}</p>
              <BigTarget target={target} size="card" />
            </div>
            <span className="move__state">{result ? (result.status === 'skipped' ? 'Skipped' : '✓ Done') : open}</span>
          </li>
        );
      })}
    </ol>
  );
}

export const EFFORTS: readonly (readonly [Effort, string])[] = [
  ['easy', 'Easy'],
  ['solid', 'Solid'],
  ['hard', 'Hard'],
  ['maxed', 'Maxed'],
];

/** Tapping the chosen one again clears it. */
export function EffortChips({ legend, value, onChange }: { legend: string; value: Effort | undefined; onChange: (effort: Effort | null) => void }) {
  return (
    <fieldset className="efforts">
      <legend>
        {legend} <span className="muted">Optional</span>
      </legend>
      {EFFORTS.map(([effort, label]) => (
        <Button key={effort} variant="quiet" aria-pressed={value === effort} onClick={() => onChange(value === effort ? null : effort)}>
          {label}
        </Button>
      ))}
    </fieldset>
  );
}

/** Stays until the next set is logged, so nobody has to dismiss it. */
export function LastSet({ state, onUndo }: { state: TrainingState; onUndo: (targetId: string) => void }) {
  const result = state.lastTargetId ? state.results[state.lastTargetId] : undefined;
  if (!result) return null;
  return (
    <div className="last">
      <p>
        {result.status === 'skipped' ? (
          'Set skipped'
        ) : (
          <>
            <span className="last__tick" aria-hidden="true">
              ✓
            </span>{' '}
            <VisuallyHidden>Logged </VisuallyHidden>
            {describeResult(result)
              .split(' · ')
              .map((part, i) => (
                <Fragment key={part}>
                  {i > 0 && ' · '}
                  <span className="nowrap">{part}</span>
                </Fragment>
              ))}
          </>
        )}
      </p>
      <Button variant="quiet" onClick={() => onUndo(result.targetId)}>
        Undo
      </Button>
    </div>
  );
}
