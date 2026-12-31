import { addDays } from '@spark/domain';
import type { Mood, SessionRecord } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { BENCH, PULL_UP, SQUAT, corrected, input, lb, session, type SetSpec } from './fixtures/build';
import { estimatedStrengthSeries, sessionDensity, trendReport } from './index';
import type { AnalyticsInput, Metric } from './index';
import { moodChange } from './trendsMood';
import { paceDecay } from './trendsPace';
import { backtestLine, countPairs, fitLine, orderByChance } from './trendsStats';

const START = '2026-01-05';
const week = (i: number) => addDays(START, i * 7);
const weekly = (values: number[]) => values.map((value, i) => ({ localDate: week(i), value }));
/** Sets of 6 reps rated Hard: the estimate is the load × 1.2. */
const lifts = (loads: number[], spec: Partial<SetSpec> = {}) =>
  loads.map((load, i) => session(`s${i + 1}`, week(i), [{ load: lb(load), reps: 6, effort: 'hard', ...spec }]));
/** The report on the day of the last session. */
const report = (sessions: SessionRecord[], options: Partial<AnalyticsInput> = {}, exercise = BENCH) => {
  const last = sessions.map(({ session: s }) => s.localDate).sort().at(-1) ?? START;
  return trendReport(input(sessions, { asOf: `${last}T23:00:00.000Z`, ...options }), { exercise, mood: true });
};
const strength = (...args: Parameters<typeof report>) => report(...args).exercise!.strength;
const code = (metric: Metric<unknown>) => (metric.status === 'insufficient' ? metric.missing.code : metric.status);
const reasons = (metric: Metric<unknown>) => metric.exclusions.map(({ reason, source }) => `${source.sessionId} ${reason}`);

describe('the line', () => {
  it('takes the median of every pair, so one odd session does not tilt it', () => {
    const steady = weekly([100, 110, 120, 130]);
    expect(fitLine(steady).perDay * 7).toBeCloseTo(10, 9);
    const odd = weekly([100, 110, 120, 130, 90]);
    // Pairs: 10 × 6, then (90-130)/1 = -40, -15, -20/3, -2.5. Sorted, the middle two are 10 and 10.
    expect(fitLine(odd).perDay * 7).toBeCloseTo(10, 9);
    // Values less 10 a week: 100, 100, 100, 100, 50. The median is 100, and week 5 adds 50.
    expect(fitLine(odd).at(week(5))).toBeCloseTo(150, 9);
  });

  it('counts pairs and knows how often chance would lean as far', () => {
    expect(countPairs(weekly([1, 3, 2, 2]))).toEqual({ higher: 3, lower: 2, equal: 1 });
    expect(countPairs([{ localDate: START, value: 1 }, { localDate: START, value: 2 }])).toEqual({ higher: 0, lower: 0, equal: 0 });
    // Six values have 720 orders. One is perfect, 5 have one pair out of order and 14 have two. Either way doubles it.
    expect(orderByChance(6, { higher: 15, lower: 0, equal: 0 })).toBeCloseTo(2 / 720, 12);
    expect(orderByChance(6, { higher: 14, lower: 1, equal: 0 })).toBeCloseTo(12 / 720, 12);
    expect(orderByChance(6, { higher: 2, lower: 13, equal: 0 })).toBeCloseTo(40 / 720, 12);
    expect(orderByChance(3, { higher: 2, lower: 1, equal: 0 })).toBeCloseTo(1, 12);
    expect(orderByChance(6, { higher: 7, lower: 7, equal: 1 })).toBe(1);
  });
});

