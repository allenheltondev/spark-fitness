import type { LocalDate, PlannedWorkout } from '@spark/domain';
import { Button, Screen } from '@spark/ui';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAction, useDataSource, useWorkout } from '../data';
import { longDate, shortDate } from '../dates';
import { WorkoutPreview, WorkoutSummary } from '../workout/WorkoutPreview';
import { Brand } from './Brand';
import { MoveDialog } from './MoveDialog';
import { ActionError, ErrorCard, Loading, primaryLink, StaleNotice, StatusBadge, trainPath } from './parts';
import { useStartWorkout } from './useStartWorkout';
import './screens.css';

export function WorkoutScreen() {
  const { phaseId = '', occurrenceId = '' } = useParams();
  if (!useDataSource()) return null;
  return <Workout key={`${phaseId}:${occurrenceId}`} phaseId={phaseId} occurrenceId={occurrenceId} />;
}

function Workout({ phaseId, occurrenceId }: { phaseId: string; occurrenceId: string }) {
  const { data, error, refetch } = useWorkout({ phaseId, occurrenceId });
  return (
    <>
      <Brand />
      <Link className="back" to={data ? `/calendar?date=${data.date}` : '/calendar'}>
        ‹ Calendar
      </Link>
      <Screen title={data?.workout.name ?? 'Workout'} eyebrow={data && longDate(data.date)}>
        {data ? (
          <>
            <StaleNotice error={error} onRetry={refetch} />
            <Details workout={data} />
          </>
        ) : error !== undefined ? (
          <ErrorCard title="This workout did not load" error={error} onRetry={refetch} />
        ) : (
          <Loading label="Loading workout…" />
        )}
      </Screen>
    </>
  );
}

function Details({ workout }: { workout: PlannedWorkout }) {
  const { status, session, phaseRevision } = workout;
  const starter = useStartWorkout();
  const edit = useAction();
  const [moving, setMoving] = useState(false);
  const [done, setDone] = useState<string>();
  const id = `${workout.phaseId}:${workout.occurrenceId}:${phaseRevision}`;
  // Started and finished days are history; the API refuses to edit them.
  const editable = !session || session.status === 'abandoned';

  const move = async (toDate: LocalDate) => {
    setDone(undefined);
    const moved = await edit.run(`move:${id}:${toDate}`, (source, operation) =>
      source.moveWorkout(workout, toDate, operation),
    );
    setMoving(false);
    if (moved) setDone(`Moved to ${shortDate(toDate)}.`);
  };
  const skip = async (skipped: boolean) => {
    setDone(undefined);
    const changed = await edit.run(`skip:${id}:${skipped}`, (source, operation) =>
      source.setSkipped(workout, skipped, operation),
    );
    if (changed) setDone(skipped ? 'Skipped. The rest of the plan is unchanged.' : 'Restored.');
  };

  return (
    <>
      <p>
        <StatusBadge status={status} />
        {workout.moved && <span className="muted"> · Moved from {shortDate(workout.originalDate)}</span>}
      </p>
      <WorkoutSummary workout={workout.workout} />
      {session?.status === 'active' ? (
        <Link className={primaryLink} to={trainPath(session.id)}>
          Resume
        </Link>
      ) : (
        status !== 'finished' &&
        status !== 'skipped' && (
          <Button block disabled={starter.busy} onClick={() => void starter.start(workout)}>
            {starter.busy ? 'Starting…' : 'Start workout'}
          </Button>
        )
      )}
      <ActionError error={starter.error} />
      {editable && (
        <div className="row">
          <Button variant="secondary" disabled={edit.busy} onClick={() => setMoving(true)}>
            Move
          </Button>
          {status === 'skipped' ? (
            <Button variant="secondary" disabled={edit.busy} onClick={() => void skip(false)}>
              Restore
            </Button>
          ) : (
            status !== 'abandoned' && (
              <Button variant="quiet" disabled={edit.busy} onClick={() => void skip(true)}>
                Skip
              </Button>
            )
          )}
        </div>
      )}
      {done && (
        <p className="notice" role="status">
          {done}
        </p>
      )}
      <ActionError error={edit.error} />
      <WorkoutPreview
        workout={workout.workout}
        substitutions={workout.exceptions}
        stateKey={`${workout.phaseId}:${workout.occurrenceId}`}
      />
      {moving && <MoveDialog workout={workout} busy={edit.busy} onMove={(date) => void move(date)} onClose={() => setMoving(false)} />}
    </>
  );
}
