import { useNavigate } from 'react-router-dom';
import { useAction } from '../data';
import { trainPath } from './parts';

export function useStartWorkout() {
  const action = useAction();
  const navigate = useNavigate();
  const start = async (ref: { phaseId: string; occurrenceId: string }) => {
    const started = await action.run(`start:${ref.phaseId}:${ref.occurrenceId}`, (source, operation) =>
      source.startWorkout(ref, operation),
    );
    if (started) void navigate(trainPath(started.value.sessionId));
  };
  return { ...action, start };
}