describe('strength trend', () => {
  it('states a clear change with its rate, evidence and provenance', () => {
    // 100, 105 … 125 lb × 6 are estimates of 120, 126 … 150: 6 lb a week.
    const { trend } = strength(lifts([100, 105, 110, 115, 120, 125]));
    expect(trend).toMatchObject({
      status: 'available',
      display: { value: 6, text: 'Estimated max up about 6 lb a week over 6 sessions' },
      value: { direction: 'up', from: week(0), to: week(5), sessions: 6, pairs: { higher: 15, lower: 0, equal: 0 } },
      method: 'trend',
      methodVersion: 'trend-v2',
      unit: 'lb',
      sampleSize: 6,
    });
    expect(trend.value!.perWeek).toBeCloseTo(6, 9);
    expect(trend.sourceIds.map(({ ref }) => ref)).toEqual(['s1/t1@1', 's2/t1@1', 's3/t1@1', 's4/t1@1', 's5/t1@1', 's6/t1@1']);
    expect(trend.limitations.join(' ')).toContain('An estimate from submaximal sets');
    expect(strength(lifts([125, 120, 115, 110, 105, 100])).trend.display!.text).toContain('down about 6 lb a week');
  });

  it('never quotes a rate for noise, a tiny change or no change', () => {
    // One pair of 15 is out of order in the first: chance leans that far in 12 of 720 orders, over 1 in 100.
    for (const loads of [[100, 110, 105, 115, 120, 125], [100, 110, 105, 120, 115, 125], [100, 120, 95, 125, 90, 110], [100, 100, 100, 100, 100, 100], [100, 100.1, 100.2, 100.3, 100.4, 100.5]]) {
      expect(strength(lifts(loads)).trend, String(loads)).toMatchObject({
        status: 'available',
        value: { direction: 'none', perWeek: null },
        display: { value: null, text: 'No clear change over 6 sessions' },
      });
    }
  });

  it('allows more sessions out of order as evidence grows, up to 1 in 100', () => {
    // Seven values have 5040 orders: 1 perfect, 6 with one pair out of order and 20 with two. Either way doubles it.
    expect(orderByChance(7, { higher: 20, lower: 1, equal: 0 })).toBeCloseTo(14 / 5040, 12);
    expect(orderByChance(7, { higher: 19, lower: 2, equal: 0 })).toBeCloseTo(54 / 5040, 12);
    expect(strength(lifts([100, 110, 105, 115, 120, 125, 130])).trend.value).toMatchObject({ direction: 'up', pairs: { higher: 20, lower: 1 } });
    // 54 in 5040 is just over 1 in 100.
    expect(strength(lifts([100, 110, 105, 120, 115, 125, 130])).trend.value).toMatchObject({ direction: 'none', pairs: { higher: 19, lower: 2 } });
  });

  it('does not take good and bad months for a trend', () => {
    // Three months, each falling week by week: 3 × 6 pairs fall and the other 48 rise.
    const { value } = strength(lifts([103, 102, 101, 100, 107, 106, 105, 104, 111, 110, 109, 108])).trend;
    expect(value).toMatchObject({ direction: 'none', perWeek: null, pairs: { higher: 48, lower: 18, equal: 0 } });
    // The usual 1 in 20 would have let it through.
    const odds = orderByChance(12, value!.pairs);
    expect(odds).toBeGreaterThan(0.01);
    expect(odds).toBeLessThan(0.05);
  });

  it('is insufficient with too few sessions, too short a span or old evidence, and says what is missing', () => {
    const five = strength(lifts([100, 105, 110, 115, 120])).trend;
    expect(code(five)).toBe('too_few_sessions');
    expect(five).toMatchObject({ value: null, display: null, sampleSize: 5, missing: { message: expect.stringMatching(/^5 sessions .* needs at least 6/) as string } });
    const daily = [100, 105, 110, 115, 120, 125].map((load, i) => session(`d${i}`, addDays(START, i * 5), [{ load: lb(load), reps: 6, effort: 'hard' }]));
    expect(code(strength(daily).trend)).toBe('span_too_short');
    const six = lifts([100, 105, 110, 115, 120, 125]);
    expect(code(strength(six, { asOf: `${addDays(week(5), 28)}T18:00:00.000Z` }).trend)).toBe('available');
    expect(code(strength(six, { asOf: `${addDays(week(5), 29)}T18:00:00.000Z` }).trend)).toBe('stale');
    expect(strength([]).trend).toMatchObject({ missing: { code: 'too_few_sessions' }, sampleSize: 0 });
  });

  it('looks at 12 weeks, and leaves flagged and unrated sets out by the rules of the estimate', () => {
    // 14 weeks: the last 12 weeks start at week 2.
    const { trend } = strength(lifts(Array.from({ length: 14 }, (_, i) => 100 + 5 * i)));
    expect(trend.value).toMatchObject({ sessions: 12, from: week(2), to: week(13) });
    const flagged = [...lifts([100, 105, 110, 115, 120, 125]), session('bad', week(6), [{ load: lb(200), reps: 6, effort: 'maxed', flags: ['discomfort'] }])];
    const result = strength(flagged).trend;
    expect(result.value).toMatchObject({ sessions: 6, to: week(5) });
    expect(reasons(result)).toEqual(['bad discomfort']);
  });

  it('follows a correction and an earlier asOf', () => {
    const sessions = lifts([100, 105, 110, 115, 120, 125]);
    const fixed = [...sessions.slice(0, 5), corrected(sessions[5]!, 't1', { load: lb(90) }, `${week(5)}T20:00:00.000Z`)];
    expect(strength(fixed).trend.value!.direction).toBe('none');
    expect(strength(fixed, { asOf: `${week(5)}T19:00:00.000Z` }).trend.value!.direction).toBe('up');
  });

  it('supports only the lifts that have an estimate', () => {
    const { strength: none } = report(lifts([10, 10], { exercise: PULL_UP, load: lb(10, 'bodyweight') }), {}, PULL_UP).exercise!;
    expect([none.trend, none.backtest, none.forecast].map(code)).toEqual(Array(3).fill('unsupported_exercise'));
    const unknown = report(lifts([100]), {}, 'not.real').exercise!;
    expect(unknown.exercise).toBeNull();
    expect([unknown.strength.trend, unknown.density.series, unknown.pace.trend].map(code)).toEqual(Array(3).fill('unknown_exercise'));
  });
});

