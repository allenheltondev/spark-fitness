import { EXERCISES_BY_ID, fixtures, flattenWorkout } from '@spark/domain';
import type { Exercise, SessionRecord } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { BENCH, DB_BENCH, DEADLIFT, PAUSED, PULL_UP, SQUAT, benchBlock, corrected, input, kg, lb, session } from './fixtures/build';
import {
  achievedTotal,
  bestEstimatedStrength,
  bestSinglesSeries,
  comparableQuery,
  computeRecords,
  epleyEstimate,
  epleyFactor,
  estimatedStrengthSeries,
  exerciseAnalytics,
  exerciseHistory,
  findComparable,
  latestEstimatedStrength,
  listRecords,
  pinOptions,
  pinnedLoadSeries,
  pinnedRepsSeries,
  prepare,
  progressSummary,
  projectedTotal,
  recordsSetInSession,
} from './index';
import type { ComparableQuery, Metric, Series } from './index';

const values = (metric: Metric<Series>) => metric.value?.points.map((p) => p.value);
const reasons = (metric: { exclusions: { reason: string; source: { ref: string } }[] }) =>
  metric.exclusions.map((e) => `${e.source.ref} ${e.reason}`);

const six = session('s1', '2026-03-02', [{ load: lb(150), reps: 6, effort: 'hard' }]);
const four = corrected(six, 't1', { reps: 4 }, '2026-03-03T08:00:00.000Z');

describe('Epley v1', () => {
  it('matches the documented example exactly and inverts', () => {
    expect(epleyEstimate(150, 6)).toBe(180);
    expect(epleyEstimate(150, 4)).toBe(170);
    expect(180 / epleyFactor(6)).toBeCloseTo(150, 9);
  });

  it('has complete provenance', () => {
    expect(latestEstimatedStrength(input([six]), { exercise: BENCH })).toMatchObject({
      status: 'available',
      value: 180,
      display: { value: 180, text: '180 lb' },
      unit: 'lb',
      basis: 'total',
      method: 'epley',
      methodVersion: 'epley-v1',
      asOf: '2026-12-31T00:00:00.000Z',
      sampleSize: 1,
      sourceIds: [{ ref: 's1/t1@1', sessionId: 's1', targetId: 't1', revision: 1, localDate: '2026-03-02' }],
      exclusions: [],
    });
  });
});

describe('corrections', () => {
  it('changes the estimate, and an earlier asOf still sees the original', () => {
    expect(latestEstimatedStrength(input([four]), { exercise: BENCH })).toMatchObject({
      value: 170,
      sourceIds: [{ ref: 's1/t1@2' }],
    });
    const before = input([four], { asOf: '2026-03-03T07:59:59.999Z' });
    expect(latestEstimatedStrength(before, { exercise: BENCH }).value).toBe(180);
    expect(latestEstimatedStrength(input([four], { asOf: '2026-03-02T17:01:00Z' }), { exercise: BENCH }).status).toBe('insufficient');
    expect(latestEstimatedStrength(input([four], { asOf: '2026-03-01T00:00:00Z' }), { exercise: BENCH }).status).toBe('insufficient');
  });

  it('revokes a record and restores the earlier holder', () => {
    const earlier = session('s0', '2026-02-23', [{ load: lb(140), reps: 6, effort: 'hard' }]);
    const at6 = (sessions: SessionRecord[]) => computeRecords(input(sessions)).find((r) => r.id.endsWith('0006'));
    expect(at6([earlier, six])).toMatchObject({ metric: { value: 150 }, previous: { source: { ref: 's0/t1@1' } } });
    expect(at6([earlier, four])).toMatchObject({ metric: { value: 140 }, previous: null });
    expect(recordsSetInSession(input([earlier, six]), { sessionId: 's1' }).map((r) => r.category)).toEqual([
      'heaviest-load',
      'load-at-reps',
      'estimated-max',
    ]);
  });

  it('treats a voided set as unlogged', () => {
    const voided = corrected(six, 't1', { status: 'voided' }, '2026-03-02T18:00:00.000Z');
    const series = pinnedRepsSeries(input([voided]), { exercise: BENCH, reps: 6 });
    expect(series).toMatchObject({ status: 'insufficient', exclusions: [], sampleSize: 0 });
    expect(listRecords(input([voided])).items).toEqual([]);
    expect(exerciseHistory(input([voided]), { exercise: BENCH }).history.value).toMatchObject([{ sets: [], unloggedTargetIds: ['t1'] }]);
  });

  it('does not let a late correction without completedAt look like a newer set', () => {
    const undated = structuredClone(four);
    for (const result of undated.results) delete result.completedAt;
    const metric = latestEstimatedStrength(input([undated]), { exercise: BENCH });
    expect(metric.sourceIds[0]?.performedAt).toBe('2026-03-02T17:02:00.000Z');
  });
});

