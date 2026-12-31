import { restDayClipId, restDayScene, sleepTapClipId, Spark, useSleepTap } from '@spark/animations';
import { addDays, flattenWorkout, type LocalDate, type SessionRecap, type TodayView } from '@spark/domain';
import { Button, Card, Numeral, Screen } from '@spark/ui';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { useAction, useCalendar, useDataSource, useToday } from '../data';
import { longDate, relativeDay, startOfWeek } from '../dates';
import { MusicStartSlot } from '../musicSlot';
import { RestDayStats } from '../progress';
import { openingMood } from '../workout/musicMood';
import { WorkoutPreview, WorkoutSummary } from '../workout/WorkoutPreview';
import { Brand } from './Brand';
import { EmptyState } from './EmptyState';
import { ActionError, capitalize, EntryLink, ErrorCard, Loading, primaryLink, sessionMinutes, StaleNotice, trainPath, workoutPath } from './parts';
import { useStartWorkout } from './useStartWorkout';
import './screens.css';

export function TodayScreen({ now = new Date() }: { now?: Date }) {
  const source = useDataSource();
  if (source) return <Today />;
  const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <>
      <Brand />
      <Screen title="Today" eyebrow={date}>
        <NoWorkoutYet />
      </Screen>
    </>
  );
}

const NoWorkoutYet = () => (
  <EmptyState
    spark={{ energy: 'chill', emotion: 'happy' }}
    title="No workout yet"
    message="When a training plan is published, your next session shows up here in full."
  />
);

function Today() {
  const { data: view, error, refetch } = useToday();
  const eyebrow = view && `${longDate(view.date)}${view.recoveryDay ? ' · Recovery day' : ''}`;
  return (
    <>
      <Brand />
      <Screen title="Today" eyebrow={eyebrow}>
        {view ? (
          <>
            <StaleNotice error={error} onRetry={refetch} />
            <TodayBody view={view} />
          </>
        ) : error !== undefined ? (
          <ErrorCard title="Today did not load" error={error} onRetry={refetch} />
        ) : (
          <Loading label="Loading today…" />
        )}
      </Screen>
    </>
  );
}

function TodayBody({ view }: { view: TodayView }) {
  switch (view.kind) {
    case 'resume':
      return (
        <>
          <Resume view={view} />
          <Notes view={view} />
        </>
      );
    case 'workout':
      return (
        <>
          <Planned view={view} />
          <Notes view={view} />
        </>
      );
    case 'recap':
      return (
        <>
          <div className="hero">
            <Spark energy="excited" emotion="proud" size="min(10rem, 45vw)" />
          </div>
          {view.recaps.map((recap) => (
            <Recap key={recap.session.id} recap={recap} />
          ))}
          <WeekStats today={view.date} />
          <NextUp view={view} />
          <Notes view={view} />
          <RestDayStats />
        </>
      );
    case 'rest':
      return <Rest view={view} />;
  }
}

type ViewOf<K extends TodayView['kind']> = Extract<TodayView, { kind: K }>;

function Planned({ view }: { view: ViewOf<'workout'> }) {
  const { workout } = view;
  const { start, busy, error } = useStartWorkout();
  return (
    <>
      <div className="lead">
        <div>
          <h2>{workout.workout.name}</h2>
          <p className="muted">
            {workout.phaseName}
            {workout.week !== null && ` · Week ${workout.week}`}
            {workout.emphasis && ` · ${capitalize(workout.emphasis)}`}
          </p>
        </div>
        <Spark energy="excited" emotion="happy" size="5.5rem" cue="hidden" />
      </div>
      <WorkoutSummary workout={workout.workout} />
      <MusicStartSlot mood={openingMood(workout.workout)} />
      <Button block disabled={busy} onClick={() => void start(workout)}>
        {busy ? 'Starting…' : 'Start workout'}
      </Button>
      <ActionError error={error} />
      <WorkoutPreview
        workout={workout.workout}
        substitutions={workout.exceptions}
        stateKey={`${workout.phaseId}:${workout.occurrenceId}`}
      />
    </>
  );
}

