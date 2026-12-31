import type { Metric } from '@spark/analytics';
import { Disclosure } from '@spark/ui';
import { useState } from 'react';
import { day, FORMULAS, instant } from './format';

/** How one figure was worked out: method, inputs, what was left out and why. */
export function CalculationDetail({
  metric,
  title = 'How is this calculated?',
  counted = 'Qualifying sets',
}: {
  metric: Metric<unknown>;
  title?: string;
  /** What the sample size counts. */
  counted?: string;
}) {
  const [open, setOpen] = useState(false);
  const omitted = (metric as { exclusionsOmitted?: number }).exclusionsOmitted ?? 0;
  const reasons = new Map<string, { dates: string[]; noun: string }>();
  for (const { detail, source } of metric.exclusions) {
    const dates = [...(reasons.get(detail)?.dates ?? []), source.localDate];
    reasons.set(detail, { dates, noun: source.targetId === null ? 'session' : 'set' });
  }
  return (
    <Disclosure title={title} open={open} onToggle={() => setOpen(!open)}>
      <div className="calc">
        <p>{FORMULAS[metric.methodVersion] ?? 'See the method name below.'}</p>
        {metric.status === 'insufficient' && <p>{metric.missing.message}</p>}
        <dl>
          <div>
            <dt>Method</dt>
            <dd>{metric.methodVersion}</dd>
          </div>
          <div>
            <dt>Unit</dt>
            <dd>
              {metric.unit ?? 'none'}
              {metric.basis && ` (${metric.basis})`}
            </dd>
          </div>
          <div>
            <dt>{counted}</dt>
            <dd>{metric.sampleSize}</dd>
          </div>
          <div>
            <dt>As of</dt>
            <dd>{instant(metric.asOf)}</dd>
          </div>
        </dl>
        <h3>Left out</h3>
        {reasons.size === 0 ? (
          <p className="muted">Nothing was left out.</p>
        ) : (
          <ul>
            {[...reasons].map(([reason, { dates, noun }]) => (
              <li key={reason}>
                {reason}: {dates.length} {dates.length === 1 ? noun : `${noun}s`}, latest {day(dates.sort().at(-1)!)}
              </li>
            ))}
          </ul>
        )}
        {omitted > 0 && <p className="muted">{omitted} earlier exclusions are not listed.</p>}
        {metric.limitations.length > 0 && (
          <>
            <h3>Limitations</h3>
            <ul>
              {metric.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Disclosure>
  );
}
