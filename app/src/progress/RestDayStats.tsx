import type { AthleteRecord, StrengthTotal } from '@spark/analytics';
import type { ExerciseId, Id } from '@spark/domain';
import { Card, Sparkline, Tag } from '@spark/ui';
import { Link } from 'react-router-dom';
import { ApiError, type ProgressOverview } from '../api';
import { useProgressOverview } from '../data/progress';
import { CalculationDetail } from './CalculationDetail';
import { recordLabel, shortDay, textOf } from './format';
import { RecordSpark } from './RecordSpark';
import './progress.css';

export const liftPath = (exercise: ExerciseId, phaseId?: Id) =>
  `/progress?${new URLSearchParams({ lift: exercise, ...(phaseId && { phase: phaseId }) }).toString()}`;

/** For Today. An extra there, so nothing about it asks for attention: Progress explains a failure and retries. */
export function RestDayStats() {
  const { data, error } = useProgressOverview();
  if (data) return data.exercises.length > 0 && <Stats data={data} />;
  // Offline this can also be a token that could not be renewed. Without a profile there is nothing to show.
  const missing = error !== undefined && !(error instanceof ApiError && error.failure.kind === 'not-found');
  return missing && <p className="muted">Lifts and records need a connection. They are not available right now.</p>;
}

/** Totals, key lifts, records and adherence. `celebrate` lets Spark react to a new record, once ever. */
export function Stats({ data, celebrate = false }: { data: ProgressOverview; celebrate?: boolean }) {
  const { projected, achieved, phase } = data;
  return (
    <>
      <KeyLifts data={data} />
      {projected && (
        <Total
          title="Projected total"
          tag="Estimated"
          note="From the latest estimated max of each lift. Not a lifted total."
          total={projected}
        />
      )}
      {achieved && (
        <Total
          title="Lifted total"
          tag="Measured"
          note={`Actual singles, ${shortDay(achieved.window.from)} to ${shortDay(achieved.window.to)}.`}
          total={achieved}
        />
      )}
      <Records data={data} celebrate={celebrate} />
      {phase && <Adherence data={data} />}
    </>
  );
}

const LIFT_NAMES = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' } as const;

function Total({ title, tag, note, total }: { title: string; tag: string; note: string; total: StrengthTotal }) {
  return (
    <Card title={title}>
      <p className="total__head">
        <Tag>{tag}</Tag>
        {total.total.status === 'available' ? (
          <strong className="total__value">{total.total.display.text}</strong>
        ) : (
          <strong>Withheld</strong>
        )}
      </p>
      {total.total.status === 'insufficient' && <p>{total.total.missing.message}</p>}
      <ul className="total__parts">
        {total.components.map(({ lift, localDate, metric }) => (
          <li key={lift}>
            <span>{LIFT_NAMES[lift]}</span>
            <span>
              <strong>{textOf(metric) ?? 'No qualifying set'}</strong>
              {localDate && <span className="muted"> · {shortDay(localDate)}</span>}
            </span>
          </li>
        ))}
      </ul>
      <p className="muted">{note}</p>
      <CalculationDetail metric={total.total} title={`How the ${title.toLowerCase()} works`} />
    </Card>
  );
}

function KeyLifts({ data }: { data: ProgressOverview }) {
  const lifts = data.exercises.filter(({ exercise }) => exercise.supportsEstimate);
  if (lifts.length === 0) return null;
  return (
    <Card title="Key lifts">
      <ul className="lifts">
        {lifts.map(({ exercise, latestEstimate, bestEstimate, best }) => {
          const trend = data.trends.find((t) => t.exercise === exercise.id)?.points ?? [];
          return (
            <li key={exercise.id}>
              <Link className="lift" to={liftPath(exercise.id, data.phase?.current ? undefined : data.phase?.id)}>
                <span className="lift__text">
                  <span className="entry__name">{exercise.name}</span>
                  <span>
                    {latestEstimate.display ? (
                      <>
                        Latest estimate <strong className="estimate">{latestEstimate.display.text}</strong>
                      </>
                    ) : (
                      'No estimate yet'
                    )}
                  </span>
                  {bestEstimate.display && <span className="muted">Best estimate {bestEstimate.display.text}</span>}
                  {best && (
                    <span className="muted">
                      Best lifted <strong className="measured">{best.performance.display}</strong>, {shortDay(best.localDate)}
                    </span>
                  )}
                </span>
                <Sparkline kind="estimated" points={trend.map(({ localDate, value }) => ({ date: localDate, value }))} />
                <span className="lift__chevron" aria-hidden="true">
                  ›
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Records({ data, celebrate }: { data: ProgressOverview; celebrate: boolean }) {
  // One row per record set: the same set often holds "heaviest" and "heaviest for 5 reps".
  const bySet = new Map<string, AthleteRecord>();
  for (const record of data.records) {
    const key = `${record.kind}:${record.metric.sourceIds[0]?.ref}`;
    if (!bySet.has(key)) bySet.set(key, record);
  }
  const recent = [...bySet.values()].slice(0, 4);
  return (
    <Card title="Recent records">
      {celebrate && <RecordSpark records={data.records} asOf={data.asOf} />}
      {recent.length === 0 ? (
        <p className="muted">Beat an earlier result and it shows up here. First results are your starting line.</p>
      ) : (
        <ul className="records">
          {recent.map((record) => (
            <li key={record.id}>
              <Link className="best" to={liftPath(record.exercise.id)}>
                <span>
                  <strong>{record.exercise.name}</strong>
                  <span className="muted">
                    {recordLabel(record)} · {shortDay(record.localDate)}
                  </span>
                </span>
                <strong className={record.kind === 'lifted' ? 'measured' : 'estimate'}>{record.metric.display.text}</strong>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const OUTCOMES = [
  ['completed', 'Done'],
  ['upcoming', 'To go'],
  ['skipped', 'Skipped'],
  ['abandoned', 'Left early'],
  ['unknown', 'No log'],
] as const;

function Adherence({ data }: { data: ProgressOverview }) {
  const { adherence, phase } = data;
  return (
    <Card title={phase!.current ? 'This phase' : phase!.name}>
      {adherence.status === 'insufficient' ? (
        <p className="muted">{adherence.missing.message}</p>
      ) : (
        <>
          <p>{adherence.display.text}</p>
          <dl className="counts">
            {OUTCOMES.filter(([key]) => key === 'completed' || adherence.value.counts[key] > 0).map(([key, label]) => (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{adherence.value.counts[key]}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </Card>
  );
}