describe('backtest and forecast', () => {
  const rising = (count: number) => lifts(Array.from({ length: count }, (_, i) => 100 + 5 * i));

  it('predicts each session from earlier dates only', () => {
    const points = weekly([120, 126, 132, 138, 144, 150, 156, 162]);
    const held = backtestLine(points);
    expect(held.map(({ point }) => point.localDate)).toEqual([week(6), week(7)]);
    // From the first six: the line gives 156, the last value is 150 and the mean of 138, 144, 150 is 144.
    expect(held[0]).toMatchObject({ carryForward: 150, recentAverage: 144, daysAhead: 7 });
    expect(held[0]!.trend).toBeCloseTo(156, 9);
    // Nothing later may change an earlier prediction, including another session of the same day.
    const changed = backtestLine([...points.slice(0, 7), { localDate: week(6), value: 999 }, { localDate: week(7), value: 1 }]);
    expect({ ...changed[0], point: null }).toEqual({ ...held[0], point: null });
    expect({ ...changed[1], point: null }).toEqual({ ...held[0], point: null });
  });

  it('forecasts one session ahead when the line beat both baselines', () => {
    const { backtest, forecast } = strength(rising(11));
    // Steady gains of 6 lb: the line misses by 0, the last result by 6, the average of three by 12.
    expect(backtest.value).toMatchObject({
      beatsBaselines: true,
      longestGapDays: 7,
      misses: { trend: { display: { text: '0 lb' } }, carryForward: { display: { text: '6 lb' } }, recentAverage: { display: { text: '12 lb' } } },
    });
    expect(backtest).toMatchObject({ sampleSize: 5, methodVersion: 'strength-backtest-v1' });
    // Week 10 was 150 × 1.2 = 180, so week 11 is 186.
    expect(forecast).toMatchObject({
      value: { date: week(11), testedOn: 5, averageMiss: { text: '0 lb' } },
      display: { value: 186, text: 'About 186 lb' },
      methodVersion: 'strength-forecast-v2',
    });
    expect(forecast.value!.estimate).toBeCloseTo(186, 9);
  });

  it('withholds the forecast and says why', () => {
    expect(strength(rising(10)).forecast).toMatchObject({ value: null, missing: { code: 'backtest_too_short' } });
    expect(code(strength(rising(5)).forecast)).toBe('too_few_sessions');
    expect(code(strength(lifts([100, 120, 95, 125, 90, 110, 100, 120, 95, 125, 90, 110])).forecast)).toBe('no_clear_trend');
    // Gains that level off: the trend is clear, but the line overshoots and repeating the last result does not.
    const leveling = strength(lifts([100, 110, 118, 124, 128, 131, 133, 134, 135, 135.5, 136, 136]));
    expect(leveling.trend.value!.direction).toBe('up');
    expect(leveling.backtest.value!.beatsBaselines).toBe(false);
    expect(code(leveling.forecast)).toBe('not_better_than_baseline');
    expect(code(strength(rising(12), { asOf: `${addDays(week(11), 8)}T18:00:00.000Z` }).forecast)).toBe('beyond_tested_range');
    expect(code(strength(rising(12), { window: { to: week(10) } }).forecast)).toBe('not_current');
  });

  it('claims no probability anywhere', () => {
    const full = report(rising(14));
    const keys = JSON.stringify(full).match(/"[\w-]+":/g)!.join(' ');
    expect(keys).not.toMatch(/probab|chance|confiden|likel|pvalue|odds/i);
    expect(full.exercise!.strength.forecast.limitations).toContain('Spark has not tested how often forecasts come true, so it gives no probability.');
  });
});

