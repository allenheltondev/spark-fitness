import { addDays, SessionRecordSchema } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { BENCH, benchBlock, input, lb, session } from './fixtures/build';
import {
  bestSinglesSeries,
  estimatedStrengthSeries,
  exerciseHistory,
  listRecords,
  pinnedRepsSeries,
  targetCandidate,
  trendReport,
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
  it('trends', () => {
    // Twelve weeks of uneven gains, condensed like the records below.
    const loads = [100, 105, 102.5, 110, 115, 112.5, 120, 125, 122.5, 130, 135, 140];
    const sessions = loads.map((load, i) => session(`s${i + 1}`, addDays('2026-01-05', i * 7), [{ load: lb(load), reps: 6, effort: 'hard' }]));
    const { strength } = trendReport(input(sessions, { asOf: '2026-03-23T23:00:00.000Z' }), { exercise: BENCH, mood: false }).exercise!;
    const rows = (['trend', 'backtest', 'forecast'] as const).map((name) => ({ name, m: strength[name] })).map(({ name, m }) => ({ name, method: m.methodVersion, text: m.display?.text, value: m.value, limitations: m.limitations }));
    return golden(rows, 'trends');
  });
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
