import type { StrengthScore } from '@spark/analytics';
import { formatWeight } from '@spark/domain';
import { buttonClassName, Card, Tag } from '@spark/ui';
import { Link } from 'react-router-dom';
import { CalculationDetail } from './CalculationDetail';
import { shortDay } from './format';

/** Strength relative to body weight. Gone for good once the athlete prefers not to say which formula to use. */
export function ScoreCard({ strength: { score, inputs } }: { strength: StrengthScore }) {
  const missing = score.status === 'insufficient' ? score.missing : null;
  if (missing?.code === 'sex_undisclosed' || missing?.code === 'private') return null;
  const settings = missing && missing.code !== 'incomplete_total';
  return (
    <Card title="Strength score">
      <p className="total__head">
        <Tag>Estimated</Tag>
        {score.status === 'available' ? (
          <strong className="total__value">{score.display.text}</strong>
        ) : (
          <strong>Not available yet</strong>
        )}
      </p>
      {inputs && (
        <p>
          From an estimated {formatWeight({ value: inputs.total, unit: inputs.unit })} total at{' '}
          {formatWeight({ value: inputs.bodyWeight, unit: inputs.unit })} body weight, {shortDay(inputs.weighedOn)}.
        </p>
      )}
      {missing && <p>{missing.message}</p>}
      {settings && (
        <Link className={buttonClassName({ variant: 'secondary', block: true })} to={missing.code === 'sex_not_given' ? '/settings/about' : '/settings/measurements'}>
          Open Settings
        </Link>
      )}
      {missing?.code === 'sex_not_given' && (
        <p className="muted">Choose “Prefer not to say” there to hide this card.</p>
      )}
      <p className="muted">Your squat, bench and deadlift relative to body weight, known as DOTS.</p>
      <CalculationDetail metric={score} title="How the strength score works" />
    </Card>
  );
}
