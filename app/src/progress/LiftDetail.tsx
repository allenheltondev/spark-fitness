import type { AthleteRecord, Metric, Series } from '@spark/analytics';
import { EXERCISE_CATALOG, getExercise, type ExerciseId, type Id, type Load } from '@spark/domain';
import { Button, Card, LineChart, Numeral, Screen, type SeriesKind } from '@spark/ui';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { ExerciseProgressDetail } from '../api';
import { useExerciseProgress, useProgressOverview } from '../data/progress';
import { ErrorCard, Loading, StaleNotice } from '../screens/parts';
import { exerciseName } from '../workout/format';
import { CalculationDetail } from './CalculationDetail';
import { day, GAP_NOTES, recordLabel, shortDay } from './format';
import { PhaseSelect } from './PhaseSelect';
import { RecordSpark } from './RecordSpark';
import { SourceSheet, type Source } from './SourceSheet';
import { LiftTrends } from './Trends';
import './progress.css';

export type View = 'estimated' | 'singles' | 'reps' | 'load' | 'trends';

export interface LiftState {
  lift: ExerciseId;
  view?: View | undefined;
  phaseId?: Id | undefined;
  reps?: number | undefined;
  /** The pinned weight as shown, such as `135 lb`. */
  load?: string | undefined;
}

const VIEWS: { id: View; label: string }[] = [
  { id: 'estimated', label: 'Est. max' },
  { id: 'singles', label: 'Singles' },
  { id: 'reps', label: 'Pin reps' },
  { id: 'load', label: 'Pin weight' },
  { id: 'trends', label: 'Trends' },
];