describe('ties', () => {
  it('keeps the earliest achievement within and between sessions, across units', () => {
    const history = input([
      session('b', '2026-03-09', [{ load: kg(45.359237), reps: 5, effort: 'hard' }]),
      session('a', '2026-03-02', [
        { load: lb(100), reps: 5, effort: 'hard' },
        { load: lb(100), reps: 5, effort: 'maxed' },
      ]),
    ]);
    const records = computeRecords(history);
    expect(records.map((r) => r.metric.sourceIds[0]?.ref)).toEqual(['a/t1@1', 'a/t1@1', 'a/t1@1']);
    expect(records.every((r) => r.previous === null)).toBe(true);
    expect(pinnedRepsSeries(history, { exercise: BENCH, reps: 5 }).sourceIds.map((s) => s.ref)).toEqual(['a/t1@1', 'b/t1@1']);
    expect(bestEstimatedStrength(history, { exercise: BENCH }).sourceIds[0]?.ref).toBe('a/t1@1');
  });
});

describe('incomparable variants', () => {
  const mixed = input([
    session('s1', '2026-03-02', [
      { load: lb(135), reps: 5, effort: 'hard' },
      { exercise: PAUSED, load: lb(200), reps: 5, effort: 'hard' },
      { exercise: DB_BENCH, load: lb(70, 'per-hand'), reps: 5, effort: 'hard' },
    ]),
  ]);

  it('never mixes paused, standard and per-hand work', () => {
    expect(values(pinnedRepsSeries(mixed, { exercise: BENCH, reps: 5 }))).toEqual([135]);
    expect(values(pinnedRepsSeries(mixed, { exercise: PAUSED, reps: 5 }))).toEqual([200]);
    const perHand = pinnedRepsSeries(mixed, { exercise: DB_BENCH, reps: 5 });
    expect(perHand).toMatchObject({ basis: 'per-hand', value: { points: [{ value: 70, display: { text: '70 lb per hand' } }] } });
    expect(pinnedRepsSeries(mixed, { exercise: BENCH, reps: 5 }).limitations).toContain(
      'Not compared with other variants: Dumbbell bench press, Paused bench press.',
    );
    expect(pinnedLoadSeries(mixed, { exercise: BENCH, load: lb(70, 'per-hand') })).toMatchObject({
      missing: { code: 'basis_mismatch' },
    });
  });

  it('estimates supported barbell lifts only', () => {
    for (const exercise of [PAUSED, DB_BENCH]) {
      expect(latestEstimatedStrength(mixed, { exercise })).toMatchObject({ missing: { code: 'unsupported_exercise' } });
    }
    expect(latestEstimatedStrength(mixed, { exercise: 'made.up' })).toMatchObject({ missing: { code: 'unknown_exercise' } });
  });

  it('separates movements that differ only by equipment', () => {
    const base = EXERCISES_BY_ID.get(BENCH) as Exercise;
    const smith: Exercise = { ...base, id: 'bench.flat.smith', name: 'Smith bench', equipment: ['cable-machine', 'bench'] };
    const exercises = new Map([...EXERCISES_BY_ID, [smith.id, smith]]);
    const history = input(
      [session('s1', '2026-03-02', [{ load: lb(135) }, { exercise: smith.id, load: lb(225) }])],
      { exercises },
    );
    expect(values(pinnedRepsSeries(history, { exercise: BENCH, reps: 5 }))).toEqual([135]);
  });

  it('credits a substitution to the movement performed and leaves the planned one out', () => {
    const swapped = session('s1', '2026-03-02', [{ exercise: BENCH, load: lb(155), did: PAUSED, effort: 'hard' }]);
    const planned = estimatedStrengthSeries(input([swapped]), { exercise: BENCH });
    expect(reasons(planned)).toEqual(['s1/t1@1 substituted']);
    expect(planned.status).toBe('insufficient');
    expect(values(pinnedRepsSeries(input([swapped]), { exercise: PAUSED, reps: 5 }))).toEqual([155]);
    expect(exerciseHistory(input([swapped]), { exercise: BENCH }).history).toMatchObject({
      sampleSize: 0,
      value: [{ sets: [{ substitutedWith: PAUSED, target: { exercise: BENCH } }] }],
    });
  });

  it('rejects a load logged on the wrong basis', () => {
    const wrong = session('s1', '2026-03-02', [{ exercise: DB_BENCH, load: lb(140, 'total') }]);
    expect(reasons(pinnedRepsSeries(input([wrong]), { exercise: DB_BENCH, reps: 5 }))).toEqual(['s1/t1@1 basis_mismatch']);
  });
});

