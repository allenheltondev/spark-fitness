import { describe, expect, it } from 'vitest';
import { BENCH, DB_BENCH, PULL_UP, input, lb, session } from './fixtures/build';
import { activeElapsedMs, densityPerMinute, formatLead, ghostLead, ghostLeadSeconds, sessionDensity } from './index';

const at = (minute: number) => new Date(Date.parse('2026-03-02T17:00:00.000Z') + minute * 60_000).toISOString();
const MINUTE = 60_000;

describe('active time', () => {
  it('keeps rest and removes overlapping, late and open pauses once', () => {
    const elapsed = (pauses: { startedAt: string; endedAt?: string }[]) =>
      activeElapsedMs({ startedAt: at(0), until: at(20), pauses }) / MINUTE;
    expect(elapsed([])).toBe(20);
    expect(elapsed([{ startedAt: at(6), endedAt: at(9) }, { startedAt: at(5), endedAt: at(8) }])).toBe(16);
    expect(elapsed([{ startedAt: at(5), endedAt: at(10) }, { startedAt: at(6), endedAt: at(7) }])).toBe(15);
    expect(elapsed([{ startedAt: at(18) }])).toBe(18);
    expect(elapsed([{ startedAt: at(25), endedAt: at(26) }])).toBe(20);
  });
});

describe('density', () => {
  it('divides load times reps by active minutes', () => {
    expect(densityPerMinute([{ totalLoad: 100, reps: 5 }, { totalLoad: 110, reps: 5 }], 10 * MINUTE)).toBe(105);
    expect(densityPerMinute([], 0)).toBeNull();
  });

  // Six sets, so the session runs (6 + 1) × 2 = 14 minutes, less a 4-minute pause.
  const record = session(
    's',
    '2026-03-02',
    [
      { load: lb(45), reps: 10, role: 'warmup' },
      { load: lb(100), reps: 5 },
      { load: lb(100), reps: 5 },
      { load: lb(100), reps: 5, flags: ['assisted'] },
      { exercise: DB_BENCH, load: lb(50, 'per-hand'), reps: 10 },
      { exercise: PULL_UP, reps: 8 },
    ],
    { pauses: [{ startedAt: at(3), endedAt: at(7) }] },
  );

  it('covers one movement, with units and exclusions', () => {
    const bench = sessionDensity(input([record]), { sessionId: 's', exercise: BENCH });
    expect(bench).toMatchObject({ value: 100, unit: 'lb·reps/min', display: { text: '100 lb·reps/min' }, sampleSize: 2 });
    expect(bench.exclusions.map((e) => e.reason)).toEqual(['warmup', 'assisted']);
    // 50 lb × 2 dumbbells × 10 reps over 10 minutes.
    expect(sessionDensity(input([record]), { sessionId: 's', exercise: DB_BENCH }).value).toBe(100);
  });

  it('needs a body weight for bodyweight work', () => {
    const query = { sessionId: 's', exercise: PULL_UP };
    expect(sessionDensity(input([record]), query)).toMatchObject({ value: null, exclusions: [{ reason: 'body_weight_unknown' }] });
    const bodyWeights = [{ weight: { value: 150, unit: 'lb' as const }, measuredAt: '2026-03-01T00:00:00Z' }];
    expect(sessionDensity(input([record], { bodyWeights }), query).value).toBe(120);
    expect(sessionDensity(input([record]), { ...query, sessionId: 'nope' })).toMatchObject({ missing: { code: 'unknown_session' } });
  });

  it('counts to asOf while a session is under way', () => {
    const metric = sessionDensity(input([record], { asOf: at(9) }), { sessionId: 's', exercise: BENCH });
    // Sets ending at minutes 4, 6 and 8; the last is assisted. Active time is 9 - 4 = 5 minutes.
    expect(metric).toMatchObject({ value: 200, sampleSize: 2 });
  });
});

describe('ghost lead', () => {
  const sets = [{ load: lb(100) }, { load: lb(100) }, { load: lb(100) }];
  const previous = session('old', '2026-03-02', sets);
  const paused = session('new', '2026-03-09', sets, {
    pauses: [{ startedAt: '2026-03-09T17:01:00.000Z', endedAt: '2026-03-09T17:01:30.000Z' }],
  });
  const query = { previousSessionId: 'old', currentSessionId: 'new', targetId: 't2' };

  it('is previous minus current at the same checkpoint', () => {
    expect(ghostLeadSeconds(65_000, 60_000)).toBe(5);
    expect([formatLead(65), formatLead(-12.4), formatLead(0.2)]).toEqual(['1:05 ahead', '0:12 behind', 'Even']);
    expect(ghostLead(input([previous, paused]), query)).toMatchObject({
      value: 30,
      unit: 's',
      display: { value: 30, text: '0:30 ahead' },
      sourceIds: [{ ref: 'old/t2@1' }, { ref: 'new/t2@1' }],
    });
  });

  it('gives no lead for different, skipped or unfinished work', () => {
    const lead = (current: typeof sets | object[], targetId = 't2') =>
      ghostLead(input([previous, session('new', '2026-03-09', current)]), { ...query, targetId });
    expect(lead([{ load: lb(100), reps: 3 }, ...sets])).toMatchObject({ missing: { code: 'checkpoint_mismatch' } });
    expect(lead([{ log: 'skipped' }, ...sets])).toMatchObject({ missing: { code: 'checkpoint_not_reached' } });
    expect(lead([{ load: lb(100) }, { log: 'unlogged' }])).toMatchObject({ missing: { code: 'checkpoint_not_reached' } });
    expect(lead(sets, 'nope')).toMatchObject({ missing: { code: 'checkpoint_mismatch' } });
    expect(ghostLead(input([previous]), query)).toMatchObject({ missing: { code: 'unknown_session' } });
  });
});