describe('density trend', () => {
  // n sets take (n + 1) × 2 minutes in the fixture.
  const three = (load: number, extra: Partial<SetSpec> = {}): SetSpec[] => [{ load: lb(load) }, { load: lb(load) }, { load: lb(load), ...extra }];

  it('uses the density of each session and compares like with like', () => {
    const sessions = [80, 88, 96, 104, 112, 120].map((load, i) => session(`s${i + 1}`, week(i), three(load)));
    const other = session('other', addDays(week(2), 2), [...three(100), { exercise: SQUAT, load: lb(200) }]);
    const { series, trend } = report([...sessions, other]).exercise!.density;
    // 80 × 5 × 3 = 1200 over 8 minutes is 150. Each week adds 8 × 15 / 8 = 15.
    expect(series.value!.points.map(({ value }) => value)).toEqual([150, 165, 180, 195, 210, 225]);
    expect(series.value!.points[0]!.display).toEqual(sessionDensity(input(sessions), { sessionId: 's1', exercise: BENCH }).display);
    expect(series.value!.points[0]!.targetIds).toEqual(['t1', 't2', 't3']);
    expect(series.value!.gaps).toEqual([{ sessionId: 'other', localDate: addDays(week(2), 2), reason: 'different_work' }]);
    expect(reasons(series)).toEqual(['other different_work']);
    expect(trend.display!.text).toBe('Up about 15 lb·reps/min a week over 6 sessions');
    expect(series.methodVersion).toMatch(/^density-v/);
  });

  it('never compares block time with whole-session time', () => {
    const plain = [80, 88].map((load, i) => session(`s${i + 1}`, week(i), three(load)));
    const [first, second] = plain as [SessionRecord, SessionRecord];
    const timed = { ...second, session: { ...second.session, blockStarts: [{ blockId: 'b1', startedAt: second.session.startedAt }] } };
    expect(report([first, timed]).exercise!.density.series.value).toMatchObject({
      points: [{ sessionId: 's2' }],
      gaps: [{ sessionId: 's1', reason: 'different_timing' }],
    });
    // Other work outside the timed block does not matter then.
    const more = session('s3', week(2), [...three(96), { exercise: SQUAT, load: lb(200) }]);
    const both = { ...more, session: { ...more.session, blockStarts: [{ blockId: 'b1', startedAt: more.session.startedAt }] } };
    expect(report([timed, both]).exercise!.density.series.value!.points).toHaveLength(2);
  });

  it('shows flagged sessions but leaves them out of the trend, and skips unfinished ones', () => {
    const sessions = [80, 88, 96, 104, 112, 120].map((load, i) => session(`s${i + 1}`, week(i), three(load)));
    const flagged = session('flagged', week(6), three(300, { flags: ['form-breakdown'] }));
    const left = session('left', week(7), three(100));
    const { series, trend } = report([...sessions, flagged, { ...left, session: { ...left.session, status: 'abandoned' } }]).exercise!.density;
    expect(series.value!.points.at(-1)).toMatchObject({ sessionId: 'flagged', flagged: true });
    expect(series.limitations.join(' ')).toContain('Includes 1 session with discomfort or form breakdown');
    expect(trend).toMatchObject({ sampleSize: 6, value: { to: week(5) } });
    expect(reasons(trend)).toEqual(['left not_finished', 'flagged form_breakdown']);
  });

  it('needs a body weight for bodyweight work', () => {
    const sessions = Array.from({ length: 6 }, (_, i) => session(`s${i + 1}`, week(i), [{ exercise: PULL_UP, reps: 5 + i }]));
    const bare = report(sessions, {}, PULL_UP).exercise!.density;
    expect(bare.series).toMatchObject({ status: 'insufficient' });
    expect(reasons(bare.trend)).toContain('s1 body_weight_unknown');
    const bodyWeights = [{ weight: { value: 160, unit: 'lb' as const }, measuredAt: '2026-01-01T00:00:00Z' }];
    // 160 × 5 reps over 4 minutes.
    expect(report(sessions, { bodyWeights }, PULL_UP).exercise!.density.series.value!.points[0]!.value).toBe(200);
  });
});

