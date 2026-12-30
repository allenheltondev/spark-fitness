import type { PlannedWorkout } from '@spark/domain';
import { useNavigate } from 'react-router-dom';
import { useAction } from '../data';
import { trainPath } from './parts';

export function useStartWorkout() {
  const action = useAction();
  const navigate = useNavigate();
  const start = async (workout: PlannedWorkout) => {
    const started = await action.run(`start:${workout.phaseId}:${workout.occurrenceId}`, (source, operation) =>
      source.startWorkout(workout, operation),
    );
    if (started) void navigate(trainPath(started.value.sessionId));
  };
  return { ...action, start };
}