export function LiftDetail({ state, onChange }: { state: LiftState; onChange: (next: LiftState) => void }) {
  const { lift, phaseId } = state;
  const exercise = getExercise(lift);
  const supportsEstimate = exercise?.strengthLift !== undefined;
  const view = state.view ?? (supportsEstimate ? 'estimated' : 'reps');

  // Pins come from the data, so the first answer decides what to ask for next.
  const base = useExerciseProgress(lift, { phaseId });
  const pins = base.data?.pins;
  const reps = view === 'reps' ? (state.reps !== undefined && pins?.reps.includes(state.reps) ? state.reps : pins?.reps.at(-1)) : undefined;
  const load: Load | undefined =
    view === 'load' ? (pins?.loads.find(({ display }) => display === state.load) ?? pins?.loads.at(-1))?.load : undefined;
  const pinned = useExerciseProgress(lift, { phaseId, pinReps: reps, pinLoad: load });
  const { data, error, refetch } = pinned.data ? pinned : base;

  const overview = useProgressOverview(undefined).data;
  const known = overview?.exercises.map(({ exercise: e }) => e.id) ?? [];
  const [source, setSource] = useState<Source>();

  return (
    <Screen title={exerciseName(lift)}>
      <Link className="back" to="/progress">
        ← Progress
      </Link>
      {known.length > 1 && (
        <label className="field">
          Exercise
          <select value={lift} onChange={(event) => onChange({ lift: event.target.value, phaseId })}>
            {EXERCISE_CATALOG.filter(({ id }) => id === lift || known.includes(id)).map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!data ? (
        error !== undefined ? (
          <ErrorCard title="This lift did not load" error={error} onRetry={refetch} />
        ) : (
          <Loading label="Loading lift…" />
        )
      ) : (
        <>
          <StaleNotice error={error} onRetry={refetch} />
          <div className="views" role="group" aria-label="Series">
            {VIEWS.filter(({ id }) => supportsEstimate || id !== 'estimated').map(({ id, label }) => (
              <Button key={id} variant="quiet" aria-pressed={view === id} onClick={() => onChange({ ...state, view: id })}>
                {label}
              </Button>
            ))}
          </div>
          {view === 'reps' && data.pins.reps.length > 0 && (
            <label className="field">
              Pin a rep count
              <select value={reps ?? ''} onChange={(event) => onChange({ ...state, reps: Number(event.target.value) })}>
                {data.pins.reps.map((count) => (
                  <option key={count} value={count}>
                    {count} {count === 1 ? 'rep' : 'reps'}
                  </option>
                ))}
              </select>
            </label>
          )}
          {view === 'load' && data.pins.loads.length > 0 && (
            <label className="field">
              Pin a weight
              <select
                value={data.pins.loads.find((pin) => pin.load.value === load?.value)?.display ?? ''}
                onChange={(event) => onChange({ ...state, load: event.target.value })}
              >
                {data.pins.loads.map(({ display }) => (
                  <option key={display} value={display}>
                    {display}
                  </option>
                ))}
              </select>
            </label>
          )}
          {view === 'trends' ? (
            <LiftTrends exercise={lift} phaseId={phaseId} supportsEstimate={supportsEstimate} onSelect={setSource} />
          ) : (
            <SeriesPanel
              view={view}
              data={data}
              onSelect={setSource}
              celebration={
                overview && <RecordSpark records={overview.records.filter((r) => r.exercise.id === lift)} asOf={overview.asOf} />
              }
            />
          )}
          {data.phases.length > 0 && (
            <PhaseSelect
              label="Dates"
              all="All history"
              phases={data.phases}
              value={phaseId}
              onChange={(next) => onChange({ ...state, phaseId: next })}
            />
          )}
          {view !== 'trends' && <Bests data={data} onSelect={setSource} filtered={phaseId !== undefined} />}
        </>
      )}
      {source && <SourceSheet source={source} exercise={lift} onClose={() => setSource(undefined)} />}
    </Screen>
  );
}

interface Shown {
  metric: Metric<Series> | null;
  title: string;
  kind: SeriesKind;
  headline: string;
  axis: (unit: string) => string;
  hint: string;
}

function shownSeries(view: Exclude<View, 'trends'>, data: ExerciseProgressDetail): Shown {
  switch (view) {
    case 'estimated':
      return {
        metric: data.estimates,
        title: 'Estimated strength',
        kind: 'estimated',
        headline: 'Latest estimated max',
        axis: (unit) => `Estimated max (${unit})`,
        hint: 'Log a work set of 2 to 8 reps and rate it Hard or Maxed.',
      };
    case 'singles':
      return {
        metric: data.singles,
        title: 'Best singles',
        kind: 'measured',
        headline: 'Latest best single, lifted',
        axis: (unit) => `Single (${unit})`,
        hint: 'Log a set of exactly 1 rep. Estimates never appear here.',
      };
    case 'reps':
      return {
        metric: data.pinnedReps,
        title: 'Pinned reps',
        kind: 'measured',
        headline: 'Latest load at the pinned reps',
        axis: (unit) => `Load (${unit})`,
        hint: 'Log a work set with a load and reps.',
      };
    case 'load':
      return {
        metric: data.pinnedLoad,
        title: 'Pinned weight',
        kind: 'measured',
        headline: 'Latest reps at the pinned weight',
        axis: () => 'Reps',
        hint: 'Log a work set with a load and reps.',
      };
  }
}

function SeriesPanel({
  view,
  data,
  onSelect,
  celebration,
}: {
  view: Exclude<View, 'trends'>;
  data: ExerciseProgressDetail;
  onSelect: (source: Source) => void;
  celebration: ReactNode;
}) {
  const { metric, title, kind, headline, axis, hint } = shownSeries(view, data);
  const points = metric?.value?.points ?? [];
  const latest = points.at(-1);
  const open = (sessionId: string) => {
    const point = points.find((p) => p.sessionId === sessionId);
    if (point) onSelect({ sessionId, targetIds: [point.source.targetId] });
  };
  return (
    <>
      <Card aria-label={title}>
        <div className="headline">
          {latest && <Numeral label={`${headline} · ${shortDay(latest.localDate)}`} value={latest.display.text} />}
          {celebration}
        </div>
        <LineChart
          title={title}
          kind={kind}
          axisLabel={axis(metric?.unit ?? '')}
          integer={view === 'load'}
          points={points.map((point) => ({
            key: point.sessionId,
            date: point.localDate,
            value: point.value,
            text: point.display.text,
          }))}
          gaps={(metric?.value?.gaps ?? []).map(({ localDate, reason }) => ({ date: localDate, note: GAP_NOTES[reason] }))}
          onSelect={open}
          empty={
            <>
              <p>
                <strong>Nothing to chart yet.</strong>
              </p>
              {metric?.status === 'insufficient' && <p>{metric.missing.message}</p>}
              <p>{hint}</p>
            </>
          }
        />
        {points.length === 1 && <p className="muted">One session so far. A trend line starts with the second.</p>}
      </Card>
      {metric && <CalculationDetail key={metric.method} metric={metric} />}
    </>
  );
}

const RANK = ['heaviest-load', 'load-at-reps', 'reps-at-load', 'estimated-max'];

function Bests({
  data,
  onSelect,
  filtered,
}: {
  data: ExerciseProgressDetail;
  onSelect: (source: Source) => void;
  filtered: boolean;
}) {
  const reps = (record: AthleteRecord) => record.performance.reps ?? 0;
  const sorted = [...data.records].sort((a, b) => RANK.indexOf(a.category) - RANK.indexOf(b.category) || reps(a) - reps(b));
  const lifted = sorted.filter(({ kind }) => kind === 'lifted');
  const estimated = sorted.filter(({ kind }) => kind === 'estimated');
  if (sorted.length === 0) return null;
  const open = ({ metric }: AthleteRecord) => {
    const source = metric.sourceIds[0]!;
    onSelect({ sessionId: source.sessionId, targetIds: [source.targetId] });
  };
  return (
    <>
      {lifted.length > 0 && (
        <Card title={filtered ? 'Best lifts in these dates' : 'Best lifts'}>
          <ul className="records">
            {lifted.map((record) => (
              <li key={record.id}>
                <button type="button" className="best" onClick={() => open(record)}>
                  <span>
                    <strong>{recordLabel(record)}</strong>
                    <span className="muted">{day(record.localDate)}</span>
                  </span>
                  <strong className="measured">{record.performance.display}</strong>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {estimated.map((record) => (
        <Card key={record.id} title="Best estimate">
          <button type="button" className="best" onClick={() => open(record)}>
            <span>
              <strong>Calculated, not lifted</strong>
              <span className="muted">
                From {record.performance.display}, {day(record.localDate)}
              </span>
            </span>
            <strong className="estimate">{record.metric.display.text}</strong>
          </button>
        </Card>
      ))}
    </>
  );
}
