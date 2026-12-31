import { flattenWorkout, type ExerciseId, type Id, type SessionView, type SetResult, type WorkoutStep } from '@spark/domain';
import { Button, Dialog, Tag } from '@spark/ui';
import { Link } from 'react-router-dom';
import { useSourceSession } from '../data/progress';
import { ErrorCard, Loading, trainPath } from '../screens/parts';
import { describeResult, describeWork } from '../session/format';
import { exerciseName } from '../workout/format';
import { day } from './format';

export interface Source {
  sessionId: Id;
  /** Sets the tapped figure came from. */
  targetIds: readonly (Id | null)[];
}

/** The original sets behind a figure: prescribed, performed and corrected. */
export function SourceSheet({ source, exercise, onClose }: { source: Source; exercise: ExerciseId; onClose: () => void }) {
  const { data, error, refetch } = useSourceSession(source.sessionId);
  return (
    <Dialog title={data ? `Sets from ${day(data.session.localDate)}` : 'Source sets'} onClose={onClose}>
      {data ? (
        <Sets view={data} exercise={exercise} targetIds={source.targetIds} />
      ) : error !== undefined ? (
        <ErrorCard title="The session did not load" error={error} onRetry={refetch} />
      ) : (
        <Loading label="Loading sets…" />
      )}
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
    </Dialog>
  );
}

/** The latest earlier revision that says something different, if the set was corrected. */
export function correctedFrom(result: SetResult, revisions: readonly SetResult[] = []): SetResult | undefined {
  const same = (other: SetResult) =>
    describeResult(other) === describeResult(result) &&
    other.effort === result.effort &&
    other.exercise === result.exercise &&
    String(other.flags ?? '') === String(result.flags ?? '');
  return revisions
    .filter((r) => r.targetId === result.targetId && r.revision < result.revision && r.status !== 'voided' && !same(r))
    .sort((a, b) => b.revision - a.revision)[0];
}

function Sets({ view, exercise, targetIds }: { view: SessionView; exercise: ExerciseId; targetIds: Source['targetIds'] }) {
  const results = new Map(view.results.map((result) => [result.targetId, result]));
  const sets = flattenWorkout(view.session.prescription).filter(
    (step) => step.target.exercise === exercise || results.get(step.targetId)?.exercise === exercise,
  );
  return (
    <>
      <p className="muted">
        {view.session.prescription.name} · {exerciseName(exercise)}
      </p>
      <ol className="source-sets">
        {sets.map((step, i) => (
          <SetRow
            key={step.targetId}
            number={i + 1}
            step={step}
            result={results.get(step.targetId)}
            previous={results.has(step.targetId) ? correctedFrom(results.get(step.targetId)!, view.revisions) : undefined}
            used={targetIds.includes(step.targetId)}
          />
        ))}
      </ol>
      <Link className="back" to={trainPath(view.session.id)}>
        Open the whole session →
      </Link>
    </>
  );
}

function SetRow({
  number,
  step,
  result,
  previous,
  used,
}: {
  number: number;
  step: WorkoutStep;
  result: SetResult | undefined;
  previous: SetResult | undefined;
  used: boolean;
}) {
  const role = step.target.role === 'warmup' ? 'Warm-up' : 'Set';
  return (
    <li className={used ? 'source-sets__item source-sets__item--used' : 'source-sets__item'} aria-label={`${role} ${number}`}>
      <p className="source-sets__head">
        <strong>
          {role} {number}
        </strong>
        {used && <Tag>Used in this figure</Tag>}
        {previous && <Tag>✎ Corrected</Tag>}
      </p>
      <dl>
        <div>
          <dt>Target</dt>
          <dd>{describeWork(step.target)}</dd>
        </div>
        <div>
          <dt>Actual</dt>
          <dd>
            {result ? describeResult(result) : 'Not logged'}
            {result && result.exercise !== step.target.exercise && ` (${exerciseName(result.exercise)})`}
          </dd>
        </div>
        {previous && (
          <div>
            <dt>Before correction</dt>
            <dd>{describeResult(previous)}</dd>
          </div>
        )}
        {result && result.status !== 'skipped' && (
          <div>
            <dt>Effort</dt>
            <dd>{result.effort ? result.effort[0]!.toUpperCase() + result.effort.slice(1) : 'Not rated'}</dd>
          </div>
        )}
        {result?.flags && result.flags.length > 0 && (
          <div>
            <dt>Flags</dt>
            <dd>{result.flags.map((flag) => flag.replace('-', ' ')).join(', ')}</dd>
          </div>
        )}
      </dl>
    </li>
  );
}