describe('estimate eligibility', () => {
  it('records every reason a set was left out', () => {
    const history = input([
      session('s', '2026-03-02', [
        { load: lb(100), reps: 5, role: 'warmup', effort: 'hard' },
        { load: lb(200), reps: 5 },
        { load: lb(200), reps: 5, effort: 'solid' },
        { load: lb(200), reps: 1, effort: 'maxed' },
        { load: lb(200), reps: 9, effort: 'hard' },
        { load: lb(200), reps: 5, effort: 'hard', flags: ['discomfort', 'assisted'] },
        { load: lb(200), reps: 5, effort: 'hard', flags: ['form-breakdown'] },
        { reps: 5, effort: 'hard' },
        { load: lb(200), reps: 0, target: 3, effort: 'maxed' },
        { load: lb(200), log: 'skipped' },
        { load: lb(150), reps: 8, effort: 'maxed' },
        { load: lb(170), reps: 2, effort: 'hard' },
      ]),
    ]);
    const metric = bestEstimatedStrength(history, { exercise: BENCH });
    expect(metric).toMatchObject({ value: 190, sampleSize: 2, sourceIds: [{ ref: 's/t11@1' }] });
    expect(reasons(metric)).toEqual([
      's/t1@1 warmup',
      's/t2@1 effort_unknown',
      's/t3@1 effort_below_hard',
      's/t4@1 single',
      's/t5@1 reps_out_of_range',
      's/t6@1 assisted',
      's/t6@1 discomfort',
      's/t7@1 form_breakdown',
      's/t8@1 load_unknown',
      's/t9@1 reps_out_of_range',
      's/t10@1 skipped',
    ]);
  });

  it('still counts unrated sets as actual performances', () => {
    const history = input([session('s', '2026-03-02', [{ load: lb(200), reps: 5 }])]);
    expect(values(pinnedRepsSeries(history, { exercise: BENCH, reps: 5 }))).toEqual([200]);
    expect(latestEstimatedStrength(history, { exercise: BENCH })).toMatchObject({
      value: null,
      missing: {
        code: 'no_qualifying_sets',
        message: 'No set of 2 to 8 reps rated Hard or Maxed of Bench press qualifies. Left out: Effort was not rated (1).',
      },
    });
  });

  it('uses the latest session, not the highest, for the latest estimate', () => {
    const history = input([
      session('a', '2026-03-02', [{ load: lb(180), reps: 5, effort: 'hard' }]),
      session('b', '2026-03-09', [
        { load: lb(150), reps: 6, effort: 'hard' },
        { load: lb(150), reps: 4, effort: 'hard' },
      ]),
    ]);
    expect(latestEstimatedStrength(history, { exercise: BENCH }).value).toBe(180);
    expect(latestEstimatedStrength(history, { exercise: BENCH }).sourceIds[0]?.ref).toBe('b/t1@1');
    expect(bestEstimatedStrength(history, { exercise: BENCH }).value).toBe(210);
  });
});

describe('singles', () => {
  it('are measured and separate from estimates', () => {
    const history = input([
      session('s', '2026-03-02', [
        { load: lb(205), reps: 1, effort: 'maxed' },
        { load: lb(150), reps: 6, effort: 'hard' },
      ]),
    ]);
    expect(bestSinglesSeries(history, { exercise: BENCH })).toMatchObject({ method: 'best-single', value: { points: [{ value: 205 }] } });
    expect(values(estimatedStrengthSeries(history, { exercise: BENCH }))).toEqual([180]);
    expect(computeRecords(history).map((r) => [r.kind, r.category, r.metric.value])).toEqual([
      ['lifted', 'heaviest-load', 205],
      ['lifted', 'load-at-reps', 205],
      ['lifted', 'load-at-reps', 150],
      ['estimated', 'estimated-max', 180],
    ]);
  });
});