describe('pace decay', () => {
  /** Sets end at these minutes. */
  const timed = (record: SessionRecord, minutes: (number | null)[]): SessionRecord => ({
    ...record,
    results: record.results.map((result, i) => {
      const { completedAt: _, ...rest } = result;
      const minute = minutes[i];
      return minute == null ? rest : { ...rest, completedAt: new Date(Date.parse(record.session.startedAt) + minute * 60_000).toISOString() };
    }),
  });
  const sets = (count: number, change: Record<number, Partial<SetSpec>> = {}) => Array.from({ length: count }, (_, i) => ({ load: lb(100), ...change[i] }));
  const pace = (records: SessionRecord[]) => report(records, { asOf: `${addDays(records.at(-1)!.session.localDate, 1)}T12:00:00.000Z` }).exercise!.pace;

  it('compares the later half of the rounds with the earlier half', () => {
    // (150 + 144) / 2 = 147 against (120 + 126) / 2 = 123.
    expect(paceDecay([120, 126, 150, 144])).toBeCloseTo(19.512, 3);
    expect(paceDecay([100, 999, 90])).toBeCloseTo(-10, 9);
    expect(paceDecay([100, 100])).toBe(0);
  });

  it('times rounds from set to set and removes pauses', () => {
    // Rounds of 2, 2, 3 and 3 minutes, once a one-minute pause is gone: 50% slower.
    const start = `${START}T17:00:00.000Z`;
    const at = (minute: number) => new Date(Date.parse(start) + minute * 60_000).toISOString();
    const record = timed(session('s1', START, sets(5), { pauses: [{ startedAt: at(7), endedAt: at(8) }] }), [2, 4, 6, 10, 13]);
    expect(pace([record]).series.value!.points[0]).toMatchObject({ value: 50, display: { value: 50, text: '50% slower' }, targetIds: ['t1', 't2', 't3', 't4', 't5'] });
    expect(pace([timed(session('s1', START, sets(3)), [2, 6, 8])]).series.value!.points[0]!.display.text).toBe('50% faster');
    expect(pace([session('s1', START, sets(3))]).series.value!.points[0]!.display.text).toBe('Even');
  });

  it('uses only matching rounds with real times', () => {
    const none = (record: SessionRecord) => reasons(pace([record]).series).map((text) => text.slice(3));
    expect(none(session('s1', START, sets(2)))).toEqual(['too_few_rounds']);
    expect(none(session('s1', START, sets(3, { 2: { reps: 3 } })))).toEqual(['work_varied', 'too_few_rounds']);
    expect(none(session('s1', START, sets(3, { 2: { load: lb(110) } })))).toEqual(['work_varied', 'too_few_rounds']);
    expect(none(timed(session('s1', START, sets(3)), [2, null, 6]))).toEqual(['set_time_unknown', 'too_few_rounds']);
    expect(none(timed(session('s1', START, sets(3)), [20, 20.05, 20.1]))).toEqual(['set_time_unreliable', 'set_time_unreliable', 'too_few_rounds']);
    expect(none(session('s1', START, sets(3, { 1: { log: 'skipped' } })))).toEqual(['skipped', 'too_few_rounds']);
    // A warm-up is not a round, so three rounds remain.
    expect(pace([session('s1', START, sets(4, { 0: { role: 'warmup' } }))]).series.status).toBe('available');
  });

  it('does not compare an interval block with ordinary rest, or one box with another', () => {
    const every = (record: SessionRecord, intervalSeconds: number): SessionRecord => ({
      ...record,
      session: { ...record.session, prescription: { ...record.session.prescription, blocks: record.session.prescription.blocks.map((block) => ({ ...block, intervalSeconds })) } },
    });
    // 5 reps are taken to last 15 s, so a 75 s interval leaves the 60 s that the fixture prescribes.
    const mixed = [every(session('emom', START, sets(3)), 75), session('rest', week(1), sets(3))];
    const gap = { points: [{ sessionId: 'rest' }], gaps: [{ sessionId: 'emom', reason: 'different_work' }] };
    expect(pace(mixed).series.value).toMatchObject(gap);
    expect(report(mixed).exercise!.density.series.value).toMatchObject(gap);

    const STEP_UP = 'step-up.box.dumbbell';
    const box = (id: string, date: string, height: number) =>
      session(id, date, Array.from({ length: 3 }, () => ({ exercise: STEP_UP, load: { value: 30, unit: 'lb' as const, basis: 'per-hand' as const }, box: height })));
    const heights = report([box('low', START, 12), box('high', week(1), 24)], {}, STEP_UP).exercise!;
    for (const { series } of [heights.pace, heights.density]) {
      expect(series.value).toMatchObject({ points: [{ sessionId: 'high' }], gaps: [{ sessionId: 'low', reason: 'different_work' }] });
    }
  });

  it('trends in percentage points between sessions of the same work', () => {
    // The second round takes 2 minutes and 0, 6, 12 … 30 seconds more than the first: 0, 5 … 25%.
    const records = [0, 5, 10, 15, 20, 25].map((slower, i) => timed(session(`s${i + 1}`, week(i), sets(3)), [2, 4, 6 + (2 * slower) / 100]));
    const { series, trend } = pace(records);
    expect(series.value!.points.map(({ value }) => Math.round(value))).toEqual([0, 5, 10, 15, 20, 25]);
    expect(trend).toMatchObject({ unit: '%', display: { value: 5, text: 'Slowing more, by about 5 points a week over 6 sessions' } });
    const four = pace([...records.slice(0, 5), session('s6', week(5), sets(4))]);
    expect(four.series.value).toMatchObject({ points: [{ sessionId: 's6' }], gaps: { length: 5 } });
  });
});

