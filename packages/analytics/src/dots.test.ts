import { convertWeight } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { BENCH, DEADLIFT, input, kg, session, SQUAT } from './fixtures/build';
import { dotsScore, progressSummary, strengthScore } from './index';
import type { AnalyticsInput } from './index';

const UTC = { timeZone: 'UTC' };
const lifts = (id: string, date: string, exercises = [SQUAT, BENCH, DEADLIFT]) =>
  session(id, date, exercises.map((exercise) => ({ exercise, load: kg(100), reps: 6, effort: 'hard' as const })));
const weighed = (date: string, value = 60) => ({ weight: { value, unit: 'kg' as const }, measuredAt: `${date}T00:00:00.000Z` });
const score = (options: Partial<AnalyticsInput> = {}, sessions = [lifts('s1', '2026-06-01')]) =>
  strengthScore(
    input(sessions, { asOf: '2026-06-30T12:00:00.000Z', unit: 'kg', strengthSex: 'female', bodyWeights: [weighed('2026-06-20')], ...options }),
    UTC,
  );

describe('DOTS v1', () => {
  it('matches the published formula, worked out separately', () => {
    // Men at 100 kg: 500 × 500 / (−307.75076 + 2409.00756 − 1918.759221 + 739.1293 − 109.3)
    expect(dotsScore('male', 100, 500)).toBeCloseTo(307.75788228, 7);
    expect(dotsScore('female', 60, 300)).toBeCloseTo(332.5636874, 7);
  });

  it('uses the nearest bound outside the published range', () => {
    expect(dotsScore('male', 250, 100)).toBeCloseTo(49.56206618, 7);
    expect(dotsScore('male', 30, 100)).toBeCloseTo(127.11100109, 7);
    expect(dotsScore('female', 180, 100)).toBeCloseTo(77.07566465, 7);
    expect(dotsScore('female', 30, 100)).toBeCloseTo(148.47965681, 7);
  });
});

describe('strength score', () => {
  it('adds the three latest estimates and says what went in', () => {
    // 100 kg × 6 estimates 120 kg, three times.
    const result = score();
    expect(result.score.value).toBeCloseTo(dotsScore('female', 60, 360), 9);
    expect(result.score).toMatchObject({ methodVersion: 'dots-v1', display: { text: '399.1 points' }, sampleSize: 3 });
    expect(result.score.sourceIds).toHaveLength(3);
    expect(result.inputs).toEqual({ total: 360, bodyWeight: 60, unit: 'kg', weighedOn: '2026-06-20' });
  });

  it('is the same in pounds', () => {
    const pounds = score({ unit: 'lb' });
    expect(pounds.score.value).toBeCloseTo(score().score.value!, 9);
    expect(pounds.inputs!.total).toBeCloseTo(convertWeight(360, 'kg', 'lb'), 9);
  });

  it('withholds the score and says why', () => {
    const code = (...args: Parameters<typeof score>) => {
      const { score: metric, inputs } = score(...args);
      expect(inputs).toBeNull();
      return metric.status === 'insufficient' && metric.missing.code;
    };
    expect(code({ strengthSex: null })).toBe('sex_not_given');
    expect(code({ strengthSex: 'undisclosed' })).toBe('sex_undisclosed');
    expect(code({ strengthSex: undefined })).toBe('private');
    expect(code({ bodyWeights: [] })).toBe('body_weight_unavailable');
    expect(code({}, [lifts('s1', '2026-06-01', [SQUAT, BENCH])])).toBe('incomplete_total');
  });

  it('counts body weight for 42 days and estimates for 84', () => {
    const status = (...args: Parameters<typeof score>) => score(...args).score.status;
    expect(status({ bodyWeights: [weighed('2026-05-20')] })).toBe('available');
    expect(score({ bodyWeights: [weighed('2026-05-19')] }).score).toMatchObject({ missing: { code: 'stale' } });
    expect(status({}, [lifts('s1', '2026-04-08')])).toBe('available');
    expect(status({}, [lifts('s1', '2026-04-07')])).toBe('insufficient');
  });

  it('ends at the window, using the body weight known then', () => {
    const window = { to: '2026-06-10' };
    const bodyWeights = [weighed('2026-06-05', 62), weighed('2026-06-20', 60)];
    expect(score({ window, bodyWeights }).inputs).toMatchObject({ bodyWeight: 62, weighedOn: '2026-06-05' });
    expect(score({ window: { from: '2026-06-02' } }).score).toMatchObject({ missing: { code: 'incomplete_total' } });
  });

  it('takes no body weight from before the window, even a recent one', () => {
    const window = { from: '2026-06-10', to: '2026-06-30' };
    const sessions = [lifts('s1', '2026-06-15')];
    const { score: metric, inputs } = score({ window, bodyWeights: [weighed('2026-06-05')] }, sessions);
    expect(metric).toMatchObject({ missing: { code: 'body_weight_unavailable', message: 'No body weight is logged from 2026-06-10 through 2026-06-30.' } });
    expect(inputs).toBeNull();
    expect(score({ window, bodyWeights: [weighed('2026-06-10')] }, sessions).score.status).toBe('available');
  });

  it('is part of the shared summary', () => {
    const source = input([lifts('s1', '2026-06-01')], { asOf: '2026-06-30T12:00:00.000Z', strengthSex: 'male', bodyWeights: [weighed('2026-06-20')] });
    expect(progressSummary(source, UTC).strengthScore).toEqual(strengthScore(source, UTC));
  });
});
