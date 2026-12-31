import type { AthleteRecord } from '@spark/analytics';
import { Spark } from '@spark/animations';
import { deriveSessionExceptions, formatBoxHeight, formatLoad, isPerformed, type Mood, type SessionView, type SetDifference, type SetTarget } from '@spark/domain';
import { Button, Card, Numeral, Screen } from '@spark/ui';
import { useNavigate } from 'react-router-dom';
import { useAction, useGhosts, useRecords } from '../data';
import { GhostRecap } from '../ghost';
import { ActionError, sessionMinutes } from '../screens/parts';
import { exerciseName, formatSeconds } from '../workout/format';
import { WorkoutPreview } from '../workout/WorkoutPreview';
import { describeWork } from './format';
import { LastSet } from './parts';
import { PlanSet } from './PlanSet';
import type { Training } from './useTraining';

const MOODS: readonly (readonly [NonNullable<Mood['change']>, string])[] = [
  ['worse', 'Worse'],
  ['same', 'Same'],
  ['better', 'Better'],
];

const CATEGORY = {
  'heaviest-load': ({ qualifier }: AthleteRecord) => (qualifier ? `heaviest yet, ${qualifier}` : 'heaviest yet'),
  'load-at-reps': (record: AthleteRecord) => `best ${record.qualifier}`,
  'reps-at-load': (record: AthleteRecord) => `most reps at ${record.qualifier}`,
  // A calculation, never presented as something lifted.
  'estimated-max': () => 'estimated max',
};
export const describeRecord = (record: AthleteRecord) =>
  `${record.exercise.name}, ${CATEGORY[record.category](record)}: ${record.metric.display.text}`;

/** What actually happened. Everything here is optional: "Done" is always one tap away. */
export function Recap({ view, training, onEdit }: { view: SessionView; training: Training; onEdit: (targetId: string) => void }) {
  const { session } = view;
  const { state, steps, controller } = training;
  const navigate = useNavigate();
  const records = useRecords(session.id);
  const ghosts = useGhosts(session.id);
  const results = Object.values(state.results);
  // The API's own rule, applied here so that a correction shows at once and without a connection.
  const { exceptions } = deriveSessionExceptions(session, results);
  const skipped = results.filter(({ status }) => status === 'skipped').length;
  const open = steps.length - results.length;
  const minutes = sessionMinutes(session);

  return (
    <Screen title={session.prescription.name} eyebrow="Workout done">
      <div className="lead">
        <div className="stats">
          <Numeral label="Sets done" value={results.filter(isPerformed).length} unit={`of ${steps.length}`} />
          {minutes !== undefined && <Numeral label="Duration" value={minutes} unit="min" />}
        </div>
        <Spark energy="excited" emotion="proud" clipId="celebration" size="7rem" cue="hidden" />
      </div>
      {(skipped > 0 || open > 0) && (
        <p className="muted">
          {[skipped > 0 && `${skipped} skipped`, open > 0 && `${open} not logged`].filter(Boolean).join(' · ')}
        </p>
      )}
      <LastSet state={state} onUndo={(targetId) => controller.dispatch({ type: 'undo', targetId })} />
      {records.data && records.data.records.length > 0 && (
        <Card title="New records">
          <ul className="recap__list">
            {records.data.records.map((record) => (
              <li key={record.id}>{describeRecord(record)}</li>
            ))}
          </ul>
        </Card>
      )}
      <Card title={exceptions.length === 0 ? 'Everything logged went to plan' : 'Different from plan'}>
        {exceptions.length > 0 && (
          <ul className="recap__list">
            {exceptions.map(({ targetId, target, round, differences }) => (
              <li key={targetId}>
                <strong>
                  {exerciseName(target.exercise)}, {setWord(training, targetId)} {round}
                </strong>
                <span>{differences.map((difference) => describeDifference(difference, target)).join(' · ')}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {ghosts.data && <GhostRecap training={training} ghosts={ghosts.data.blocks} />}
      <MoodChoice view={view} />
      <Button block onClick={() => void navigate('/')}>
        Done
      </Button>
      <h2>Your sets</h2>
      <WorkoutPreview
        workout={session.prescription}
        substitutions={session.planChanges ?? []}
        stateKey={`recap:${session.id}`}
        renderSet={(target, label) => (
          <PlanSet target={target} label={label} state={state} action="Log it" onEdit={() => onEdit(target.id)} onOpen={() => onEdit(target.id)} />
        )}
      />
    </Screen>
  );
}

const setWord = ({ steps }: Training, targetId: string) =>
  steps.find((step) => step.targetId === targetId)?.blockType === 'solo' ? 'set' : 'round';

function describeDifference(difference: SetDifference, target: SetTarget): string {
  const count = (value: number | null) => value ?? 'unknown';
  switch (difference.kind) {
    case 'skipped':
      return `Skipped. Planned ${describeWork(target)}`;
    case 'substitution':
      return `${exerciseName(difference.actual)} instead`;
    case 'load':
      return `${difference.actual ? formatLoad(difference.actual) : 'No load'}, planned ${difference.planned ? formatLoad(difference.planned) : 'none'}`;
    case 'reps':
      return `${count(difference.actual)} reps, planned ${difference.planned}`;
    case 'duration':
      return `${difference.actual === null ? 'Unknown time' : formatSeconds(difference.actual)}, planned ${formatSeconds(difference.planned)}`;
    case 'box-height':
      return `${difference.actual ? formatBoxHeight(difference.actual) : 'Unknown box'}, planned ${formatBoxHeight(difference.planned)}`;
    case 'distance':
      return `${difference.actual ? describeWork({ distance: difference.actual }) : 'Unknown distance'}, planned ${describeWork({ distance: difference.planned })}`;
  }
}

function MoodChoice({ view: { session } }: { view: SessionView }) {
  const action = useAction();
  const chosen = session.mood?.change;
  const choose = (change: Mood['change']) => {
    const { change: _, ...rest } = session.mood ?? {};
    const mood = { ...rest, ...(change && { change }) };
    void action.run(`mood:${session.id}:${session.revision}:${change}`, (source, operation) =>
      source.setMood(session.id, session.revision, Object.keys(mood).length > 0 ? mood : null, operation),
    );
  };
  return (
    <div>
      <fieldset className="chips chips--even">
        <legend>How do you feel compared with before? (optional)</legend>
        {MOODS.map(([change, label]) => (
          <Button
            key={change}
            variant="quiet"
            aria-pressed={chosen === change}
            disabled={action.busy}
            onClick={() => choose(chosen === change ? undefined : change)}
          >
            {label}
          </Button>
        ))}
      </fieldset>
      <ActionError error={action.error} />
    </div>
  );
}