describe('mood', () => {
  const moods = (list: (Mood | null)[]) =>
    list.map((mood, i) => {
      const record = session(`s${i + 1}`, week(i), [{ load: lb(100) }]);
      return mood ? { ...record, session: { ...record.session, mood } } : record;
    });

  it('pairs before with after, and an outright answer wins', () => {
    expect(moodChange({ before: 2, after: 4 })).toBe('better');
    expect(moodChange({ before: 4, after: 2 })).toBe('worse');
    expect(moodChange({ before: 3, after: 3 })).toBe('same');
    expect(moodChange({ before: 4, after: 2, change: 'better' })).toBe('better');
    expect(moodChange({ before: 4 })).toBeNull();
  });

  it('counts answers with both denominators', () => {
    const { mood } = report(moods([{ change: 'better' }, { before: 2, after: 4 }, { change: 'same' }, { before: 4, after: 3 }, { change: 'better' }, { before: 3 }, null]));
    expect(mood).toMatchObject({
      value: { counts: { better: 3, same: 1, worse: 1 }, answered: 5, sessions: 7 },
      display: { text: 'Better after 3, the same after 1 and worse after 1 of 5 answered sessions, out of 7 trained' },
      sampleSize: 5,
      exclusions: [{ reason: 'mood_one_sided', source: { sessionId: 's6', targetId: null } }],
    });
    expect(mood.limitations.join(' ')).toMatch(/does not show that training caused it.*Not a score/);
  });

  it('needs five answers, and warns when most sessions have none', () => {
    const four = report(moods([{ change: 'better' }, { change: 'better' }, { change: 'better' }, { change: 'better' }, null])).mood;
    expect(four).toMatchObject({ value: null, missing: { code: 'too_few_answers', message: '4 of 5 sessions have an answer. A summary needs 5.' } });
    const sparse = report(moods([...Array<Mood>(5).fill({ change: 'better' }), ...Array<null>(6).fill(null)])).mood;
    expect(sparse.limitations.join(' ')).toContain('Fewer than half');
  });

  it('says the same to a caller who may not see it, whether or not there is any', () => {
    const ask = (list: (Mood | null)[]) => trendReport(input(moods(list), { asOf: `${week(5)}T23:00:00.000Z` }), { mood: false }).mood;
    const hidden = ask(Array<Mood>(6).fill({ change: 'worse' }));
    expect(hidden).toMatchObject({ value: null, missing: { code: 'private' }, sampleSize: 0, sourceIds: [], exclusions: [] });
    expect(ask(Array<null>(6).fill(null))).toEqual(hidden);
  });
});

it('lists trained lifts and the period, without one exercise', () => {
  const sessions = lifts([100, 105, 110, 115, 120, 125]);
  const result = trendReport(input(sessions, { asOf: `${week(5)}T23:00:00.000Z` }), { mood: true });
  expect(result).toMatchObject({ period: { from: addDays(week(5), -83), to: week(5) }, exercise: null });
  expect(result.lifts.map(({ exercise, trend }) => [exercise.name, trend.value?.direction])).toEqual([['Bench press', 'up']]);
  expect(result.lifts[0]!.trend).toEqual(strength(sessions).trend);
  expect(estimatedStrengthSeries(input(sessions), { exercise: BENCH }).value!.points).toHaveLength(6);
});
