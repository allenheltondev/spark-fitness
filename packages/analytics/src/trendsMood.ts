import type { Mood } from '@spark/domain';
import type { Dataset } from './dataset';
import { available, EXCLUSION_DETAILS, insufficient } from './envelope';
import type { Exclusion, Metric, SourceRef } from './envelope';
import { sessionRef } from './summary';
import { TREND_RULES } from './trendsStats';

type Change = NonNullable<Mood['change']>;

export interface MoodSummary {
  /** Sessions by how the athlete felt afterwards compared with before. They add up to `answered`. */
  counts: Record<Change, number>;
  /** Sessions with a change, or with both ratings. The denominator of `counts`. */
  answered: number;
  /** All finished or left sessions in the period. */
  sessions: number;
}

/** What the athlete said outright wins over the difference between two ratings. */
export function moodChange({ before, after, change }: Mood): Change | null {
  if (change) return change;
  if (before === undefined || after === undefined) return null;
  return after > before ? 'better' : after < before ? 'worse' : 'same';
}

const LIMITATIONS = [
  'Counts what was reported, and does not show that training caused it.',
  'Not a score, and never compared with anyone or used in one.',
  'Not a sign of any health condition.',
];

/** Before and after within the same session, with denominators. Pass `shared: false` for a caller who may not see mood. */
export function moodSummary(dataset: Dataset, { shared }: { shared: boolean }): Metric<MoodSummary> {
  const base = { method: 'mood-pairs' as const, unit: 'sessions', asOf: dataset.asOf, limitations: LIMITATIONS };
  // Says the same whether or not any mood exists.
  if (!shared) return insufficient(base, 'private', 'Mood is private to the athlete and not shared with this caller.');

  const ended = dataset.sessions.filter(({ status }) => status !== 'active').map(({ session }) => session);
  const counts = { better: 0, same: 0, worse: 0 };
  const sourceIds: SourceRef[] = [];
  const exclusions: Exclusion[] = [];
  for (const session of ended) {
    const change = session.mood && moodChange(session.mood);
    if (change) {
      counts[change] += 1;
      sourceIds.push(sessionRef(session));
    } else if (session.mood?.before !== undefined || session.mood?.after !== undefined) {
      exclusions.push({ reason: 'mood_one_sided', detail: EXCLUSION_DETAILS.mood_one_sided, source: sessionRef(session) });
    }
  }
  const answered = sourceIds.length;
  const input = {
    ...base,
    sampleSize: answered,
    sourceIds,
    exclusions,
    limitations: [
      ...LIMITATIONS,
      ...(answered * 2 < ended.length ? ['Fewer than half of the sessions have an answer, so the rest may have felt different.'] : []),
    ],
  };
  if (answered < TREND_RULES.minMoodAnswers) {
    return insufficient(
      input,
      'too_few_answers',
      `${answered} of ${ended.length} sessions have an answer. A summary needs ${TREND_RULES.minMoodAnswers}.`,
    );
  }
  return available(input, { counts, answered, sessions: ended.length }, {
    value: null,
    text: `Better after ${counts.better}, the same after ${counts.same} and worse after ${counts.worse} of ${answered} answered sessions, out of ${ended.length} trained`,
  });
}
