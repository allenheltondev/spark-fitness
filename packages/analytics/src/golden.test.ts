import { SessionRecordSchema } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { BENCH, benchBlock, input } from './fixtures/build';
import {
  bestSinglesSeries,
  estimatedStrengthSeries,
  exerciseHistory,
  listRecords,
  pinnedRepsSeries,
  targetCandidate,
} from './index';

const block = input(benchBlock(), { asOf: '2026-03-01T00:00:00.000Z' });

/** Full envelopes. After an intended change run `npx vitest run -u`, then review the diff by hand. */
const golden = (value: unknown, name: string) =>
  expect(`${JSON.stringify(value, null, 2)}\n`).toMatchFileSnapshot(`./fixtures/${name}.json`);

describe('golden bench block', () => {
  it('is valid domain data', () => {
    for (const record of benchBlock()) expect(SessionRecordSchema.safeParse(record).success).toBe(true);
  });
  it('estimates', () => golden(estimatedStrengthSeries(block, { exercise: BENCH }), 'bench-estimates'));
  it('five-rep pin', () => golden(pinnedRepsSeries(block, { exercise: BENCH, reps: 5 }), 'bench-pinned-5'));
  it('singles', () => golden(bestSinglesSeries(block, { exercise: BENCH }), 'bench-singles'));
  it('history page', () => golden(exerciseHistory(block, { exercise: BENCH, limit: 2 }), 'bench-history-page-1'));
  it('target', () =>
    golden(
      targetCandidate(block, { exercise: BENCH, sets: 3, reps: 5, restSeconds: 120, targetRpe: 8 }, {
        equipment: [{ equipment: 'barbell', loading: { type: 'steps', unit: 'lb', min: 45, max: 300, step: 5 } }, { equipment: 'bench' }, { equipment: 'rack' }],
      }),
      'bench-target',
    ));
  it('records', () => {
    // Condensed: the metric envelope is already pinned by the files above.
    const rows = listRecords(block).items.map((r) => ({
      id: r.id,
      kind: r.kind,
      text: r.metric.display.text,
      method: r.metric.methodVersion,
      set: r.metric.sourceIds[0]?.ref,
      performance: r.performance.display,
      beat: r.previous && `${r.previous.source.ref} ${r.previous.performance.display}`,
    }));
    return golden(rows, 'records');
  });
});