function Resume({ view }: { view: ViewOf<'resume'> }) {
  const { session, results } = view.current;
  const total = flattenWorkout(session.prescription).length;
  const logged = results.length;
  const action = useAction();
  const [confirming, setConfirming] = useState<'finish' | 'leave'>();
  const others = view.otherUnfinished.length;

  const end = (how: 'finish' | 'leave') =>
    void action.run(`${how}:${session.id}:${session.revision}`, (source, operation) =>
      how === 'finish'
        ? source.finishSession(session.id, session.revision, operation)
        : source.leaveSession(session.id, session.revision, operation),
    );

  return (
    <>
      <Card title="Workout in progress">
        <h3>{session.prescription.name}</h3>
        <p className="muted">
          Started {relativeDay(session.localDate, view.date)} · {logged} of {total} sets logged
        </p>
        <Link className={primaryLink} to={trainPath(session.id)}>
          Resume
        </Link>
        {confirming ? (
          <div className="confirm" role="group" aria-label={confirming === 'finish' ? 'Finish workout' : 'Leave workout'}>
            <p>
              {confirming === 'finish'
                ? 'Finish now? Sets you did not log stay unknown.'
                : 'Leave this workout unfinished? Logged sets are kept.'}
            </p>
            <div className="row">
              <Button variant="secondary" disabled={action.busy} onClick={() => end(confirming)}>
                {confirming === 'finish' ? 'Yes, finish' : 'Yes, leave it'}
              </Button>
              <Button variant="quiet" onClick={() => setConfirming(undefined)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="row">
            <Button variant="secondary" onClick={() => setConfirming('finish')}>
              Finish
            </Button>
            <Button variant="quiet" onClick={() => setConfirming('leave')}>
              Leave it
            </Button>
          </div>
        )}
        <ActionError error={action.error} />
        {others > 0 && (
          <p className="muted">
            {others} other unfinished {others === 1 ? 'workout comes' : 'workouts come'} up after this one.
          </p>
        )}
      </Card>
      <WorkoutSummary workout={session.prescription} />
      <WorkoutPreview
        workout={session.prescription}
        substitutions={session.planChanges ?? []}
        stateKey={`session:${session.id}`}
      />
    </>
  );
}

function Recap({ recap }: { recap: SessionRecap }) {
  const { session, performedSets, skippedSets, unloggedSets, exceptions } = recap;
  const minutes = sessionMinutes(session);
  return (
    <Card title={`Done: ${session.workoutName}`}>
      <div className="stats">
        <Numeral label="Sets done" value={performedSets} />
        <Numeral label="Exceptions" value={exceptions} />
        {minutes !== undefined && <Numeral label="Duration" value={minutes} unit="min" />}
      </div>
      {(skippedSets > 0 || unloggedSets > 0) && (
        <p className="muted">
          {[skippedSets > 0 && `${skippedSets} skipped`, unloggedSets > 0 && `${unloggedSets} not logged`]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
    </Card>
  );
}

/** Counts of this week's planned days. Performance analytics belong to Progress. */
function WeekStats({ today }: { today: LocalDate }) {
  const from = startOfWeek(today);
  const { data } = useCalendar(from, addDays(from, 6));
  if (!data) return null;
  const statuses = data.days.flatMap((day) => day.entries.map(({ status }) => status));
  const count = (status: string) => statuses.filter((value) => value === status).length;
  return (
    <Card title="This week">
      <div className="stats stats--week">
        <Numeral label="Done" value={data.days.flatMap((d) => d.sessions).filter((s) => s.status === 'completed').length} />
        <Numeral label="To go" value={count('planned')} />
        <Numeral label="Missed" value={count('missed')} />
        <Numeral label="Skipped" value={count('skipped')} />
      </div>
    </Card>
  );
}

function NextUp({ view }: { view: TodayView }) {
  if (!view.next) return null;
  return (
    <Card title="Next workout">
      <EntryLink entry={view.next} today={view.date} />
    </Card>
  );
}

/** Missed, skipped and left work, for information. Never in the way of today. */
function Notes({ view }: { view: TodayView }) {
  const shown = view.kind === 'workout' ? view.workout.occurrenceId : undefined;
  const entries = [
    ...view.missed,
    ...view.entries.filter(
      (entry) => entry.occurrenceId !== shown && (entry.status === 'skipped' || entry.status === 'abandoned'),
    ),
    ...(view.kind === 'workout'
      ? view.entries.filter((entry) => entry.occurrenceId !== shown && entry.status === 'planned')
      : []),
  ];
  if (entries.length === 0) return null;
  return (
    <aside className="notes" aria-label="Other workouts">
      <ul>
        {entries.map((entry) => (
          <li key={`${entry.phaseId}:${entry.occurrenceId}`}>
            <Link to={workoutPath(entry)}>
              {entry.status === 'planned' ? 'Also today' : capitalize(entry.status === 'abandoned' ? 'left' : entry.status)}
              : {entry.workoutName}, {relativeDay(entry.date, view.date)}.{' '}
              <span className="notes__action">View or move</span>
            </Link>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function Rest({ view }: { view: ViewOf<'rest'> }) {
  const from = startOfWeek(view.date);
  const week = useCalendar(from, addDays(from, 6));
  const nothingScheduled = !view.next && view.entries.length === 0 && view.missed.length === 0;
  if (nothingScheduled && week.data?.days.every((day) => day.status === 'empty')) return <NoWorkoutYet />;
  return (
    <>
      <RestingSpark date={view.date} />
      <div className="centered">
        <h2>{view.entries.length > 0 ? 'Nothing left today' : 'Rest day'}</h2>
        <p className="muted">
          {view.recoveryDay ? 'Recovery is on the plan.' : 'No workout is scheduled for today.'}
        </p>
      </div>
      <NextUp view={view} />
      <WeekStats today={view.date} />
      <Notes view={view} />
      <RestDayStats />
    </>
  );
}

function RestingSpark({ date }: { date: LocalDate }) {
  const { subject } = useAuth();
  const scene = restDayClipId(restDayScene(date, subject ?? ''));
  const { clipId, tap } = useSleepTap(scene);
  return (
    <div className="hero">
      <Spark
        energy="chill"
        emotion={scene === 'rest-coffee' ? 'happy' : 'sleepy'}
        clipId={clipId}
        size="min(14rem, 62vw)"
        {...(sleepTapClipId(scene) && { onPress: tap })}
      />
    </div>
  );
}
