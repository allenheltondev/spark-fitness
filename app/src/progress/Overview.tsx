import type { Id } from '@spark/domain';
import { Card, Screen } from '@spark/ui';
import { Link } from 'react-router-dom';
import { ApiError } from '../api';
import { useProgressOverview } from '../data/progress';
import { EmptyState } from '../screens/EmptyState';
import { ErrorCard, Loading, StaleNotice } from '../screens/parts';
import { shortDay } from './format';
import { ScoreCard } from './ScoreCard';
import { PhaseSelect } from './PhaseSelect';
import { liftPath, Stats } from './RestDayStats';
import { TrendSummary } from './Trends';

export const NoHistory = () => (
  <EmptyState
    spark={{ energy: 'excited', emotion: 'happy' }}
    title="No logged sets yet"
    message="Log a workout and your lifts show up here. Records and trends come from what you actually lift."
  />
);

export function Overview({ phaseId, onPhase }: { phaseId: Id | undefined; onPhase: (phaseId: Id | undefined) => void }) {
  const { data, error, refetch } = useProgressOverview(phaseId);
  const phase = data?.phase;
  const others = data?.exercises.filter(({ exercise }) => !exercise.supportsEstimate) ?? [];
  return (
    <Screen
      title="Progress"
      eyebrow={phase && `${phase.name}${phase.week ? ` · Week ${phase.week} of ${phase.durationWeeks}` : ''}`}
    >
      {!data ? (
        error === undefined ? (
          <Loading label="Loading progress…" />
        ) : // Without a profile there is no history to read.
        error instanceof ApiError && error.failure.kind === 'not-found' && !phaseId ? (
          <NoHistory />
        ) : (
          <ErrorCard title="Progress did not load" error={error} onRetry={refetch} />
        )
      ) : (
        <>
          <StaleNotice error={error} onRetry={refetch} />
          {data.phases.length > 1 && (
            <PhaseSelect label="Totals and adherence for" phases={data.phases} value={phase?.id} onChange={onPhase} />
          )}
          {data.exercises.length === 0 ? (
            <NoHistory />
          ) : (
            <>
              <Stats data={data} celebrate />
              <ScoreCard strength={data.strengthScore} />
              <TrendSummary />
              {others.length > 0 && (
                <Card title="All other exercises">
                  <ul className="records">
                    {others.map(({ exercise, latest, lastPerformed }) => (
                      <li key={exercise.id}>
                        <Link className="best" to={liftPath(exercise.id)}>
                          <span>
                            <strong>{exercise.name}</strong>
                            <span className="muted">Last on {shortDay(lastPerformed)}</span>
                          </span>
                          <strong className="measured">{latest.display?.text ?? 'No working set'}</strong>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </>
          )}
        </>
      )}
    </Screen>
  );
}