describe('records', () => {
  it('do not reward assisted, painful, broken-down or failed reps, though pins show them', () => {
    const history = input([
      session('s', '2026-03-02', [
        { load: lb(100), reps: 5 },
        { load: lb(110), reps: 5, flags: ['form-breakdown'] },
        { load: lb(120), reps: 5, flags: ['assisted'] },
        { load: lb(130), reps: 0, target: 1 },
      ]),
    ]);
    expect(computeRecords(history).map((r) => r.metric.value)).toEqual([100, 100]);
    const pinned = pinnedRepsSeries(history, { exercise: BENCH, reps: 5 });
    expect(pinned).toMatchObject({ value: { points: [{ value: 110, performance: { flags: ['form-breakdown'] } }] } });
    expect(pinned.limitations).toContain('Includes 1 set with discomfort or form breakdown.');
  });

  it('page with a stable cursor', () => {
    const history = input(benchBlock());
    const all = listRecords(history).items.map((r) => r.id);
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = listRecords(history, { limit: 2, cursor });
      ids.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ids).toEqual(all);
    expect(() => listRecords(history, { limit: 0 })).toThrow('limit must be');
  });
});

describe('units', () => {
  const history = [
    session('a', '2026-03-02', [{ load: kg(100), reps: 5, effort: 'hard' }]),
    session('b', '2026-03-09', [{ load: lb(220), reps: 5, effort: 'hard' }]),
  ];

  it('compares kilograms with pounds correctly and displays the athlete unit', () => {
    const inLb = computeRecords(input(history));
    expect(inLb[0]).toMatchObject({ metric: { display: { value: 220.5, text: '220.5 lb' }, sourceIds: [{ ref: 'a/t1@1' }] } });
    expect(inLb[0]?.metric.value).toBeCloseTo(220.462262, 6);
    const inKg = computeRecords(input(history, { unit: 'kg' }));
    expect(inKg.map((r) => r.id)).toEqual(inLb.map((r) => r.id));
    expect(inKg.at(-1)?.metric.display.text).toBe('116.7 kg');
    expect(inKg[0]?.performance.recordedLoad).toEqual(kg(100));
  });

  it('matches a pinned load across units and keeps the raw load', () => {
    const sessions = [
      session('a', '2026-03-02', [{ load: lb(100), reps: 5 }]),
      session('b', '2026-03-09', [{ load: kg(45.359237), reps: 7 }, { load: kg(45.4), reps: 12 }]),
    ];
    const metric = pinnedLoadSeries(input(sessions), { exercise: BENCH, load: lb(100) });
    expect(metric).toMatchObject({ unit: 'reps', display: { text: 'Latest 7 reps on 2026-03-09, 2 sessions' } });
    expect(values(metric)).toEqual([5, 7]);
    expect(pinOptions(input(sessions), { exercise: BENCH })).toMatchObject({
      reps: [5, 7, 12],
      loads: [{ display: '100 lb' }, { display: '100.1 lb' }],
    });
  });
});

describe('sparse data', () => {
  it('explains an empty history', () => {
    const empty = input([]);
    const metric = estimatedStrengthSeries(empty, { exercise: BENCH });
    expect(metric).toMatchObject({ status: 'insufficient', value: null, display: null, sampleSize: 0 });
    expect(listRecords(empty)).toEqual({ asOf: empty.asOf, items: [], nextCursor: null });
    expect(progressSummary(empty, { timeZone: 'America/Chicago' })).toMatchObject({
      exercises: [],
      exceptions: { missing: { code: 'no_observations' } },
      adherence: { missing: { code: 'no_schedule' } },
    });
  });

  it('flags a single point and reports gaps instead of zeros', () => {
    const history = input([
      session('a', '2026-03-02', [{ load: lb(100), effort: 'hard' }]),
      session('b', '2026-03-09', [{ load: lb(100), log: 'skipped' }]),
      session('c', '2026-03-16', [{ load: lb(100), log: 'unlogged' }]),
      session('d', '2026-03-23', [{ load: lb(100), reps: 3 }]),
      session('e', '2026-03-30', [{ exercise: SQUAT, load: lb(100) }]),
    ]);
    const metric = pinnedRepsSeries(history, { exercise: BENCH, reps: 5 });
    expect(values(metric)).toEqual([100]);
    expect(metric.value?.gaps.map((g) => [g.sessionId, g.reason])).toEqual([
      ['b', 'skipped'],
      ['c', 'unlogged'],
      ['d', 'no_qualifying_set'],
    ]);
    expect(metric.limitations).toContain('Only one session has data, so there is no trend.');
  });

  it('keeps a logged zero at a pinned load, since a miss is not a gap', () => {
    const history = input([session('a', '2026-03-02', [{ load: lb(100), reps: 0, target: 1 }])]);
    expect(values(pinnedLoadSeries(history, { exercise: BENCH, load: lb(100) }))).toEqual([0]);
  });
});

