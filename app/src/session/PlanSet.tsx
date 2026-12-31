import type { SetTarget, TrainingState } from '@spark/domain';
import { Button } from '@spark/ui';
import { exerciseName } from '../workout/format';
import { describeResult } from './format';
import { EFFORTS } from './parts';

/** Under a prescribed set: what was done, with a way to put it right, or a way to get to it. */
export function PlanSet({ target, label, state, current, action, onEdit, onOpen }: {
  target: SetTarget;
  /** Such as `Set 2`. */
  label: string;
  state: TrainingState;
  current?: boolean;
  action: string;
  onEdit: () => void;
  /** Left out when open sets cannot be opened now. */
  onOpen?: (() => void) | undefined;
}) {
  const result = state.results[target.id];
  const name = `${exerciseName(target.exercise)}, ${label.toLowerCase()}`;
  if (!result) {
    if (current) return <span className="set__now">You are on this set</span>;
    return onOpen ? (
      <Button variant="quiet" className="set__action" data-set={target.id} aria-label={`${action}: ${name}`} onClick={onOpen}>
        {action}
      </Button>
    ) : null;
  }
  const effort = EFFORTS.find(([value]) => value === result.effort)?.[1];
  const did = result.exercise === target.exercise ? describeResult(result) : `${exerciseName(result.exercise)}, ${describeResult(result)}`;
  return (
    <Button variant="quiet" className="set__action set__action--logged" data-set={target.id} aria-label={`Correct ${name}. Logged ${did}`} onClick={onEdit}>
      <span>
        {result.status === 'skipped' ? '–' : '✓'} {did}
        {effort && ` · ${effort}`}
      </span>
      <span className="set__fix">Correct</span>
    </Button>
  );
}
