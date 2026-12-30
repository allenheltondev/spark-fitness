import type { Metric, StrengthTrend, Trend, TrendSeries } from '@spark/analytics';
import type { ExerciseId, Id } from '@spark/domain';
import { Card, LineChart, Tag } from '@spark/ui';
import { Link } from 'react-router-dom';
import { useTrends } from '../data/progress';
import { ErrorCard, Loading, StaleNotice } from '../screens/parts';
import { CalculationDetail } from './CalculationDetail';
import { GAP_NOTES, shortDay } from './format';
import type { Source } from './SourceSheet';
import './progress.css';

/** The words of a trend, or what is still missing. Never a rate that the data does not support. */
function TrendWords({ trend }: { trend: Metric<Trend> }) {
  if (trend.status === 'insufficient') {
    return (
      <>
        <p className="trend">Too little to call a trend</p>
        <p>{trend.missing.message}</p>
      </>
    );
  }
  const { direction, from, to, pairs } = trend.value;
  const total = pairs.higher + pairs.lower + pairs.equal;
  const [count, word] = pairs.lower > pairs.higher ? [pairs.lower, 'lower'] : [pairs.higher, 'higher'];
  return (
    <>
      <p className="trend">{trend.display.text}</p>
      <p className="muted">
        {shortDay(from)} to {shortDay(to)}.{' '}
        {pairs.equal === total
          ? 'Every session was the same.'
          : `The later session was ${word} in ${count} of ${total} pairs${direction === 'none' ? ', which chance or a small change could explain' : ''}.`}
      </p>
    </>
  );
}

/** Strength, density and pace of one lift, for the lift screen. */
export function LiftTrends({
  exercise,
  phaseId,
  supportsEstimate,
  onSelect,
}: {
  exercise: ExerciseId;
  phaseId: Id | undefined;
  supportsEstimate: boolean;
  onSelect: (source: Source) => void;
}) {
  const { data, error, refetch } = useTrends({ exercise, phaseId });
  const trends = data?.exercise;
  if (!data || !trends) {
    return error !== undefined ? (
      <ErrorCard title="Trends did not load" error={error} onRetry={refetch} />
    ) : (
      <Loading label="Loading trends…" />
    );
  }
  return (
    <>
      <StaleNotice error={error} onRetry={refetch} />
      <p className="muted">
        Sessions from {shortDay(data.period.from)} to {shortDay(data.period.to)}
      </p>
      {supportsEstimate && <Strength strength={trends.strength} />}
      <Measured
        title="Training density"
        about="How much you lift for each minute of work and rest."
        axis={`Density (${trends.density.series.unit})`}
        {...trends.density}
        onSelect={onSelect}
        hint="Finish a workout with loaded working sets."
      />
      <Measured
        title="Pace decay"
        about="How much longer your later rounds take than your first ones."
        axis="Later rounds (% slower)"
        {...trends.pace}
        onSelect={onSelect}
        hint="Finish a workout with at least 3 sets of the same work, and log each one as you do it."
      />
    </>
  );
}

function Strength({ strength: { trend, backtest, forecast } }: { strength: StrengthTrend }) {
  return (
    <Card title="Strength trend">
      <p>
        <Tag>Estimated</Tag>
      </p>
      <TrendWords trend={trend} />
      <h3>Next session</h3>
      {forecast.status === 'available' ? (
        <>
          <p>
            <strong className="estimate">{forecast.display.text}</strong> estimated max around {shortDay(forecast.value.date)}. Not a lift to
            attempt.
          </p>
          <p className="muted">
            In {forecast.value.testedOn} past sessions this method missed by {forecast.value.averageMiss.text} on average and{' '}
            {forecast.value.largestMiss.text} at most.
          </p>
        </>
      ) : (
        <p>
          <strong>No forecast.</strong> {trend.status === 'available' ? forecast.missing.message : 'It needs a trend first.'}
        </p>
      )}
      {forecast.status === 'insufficient' && backtest.status === 'available' && <p className="muted">{backtest.display.text}.</p>}
      <CalculationDetail metric={trend} title="How the strength trend works" counted="Sessions used" />
      <CalculationDetail metric={backtest} title="How the forecast is tested" counted="Sessions held back" />
      {forecast.status === 'available' && (
        <CalculationDetail metric={forecast} title="How the forecast works" counted="Sessions used" />
      )}
    </Card>
  );
}

function Measured({
  title,
  about,
  axis,
  hint,
  series,
  trend,
  onSelect,
}: {
  title: string;
  about: string;
  axis: string;
  hint: string;
  series: Metric<TrendSeries>;
  trend: Metric<Trend>;
  onSelect: (source: Source) => void;
}) {
  const points = series.value?.points ?? [];
  const name = title.toLowerCase();
  return (
    <Card title={title}>
      <p className="muted">{about}</p>
      {points.length > 0 && <TrendWords trend={trend} />}
      <LineChart
        title={title}
        kind="measured"
        kindLabel="From logged sets"
        noteLabel="Flagged, not in the trend"
        axisLabel={axis}
        points={points.map(({ sessionId, localDate, value, display, flagged }) => ({
          key: sessionId,
          date: localDate,
          value,
          text: display.text,
          note: flagged ? 'flagged' : undefined,
        }))}
        gaps={(series.value?.gaps ?? []).map(({ localDate, reason }) => ({ date: localDate, note: GAP_NOTES[reason] }))}
        onSelect={(sessionId) => {
          const point = points.find((p) => p.sessionId === sessionId);
          if (point) onSelect({ sessionId, targetIds: point.targetIds });
        }}
        empty={
          <>
            <p>
              <strong>Nothing to compare yet.</strong>
            </p>
            <p>{hint}</p>
          </>
        }
      />
      <CalculationDetail metric={series} title={`How ${name} works`} />
      {points.length > 0 && <CalculationDetail metric={trend} title={`How the ${name} trend works`} counted="Sessions used" />}
    </Card>
  );
}

const MOODS = [
  ['better', 'Better'],
  ['same', 'Same'],
  ['worse', 'Worse'],
] as const;

/** For the overview. An extra there: the rest of the screen already explains a failed read, so this says nothing. */
export function TrendSummary() {
  const { data } = useTrends();
  if (!data) return null;
  const { lifts, mood, period } = data;
  return (
    <>
      {lifts.length > 0 && (
        <Card title="Strength trends">
          <p className="muted">
            Estimated maxes, {shortDay(period.from)} to {shortDay(period.to)}
          </p>
          <ul className="lifts">
            {lifts.map(({ exercise, trend }) => (
              <li key={exercise.id}>
                <Link className="lift" to={`/progress?${new URLSearchParams({ lift: exercise.id, view: 'trends' }).toString()}`}>
                  <span className="lift__text">
                    <span className="entry__name">{exercise.name}</span>
                    <span>{trend.display?.text ?? 'Too little to call a trend'}</span>
                  </span>
                  <span className="lift__chevron" aria-hidden="true">
                    ›
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="How training felt">
        {mood.status === 'available' ? (
          <>
            <dl className="counts">
              {MOODS.map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{mood.value.counts[key]}</dd>
                </div>
              ))}
            </dl>
            <p>
              {mood.value.answered} of {mood.value.sessions} sessions have an answer.
            </p>
            <p className="muted">What you reported, not proof of what caused it. Private, and never part of a score.</p>
          </>
        ) : (
          <>
            <p>{mood.missing.message}</p>
            <p className="muted">The question at the end of a workout is optional and private.</p>
          </>
        )}
        <CalculationDetail metric={mood} title="How is this counted?" counted="Answers" />
      </Card>
    </>
  );
}