describe('bodyweight', () => {
  const pullUps = [
    session('a', '2026-03-02', [
      { exercise: PULL_UP, reps: 8 },
      { exercise: PULL_UP, load: lb(-20, 'bodyweight'), reps: 8 },
      { exercise: PULL_UP, load: lb(10, 'bodyweight'), reps: 5 },
    ]),
    session('b', '2026-03-09', [{ exercise: PULL_UP, reps: 10 }]),
  ];

  it('compares added load and tracks reps at each load', () => {
    expect(computeRecords(input(pullUps)).map((r) => [r.category, r.qualifier, r.metric.display.text])).toEqual([
      ['heaviest-load', null, 'Bodyweight + 10 lb'],
      ['load-at-reps', '5 reps', 'Bodyweight + 10 lb'],
      ['load-at-reps', '8 reps', 'Bodyweight'],
      ['load-at-reps', '10 reps', 'Bodyweight'],
      ['reps-at-load', 'Bodyweight − 20 lb', '8 reps'],
      ['reps-at-load', 'Bodyweight', '10 reps'],
      ['reps-at-load', 'Bodyweight + 10 lb', '5 reps'],
    ]);
  });

  it('resolves totals only from a body weight known at the time', () => {
    const totals = (bodyWeights?: { weight: { value: number; unit: 'lb' }; measuredAt: string }[]) =>
      exerciseHistory(input(pullUps, { bodyWeights }), { exercise: PULL_UP }).history.value?.map(
        (entry) => entry.sets[0]?.performance.totalLoad?.value ?? null,
      );
    expect(totals()).toEqual([null, null]);
    expect(totals([{ weight: { value: 160, unit: 'lb' }, measuredAt: '2026-03-05T12:00:00Z' }])).toEqual([null, 160]);
  });

  it('does not assume plain bodyweight when added load was prescribed', () => {
    const record = session('a', '2026-03-02', [{ exercise: PULL_UP, load: lb(25, 'bodyweight') }]);
    delete record.results[0]?.load;
    expect(reasons(pinnedRepsSeries(input([record]), { exercise: PULL_UP, reps: 5 }))).toEqual(['a/t1@1 load_unknown']);
  });
});

