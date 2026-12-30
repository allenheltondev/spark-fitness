import type { AthleteRecord } from '@spark/analytics';
import { createCelebrationLog, Spark } from '@spark/animations';
import { daysBetween } from '@spark/domain';
import { useEffect, useState } from 'react';
import { useAuth } from '../auth';

/** Older records are history, not news. */
const NEWS_DAYS = 14;

/** Spark celebrates a new record once per athlete, sharing the memory with the training screen. */
export function RecordSpark({ records, asOf }: { records: readonly AthleteRecord[]; asOf: string }) {
  const { subject } = useAuth();
  const [log] = useState(() => createCelebrationLog(subject ?? '', window.localStorage));
  const [celebrating, setCelebrating] = useState<string>();
  useEffect(() => {
    const fresh = records.filter(({ previous, localDate, id, metric }) => {
      const source = metric.sourceIds[0];
      if (!source || !previous || daysBetween(localDate, asOf.slice(0, 10)) > NEWS_DAYS) return false;
      return log.claim(`${id}@${source.sessionId}/${source.targetId}`);
    });
    if (fresh.length > 0) queueMicrotask(() => setCelebrating(fresh[0]!.id));
  }, [records, asOf, log]);
  if (!celebrating) return null;
  return (
    <div className="hero" data-testid="record-celebration">
      <Spark energy="excited" emotion="proud" clipId="record-sneeze" playKey={celebrating} size="5.5rem" cue="hidden" />
    </div>
  );
}