describe('last comparable performance', () => {
  const query: ComparableQuery = { exercise: BENCH, target: { kind: 'reps', reps: 5 }, role: 'work', blockType: 'solo' };

  it('skips alternating weeks and other rep targets, roles and variants, and shows the date', () => {
    const history = input([
      session('strength-1', '2026-03-02', [
        { load: lb(150), reps: 4, target: 5, effort: 'hard' },
        { load: lb(145), reps: 5 },
      ]),
      session('athletic', '2026-03-09', [
        { load: lb(95), reps: 5, role: 'warmup' },
        { load: lb(120), reps: 10 },
        { exercise: PAUSED, load: lb(130), reps: 5 },
      ]),
      session('today', '2026-03-16', [{ load: lb(155), reps: 5 }]),
    ]);
    const metric = findComparable(history, { ...query, excludeSessionId: 'today' });
    expect(metric).toMatchObject({
      display: { text: '150 lb × 4 on 2026-03-02' },
      sampleSize: 2,
      value: { sessionId: 'strength-1', planned: { reps: 5 }, performance: { reps: 4 }, sets: [{ round: 1 }, { round: 2 }] },
    });
    expect(findComparable(history, { ...query, round: 2, before: '2026-03-16T17:00:00Z' }).display?.text).toBe('145 lb × 5 on 2026-03-02');
  });

  it('returns an explicit none and notes skipped equivalents', () => {
    const history = input([session('a', '2026-03-02', [{ load: lb(150), log: 'skipped' }])]);
    const none = findComparable(history, query);
    expect(none).toMatchObject({ status: 'insufficient', value: null, missing: { code: 'no_comparable' } });
    expect(reasons(none)).toEqual(['a/t1@1 skipped']);
    const solo = input([session('a', '2026-03-02', [{ load: lb(150) }])]);
    expect(findComparable(solo, { ...query, blockType: 'superset' }).status).toBe('insufficient');
  });

  it('compares the box actually used, not the one planned', () => {
    const JUMP = 'jump.box.bodyweight';
    const inches = (value: number) => ({ value, unit: 'in' as const });
    /** Planned on `planned`, done on `used`. */
    const jumps = (id: string, date: string, planned: number, used: number | undefined, reps = 3) => {
      const { session: s, results } = session(id, date, [{ exercise: JUMP, reps }]);
      const blocks = s.prescription.blocks.map((b) => ({
        ...b,
        movements: b.movements.map((m) => ({ ...m, sets: m.sets.map((t) => ({ ...t, boxHeight: inches(planned) })) })),
      }));
      return {
        session: { ...s, prescription: { ...s.prescription, blocks } },
        results: results.map((r) => ({ ...r, ...(used !== undefined && { boxHeight: inches(used) }) })),
      };
    };
    const on = (value: number): ComparableQuery => ({ exercise: JUMP, target: { kind: 'reps', reps: 3 }, role: 'work', blockType: 'solo', boxHeight: inches(value) });
    const lower = input([jumps('lower', '2026-03-02', 24, 20)]);
    const none = findComparable(lower, on(24));
    expect(none).toMatchObject({ value: null, missing: { code: 'no_comparable' } });
    expect(reasons(none)).toEqual(['lower/t1@1 different_box']);
    expect(findComparable(lower, on(20))).toMatchObject({ value: { performance: { boxHeight: inches(20) } }, display: { text: 'Bodyweight × 3 on a 20 in box on 2026-03-02' } });
    // An unknown height is never taken for the planned one.
    expect(findComparable(input([jumps('unknown', '2026-03-02', 24, undefined)]), on(24)).status).toBe('insufficient');

    const reps = computeRecords(input([jumps('low', '2026-03-02', 20, 20, 8), jumps('high', '2026-03-04', 24, 24, 4)])).filter(({ category }) => category === 'reps-at-load');
    expect(reps.map(({ qualifier, metric, previous }) => [qualifier, metric.value, previous])).toEqual([['Bodyweight, 20 in box', 8, null], ['Bodyweight, 24 in box', 4, null]]);
  });

  it('keeps one box height per record and per line', () => {
    const STEP_UP = 'step-up.box.dumbbell';
    const hand = (value: number) => ({ value, unit: 'lb' as const, basis: 'per-hand' as const });
    const step = (id: string, date: string, load: number, box: number) => session(id, date, [{ exercise: STEP_UP, load: hand(load), box }]);
    const history = input([step('low', '2026-03-02', 50, 12), step('high', '2026-03-04', 30, 24), step('higher', '2026-03-06', 35, 24)]);
    expect(computeRecords(history).filter(({ category }) => category === 'heaviest-load').map(({ qualifier, metric, previous }) => [qualifier, metric.value, previous?.source.sessionId])).toEqual([
      ['12 in box', 50, undefined],
      ['24 in box', 35, 'high'],
    ]);
    const line = pinnedRepsSeries(history, { exercise: STEP_UP, reps: 5 });
    expect(line.value?.points.map(({ value }) => value)).toEqual([30, 35]);
    expect(reasons(line)).toEqual(['low/t1@1 different_box']);
    expect(line.limitations).toContain('Only sets on the 24 in box, the latest used.');
    expect(progressSummary(history, { timeZone: 'UTC' }).exercises[0]).toMatchObject({ best: { metric: { value: 35 } } });
  });

  it('builds its query from the slot on screen', () => {
    const { record } = fixtures.ATHLETE_AURORA;
    const steps = flattenWorkout(record.session.prescription);
    const step = steps.find((s) => s.targetId === 'bench-1');
    if (!step) throw new Error('fixture changed');
    expect(comparableQuery(step, { excludeSessionId: 'next' })).toEqual({
      exercise: BENCH, target: { kind: 'reps', reps: 5 }, role: 'work', blockType: 'superset', round: 1, excludeSessionId: 'next',
    });
    expect(findComparable(input([record]), comparableQuery(step)).display?.text).toBe('100 lb × 4 on 2026-01-12');
    const plank = steps.find((s) => s.targetId === 'plank-1');
    const carry = steps.find((s) => s.targetId === 'carry-1');
    if (!plank || !carry) throw new Error('fixture changed');
    expect(findComparable(input([record]), comparableQuery(plank)).display?.text).toBe('Bodyweight × 45 s on 2026-01-12');
    expect(findComparable(input([record]), comparableQuery(carry)).display?.text).toBe('50 lb per hand × 40 yd on 2026-01-12');
  });
});

describe('totals', () => {
  const phase = fixtures.buildPhase();
  const source = { phaseId: phase.id, phaseRevision: 1, occurrenceId: 'day-1' };
  const lifts = [
    session('a', '2026-01-05', [
      { load: lb(150), reps: 6, effort: 'hard' },
      { exercise: SQUAT, load: lb(200), reps: 3, effort: 'hard' },
      { load: lb(190), reps: 1 },
    ], { source }),
    session('b', '2026-01-07', [
      { exercise: SQUAT, load: lb(210), reps: 5, effort: 'maxed' },
      { exercise: SQUAT, load: lb(260), reps: 1 },
    ]),
  ];
  const pulls = session('c', '2026-01-12', [
    { exercise: DEADLIFT, load: lb(300), reps: 2, effort: 'hard' },
    { exercise: DEADLIFT, load: lb(330), reps: 1 },
  ]);

  it('projects from the latest estimates in the phase, with dates', () => {
    const later = session('z', '2026-02-02', [{ load: lb(300), reps: 5, effort: 'hard' }]);
    const other = session('y', '2026-01-13', [{ load: lb(300), reps: 5, effort: 'hard' }], { source: { ...source, phaseId: 'phase-2' } });
    const { total, components } = projectedTotal(input([...lifts, pulls, later, other]), { phase });
    expect(components.map((c) => [c.lift, c.localDate, c.metric.value, c.performance?.display])).toEqual([
      ['bench', '2026-01-05', 180, '150 lb × 6'],
      ['squat', '2026-01-07', 245, '210 lb × 5'],
      ['deadlift', '2026-01-12', 320, '300 lb × 2'],
    ]);
    expect(total).toMatchObject({ value: 745, display: { text: '745 lb' }, method: 'projected-total' });
  });

  it('withholds an incomplete total and names what is missing', () => {
    const { total, components } = projectedTotal(input(lifts), { phase });
    expect(total).toMatchObject({
      status: 'insufficient',
      value: null,
      missing: { code: 'incomplete_total', message: 'The total is withheld because deadlift has no qualifying set.' },
    });
    expect(components[0]?.metric.value).toBe(180);
  });

  it('achieves only from singles inside the window', () => {
    const at = (from: string, to: string) => achievedTotal(input([...lifts, pulls]), { window: { from, to } });
    expect(at('2026-01-05', '2026-01-12').total).toMatchObject({ value: 780, method: 'achieved-total' });
    expect(at('2026-01-06', '2026-01-12').total).toMatchObject({ missing: { code: 'incomplete_total' } });
    expect(() => at('2026-01-12', '2026-01-05')).toThrow('ends before it starts');
  });
});

describe('history', () => {
  it('pages stably in both orders while new sessions arrive', () => {
    const history = fixtures.buildLiftHistory({ sessions: 5 });
    const first = exerciseHistory(input(history.slice(0, 4)), { exercise: BENCH, limit: 2 });
    expect(first.history.value?.map((e) => e.sessionId)).toEqual(['history-1', 'history-2']);
    const rest = exerciseHistory(input(history), { exercise: BENCH, limit: 5, cursor: first.nextCursor ?? '' });
    expect(rest.history.value?.map((e) => e.sessionId)).toEqual(['history-3', 'history-4', 'history-5']);
    expect(rest.nextCursor).toBeNull();
    const newest = exerciseHistory(input(history.slice(0, 4)), { exercise: BENCH, limit: 2, order: 'desc' });
    const older = exerciseHistory(input(history), { exercise: BENCH, order: 'desc', cursor: newest.nextCursor ?? '' });
    expect(older.history.value?.map((e) => e.sessionId)).toEqual(['history-2', 'history-1']);
    expect(() => exerciseHistory(input(history), { exercise: BENCH, cursor: 'junk' })).toThrow('cursor');
  });

  it('keeps the prescription beside the corrected actual', () => {
    const { record } = fixtures.ATHLETE_AURORA;
    const [entry] = exerciseHistory(input([record]), { exercise: BENCH }).history.value ?? [];
    expect(entry?.sets[0]).toMatchObject({ target: { reps: 5 }, performance: { reps: 4 }, source: { revision: 2 } });
  });
});

describe('progress summary', () => {
  const { phase, record, profile } = fixtures.ATHLETE_AURORA;
  const summarize = (options = {}) =>
    progressSummary(input([record], { asOf: '2026-01-15T12:00:00Z', ...options }), { timeZone: profile.timeZone, phases: [phase] });

  it('counts one exception and leaves unknown days unknown', () => {
    const summary = summarize();
    expect(summary.exceptions).toMatchObject({ value: { exceptions: 1, unlogged: 0 }, sourceIds: [{ ref: 'session-1/bench-1@2' }] });
    expect(summary.adherence).toMatchObject({
      value: { due: 4, counts: { completed: 1, skipped: 1, unknown: 2, upcoming: 2 } },
      display: { text: '1 of 4 completed, 1 skipped, 2 unknown' },
    });
    expect(summary.exercises.find((e) => e.exercise.id === BENCH)).toMatchObject({
      lastPerformed: '2026-01-12',
      latest: { display: { text: '100 lb × 5' } },
      best: { metric: { value: 100 } },
      latestEstimate: { value: 113.33333333333333, display: { text: '113.3 lb' } },
    });
  });

  it('ignores changes recorded after asOf', () => {
    const early = summarize({ asOf: '2026-01-09T12:00:00Z' });
    expect(early.adherence.value?.counts).toMatchObject({ skipped: 0, unknown: 2, upcoming: 4 });
    expect(early.exercises).toEqual([]);
  });

  it('applies the window to every figure', () => {
    const summary = summarize({ window: { from: '2026-01-13' } });
    expect(summary.exercises).toEqual([]);
    expect(summary.adherence.value?.occurrences.map((o) => o.occurrenceId)).toEqual(['day-5', 'day-6']);
  });
});

describe('determinism', () => {
  const everything = (sessions: SessionRecord[]) => {
    const source = prepare(input(sessions));
    return [
      exerciseAnalytics(source, { exercise: BENCH, pinReps: 5, pinLoad: lb(145) }),
      exerciseHistory(source, { exercise: BENCH }),
      progressSummary(source, { timeZone: 'UTC' }),
    ];
  };

  /** Small seeded generator, so failures reproduce. */
  const random = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const shuffle = <T>(items: T[], next: () => number): T[] =>
    items.map((item) => [next(), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

  it('ignores input order and replays, mutates nothing and survives JSON', () => {
    const block = benchBlock();
    const before = structuredClone(block);
    const expected = everything(block);
    for (let seed = 1; seed <= 20; seed += 1) {
      const next = random(seed);
      const replayed = [...block, ...block.slice(0, 2)].map((r) => ({ ...r, results: shuffle(r.results, next) }));
      expect(everything(shuffle(replayed, next))).toEqual(expected);
    }
    expect(block).toEqual(before);
    expect(JSON.parse(JSON.stringify(expected))).toEqual(expected);
  });

  it('holds its invariants for generated histories', () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const next = random(seed);
      const pick = <T>(...options: T[]): T => options[Math.floor(next() * options.length)] as T;
      const sessions = Array.from({ length: 6 }, (_, i) =>
        session(`s${i}`, `2026-04-${String(i + 1).padStart(2, '0')}`, Array.from({ length: 4 }, () => {
          const effort = pick('easy', 'solid', 'hard', 'maxed', undefined);
          const value = 100 + Math.floor(next() * 20) * 5;
          return { load: next() < 0.5 ? lb(value) : kg(value / 2.5), reps: Math.floor(next() * 11), ...(effort && { effort }) };
        })),
      );
      const source = prepare(input(sessions));
      const all = sessions.flatMap((s) => s.results);
      const estimates = estimatedStrengthSeries(source, { exercise: BENCH });
      const best = bestEstimatedStrength(source, { exercise: BENCH });
      expect(Math.max(...(values(estimates) ?? [0]))).toBeCloseTo(best.value ?? 0, 9);
      expect(estimates.sampleSize).toBe(
        all.filter((r) => (r.effort === 'hard' || r.effort === 'maxed') && (r.reps ?? 0) >= 2 && (r.reps ?? 0) <= 8).length,
      );
      const refs = new Set(all.map((r) => `${r.sessionId}/${r.id}@${r.revision}`));
      for (const s of [...estimates.sourceIds, ...estimates.exclusions.map((e) => e.source)]) expect(refs.has(s.ref)).toBe(true);
      const kgRun = computeRecords({ ...input(sessions), unit: 'kg' });
      expect(kgRun.map((r) => [r.id, r.metric.sourceIds])).toEqual(computeRecords(source).map((r) => [r.id, r.metric.sourceIds]));
    }
  });

  it('rejects an invalid asOf', () => {
    expect(() => prepare(input([], { asOf: 'yesterday' }))).toThrow('asOf is not a valid instant');
  });
});
