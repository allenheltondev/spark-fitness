import { EXERCISES_BY_ID, fixtures } from '@spark/domain';
import type { AthleteProfile, EquipmentItem, PlanDiagnostic, SetTarget, TargetRequest, Workout } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { BENCH, corrected, DB_BENCH, input, kg, lb, PULL_UP, session, SQUAT } from './fixtures/build';
import type { SetSpec } from './fixtures/build';
import { RPE_RESERVE, targetCandidate } from './targets';
import type { TargetCandidate } from './targets';
import { evaluateWorkoutTargets } from './targetsEvaluation';
import type { PlanProfile } from './targetsEvaluation';

/** Totals from 45 lb in steps of 5. */
const PLATES_LB: EquipmentItem = {
  equipment: 'barbell',
  loading: { type: 'plates', unit: 'lb', bar: 45, plates: [45, 25, 10, 5, 2.5].map((weight) => ({ weight, pairs: 2 })) },
};
/** Totals from 20 kg in steps of 2.5. */
const PLATES_KG: EquipmentItem = {
  equipment: 'barbell',
  loading: { type: 'plates', unit: 'kg', bar: 20, plates: [20, 15, 10, 5, 2.5, 1.25].map((weight) => ({ weight, pairs: 2 })) },
};
const DUMBBELLS: EquipmentItem = { equipment: 'dumbbells', loading: { type: 'steps', unit: 'lb', min: 5, max: 75, step: 5 } };
const GYM: EquipmentItem[] = [PLATES_LB, DUMBBELLS, { equipment: 'rack' }, { equipment: 'bench' }, { equipment: 'pull-up-bar' }];

const DAY = '2026-03-02';
const NOW = { asOf: '2026-03-09T17:00:00.000Z' };
const times = (count: number, spec: SetSpec): SetSpec[] => Array.from({ length: count }, () => spec);
const ask = (request: Partial<TargetRequest> = {}): TargetRequest => {
  const { repsInReserve, targetRpe = repsInReserve === undefined ? 8 : undefined, ...rest } = request;
  return { exercise: BENCH, sets: 3, reps: 5, restSeconds: 120, ...rest, ...(targetRpe !== undefined && { targetRpe }), ...(repsInReserve !== undefined && { repsInReserve }) };
};
const codes = ({ flags }: TargetCandidate) => flags.map(({ code }) => code);
const missing = ({ candidate }: TargetCandidate) => (candidate.status === 'insufficient' ? candidate.missing.code : null);
const six = session('six', DAY, [{ load: lb(150), reps: 6, effort: 'hard' }]);

describe('targets from an estimate', () => {
  it('inverts Epley with the stated reserve, takes off for more sets and rounds down', () => {
    // 150 × (1 + 6/30) = 180. RPE 8 leaves 2 in reserve, so 5 reps count as 7:
    // 180 ÷ (1 + 7/30) = 145.9459. Two more sets take off 5%: 138.6486. Plates go in steps of 5: 135.
    const result = targetCandidate(input([six], NOW), ask(), { equipment: GYM });
    expect(result.candidate).toMatchObject({
      status: 'available',
      value: 135,
      display: { value: 135, text: '135 lb' },
      unit: 'lb',
      basis: 'total',
      methodVersion: 'target-epley-inverse-v2',
      sampleSize: 1,
      sourceIds: [{ ref: 'six/t1@1' }],
    });
    expect(result.steps.map(({ code }) => code)).toEqual(['estimate', 'reserve', 'extra_sets', 'increment']);
    const [estimate, reserve, sets, increment] = result.steps.map(({ load }) => load);
    expect(estimate).toBe(180);
    expect(reserve).toBeCloseTo(145.945946, 5);
    expect(sets).toBeCloseTo(138.648649, 5);
    expect(increment).toBe(135);
    expect(result.estimate).toMatchObject({ value: 180, display: '180 lb', localDate: DAY, ageDays: 6 });
    expect(result.scheme).toEqual({ sets: 3, reps: 5, restSeconds: 120, targetRpe: 8, repsInReserve: 2, boxHeight: null });
    expect(result.candidate.limitations.join(' ')).toMatch(/2 reps in reserve, Spark’s figure for RPE 8.*does not guarantee 3 sets of 5/);
  });

  it('gives the same answer for the reserve itself as for its effort cap', () => {
    const source = input([six], NOW);
    for (const [targetRpe, repsInReserve] of RPE_RESERVE) {
      if (targetRpe === 10) continue;
      const [byRpe, byReserve] = [ask({ targetRpe }), ask({ repsInReserve })].map((r) => targetCandidate(source, r, { equipment: GYM }).candidate.value);
      expect(byRpe, `RPE ${targetRpe}`).toBe(byReserve);
    }
  });

  it('takes off 2.5% for each further set and 10% at most', () => {
    const raw = (sets: number) => targetCandidate(input([six], NOW), ask({ sets }), { equipment: GYM }).steps.at(-2)!.load;
    const one = (180 * 30) / 37;
    expect(raw(1)).toBeCloseTo(one, 9);
    expect(raw(2)).toBeCloseTo(one * 0.975, 9);
    expect(raw(5)).toBeCloseTo(one * 0.9, 9);
    expect(raw(12)).toBeCloseTo(one * 0.9, 9);
  });

  it('rounds to kilogram plates, and names the load to pick up when the units differ', () => {
    // 100 kg × 5 → 116.6667. ÷ 37/30 = 94.5946. × 0.95 = 89.8649. Steps of 2.5: 87.5.
    const five = session('five', DAY, [{ load: kg(100), reps: 5, effort: 'hard' }]);
    const equipment = [PLATES_KG, ...GYM.slice(1)];
    expect(targetCandidate(input([five], { ...NOW, unit: 'kg' }), ask(), { equipment }).candidate).toMatchObject({ value: 87.5, unit: 'kg', display: { text: '87.5 kg' } });
    const inPounds = targetCandidate(input([five], NOW), ask(), { equipment });
    expect(inPounds.implementLoad).toEqual({ value: 87.5, unit: 'kg' });
    expect(inPounds.candidate.value).toBeCloseTo(192.904, 3);
    expect(inPounds.candidate.display!.text).toBe('192.9 lb (87.5 kg)');
  });

  it('follows a correction from 6 to 4 reps, and only from when it was made', () => {
    const fixed = corrected(session('six', DAY, [{ load: lb(150), reps: 6, target: 4, effort: 'hard' }]), 't1', { reps: 4 }, '2026-03-05T09:00:00.000Z');
    // 150 × 4 → 170. ÷ 37/30 = 137.8378. × 0.95 = 130.9459. Down to 130.
    expect(targetCandidate(input([fixed], NOW), ask(), { equipment: GYM }).candidate.value).toBe(130);
    expect(targetCandidate(input([fixed], { asOf: '2026-03-04T00:00:00.000Z' }), ask(), { equipment: GYM }).candidate.value).toBe(135);
  });

  it('leaves unrated sets out instead of taking them as hard', () => {
    const unrated = session('later', '2026-03-05', [{ load: lb(200), reps: 8 }]);
    const { candidate } = targetCandidate(input([six, unrated], NOW), ask(), { equipment: GYM });
    expect(candidate.value).toBe(135);
    expect(candidate.exclusions).toContainEqual(expect.objectContaining({ reason: 'effort_unknown' }));
  });

  it('is deterministic whatever the order of the input', () => {
    const records = [six, session('other', '2026-02-20', times(3, { load: lb(140), reps: 5, effort: 'hard' }))];
    const [a, b] = [records, records.toReversed()].map((r) => JSON.stringify(targetCandidate(input(r, NOW), ask(), { equipment: GYM })));
    expect(a).toBe(b);
  });
});

describe('caps', () => {
  it('goes 5% below a recent miss on similar work and asks for a review', () => {
    const three: SetSpec[] = [...times(2, { load: lb(135), reps: 5, effort: 'hard' }), { load: lb(135), reps: 4, target: 5, effort: 'maxed' }];
    const result = targetCandidate(input([six, session('miss', '2026-03-05', three)], NOW), ask(), { equipment: GYM });
    // The latest estimate is 157.5 (135 × 5): ÷ 37/30 × 0.95 = 121.32, already under 135 × 0.95.
    expect(result.candidate.value).toBe(120);
    expect(result.comparison).toMatchObject({ completedAll: false, sets: { planned: 3, completed: 2, missed: 1, unlogged: 0 }, restSeconds: 60, rest: 'longer' });
    expect(codes(result)).toContain('recent_miss');
    expect(result.needsReview).toBe(true);

    // An estimate that is still high does not outvote the miss: 135 × 0.95 = 128.25.
    const unrated = three.map(({ effort: _, ...spec }) => spec);
    const capped = targetCandidate(input([six, session('miss', '2026-03-05', unrated)], NOW), ask(), { equipment: GYM });
    expect(capped.candidate.value).toBe(125);
    expect(capped.steps.map(({ code }) => code)).toEqual(['estimate', 'reserve', 'extra_sets', 'miss_cap', 'increment']);
    expect(capped.candidate.sourceIds.map(({ ref }) => ref)).toEqual(['six/t1@1', 'miss/t3@1']);
  });

  it('never goes above a load that hurt, and says who to ask', () => {
    const sore = session('sore', '2026-03-05', times(3, { load: lb(120), reps: 5, flags: ['discomfort'] }));
    const result = targetCandidate(input([six, sore], NOW), ask(), { equipment: GYM });
    expect(result.candidate.value).toBe(120);
    expect(result.flags.find(({ code }) => code === 'discomfort')).toMatchObject({ severity: 'warning', sources: { length: 3 } });
    expect(result.needsReview).toBe(true);
  });

  it('proposes nothing for an attempt at a max', () => {
    const source = input([six], NOW);
    for (const request of [ask({ sets: 1, reps: 1, targetRpe: 10 }), ask({ sets: 1, reps: 1, targetRpe: 9.5 }), ask({ sets: 1, reps: 1, repsInReserve: 0 })]) {
      expect(missing(targetCandidate(source, request, { equipment: GYM }))).toBe('max_attempt');
    }
    // 180 ÷ (1 + 2/30) = 168.75, well under the estimate.
    expect(targetCandidate(source, ask({ sets: 1, reps: 1, targetRpe: 9 }), { equipment: GYM }).candidate.value).toBe(165);
  });
});

describe('fallback', () => {
  const db = (specs: SetSpec[], id = 'db', date = DAY) => session(id, date, specs.map((spec) => ({ exercise: DB_BENCH, ...spec })));
  const press = (request: Partial<TargetRequest> = {}) => ask({ exercise: DB_BENCH, reps: 10, ...request });
  const fifty: SetSpec = { load: lb(50, 'per-hand'), reps: 10, effort: 'hard' };

  it('carries forward the last completed load of a movement without estimates', () => {
    const result = targetCandidate(input([db(times(3, fifty))], NOW), press(), { equipment: GYM });
    expect(result.candidate).toMatchObject({ value: 50, basis: 'per-hand', methodVersion: 'target-carry-forward-v2', display: { text: '50 lb per hand' } });
    expect(result.candidate.limitations.join(' ')).toContain('Fallback');
    expect(result).toMatchObject({ estimate: null, comparison: { completedAll: true }, needsReview: false });
  });

  it('takes off for sets not shown and for effort above the cap', () => {
    const source = input([db(times(3, fifty))], NOW);
    // One more set than shown: 50 × 0.975 = 48.75, down to 45.
    expect(targetCandidate(source, press({ sets: 4 }), { equipment: GYM }).candidate.value).toBe(45);
    // Hard can leave 2 in reserve, so RPE 7 asks for less: 50 × 0.95 = 47.5.
    const easier = targetCandidate(source, press({ targetRpe: 7 }), { equipment: GYM });
    expect(easier.candidate.value).toBe(45);
    expect(codes(easier)).toContain('effort_above_target');
  });

  it('uses the load held for every set, not the top set', () => {
    const ramp = db([40, 45, 50].map((value) => ({ ...fifty, load: lb(value, 'per-hand') })));
    expect(targetCandidate(input([ramp], NOW), press(), { equipment: GYM }).candidate.value).toBe(40);
    expect(targetCandidate(input([ramp], NOW), press({ sets: 1 }), { equipment: GYM }).candidate.value).toBe(50);
  });

  it('steps down after a miss, further after a bad one', () => {
    const after = (reps: number) =>
      targetCandidate(input([db(times(3, fifty)), db([...times(2, { ...fifty, load: lb(60, 'per-hand') }), { load: lb(60, 'per-hand'), reps, target: 10 }], 'miss', '2026-03-05')], NOW), press(), { equipment: GYM });
    // 60 × 0.95 = 57 and 60 × 0.9 = 54.
    expect(after(9).steps.map(({ load }) => Math.round(load * 100) / 100)).toEqual([60, 57, 55]);
    expect(after(7).steps.map(({ load }) => Math.round(load * 100) / 100)).toEqual([60, 54, 50]);
    expect(codes(after(9))).toContain('recent_miss');
  });

  it('keeps unknown effort and missing logs unknown', () => {
    const result = targetCandidate(input([db([...times(2, { load: lb(50, 'per-hand'), reps: 10 }), { ...fifty, log: 'unlogged' }])], NOW), press({ sets: 2 }), { equipment: GYM });
    expect(result.candidate.value).toBe(50);
    expect(result.flags.map(({ code, severity }) => [code, severity])).toEqual([['effort_unknown', 'info'], ['unlogged_sets', 'info']]);
    expect(result.comparison!.sets).toEqual({ planned: 3, completed: 2, missed: 0, skipped: 0, unlogged: 1 });
  });

  it('flags shorter rest than last time', () => {
    expect(codes(targetCandidate(input([db(times(3, fifty))], NOW), press({ restSeconds: 45 }), { equipment: GYM }))).toEqual(['shorter_rest']);
  });

  it('covers barbell lifts without a qualifying set, and high reps', () => {
    const easy = session('easy', DAY, times(3, { load: lb(100), reps: 5, effort: 'easy' }));
    expect(targetCandidate(input([easy], NOW), ask(), { equipment: GYM }).candidate).toMatchObject({ value: 100, method: 'target-carry-forward' });
    const high = session('high', DAY, times(3, { load: lb(100), reps: 15, effort: 'hard' }));
    // 15 reps are beyond the estimate, which still caps the load: 180 ÷ (1 + 17/30) = 114.9.
    expect(targetCandidate(input([six, high], NOW), ask({ reps: 15 }), { equipment: GYM }).candidate).toMatchObject({ value: 100, method: 'target-carry-forward' });
  });
});

describe('stale evidence', () => {
  /** 42 and 43 days after the sets of `DAY`. */
  const DAY_42 = { asOf: '2026-04-13T18:00:00.000Z' };
  const DAY_43 = { asOf: '2026-04-14T18:00:00.000Z' };
  const stepCodes = ({ steps }: TargetCandidate) => steps.map(({ code }) => code);
  const loads = ({ steps }: TargetCandidate) => steps.map(({ load }) => Math.round(load * 100) / 100);
  const dumbbells = (specs: SetSpec[], date = DAY, id = 'db') => session(id, date, specs.map((spec) => ({ exercise: DB_BENCH, ...spec })));
  const press = (request: Partial<TargetRequest> = {}) => ask({ exercise: DB_BENCH, reps: 10, ...request });
  const sixty: SetSpec = { load: lb(60, 'per-hand'), reps: 10, effort: 'hard' };

  it('changes nothing up to 42 days', () => {
    const [fresh, last] = [NOW, DAY_42].map((when) => targetCandidate(input([six], when), ask(), { equipment: GYM }));
    expect(last!.estimate!.ageDays).toBe(42);
    expect(last!.steps).toEqual(fresh!.steps);
    expect(last!.candidate.value).toBe(135);
    expect(codes(last!)).not.toContain('stale_evidence');
    expect(targetCandidate(input([dumbbells(times(3, sixty))], DAY_42), press(), { equipment: GYM })).toMatchObject({ candidate: { value: 60 }, flags: [] });
  });

  it('takes 10% off an estimate from day 43, and still flags it', () => {
    // One set of 5 at RPE 8: 180 ÷ 37/30 = 145.9459. × 0.9 = 131.3514. Down to 130.
    const result = targetCandidate(input([six], DAY_43), ask({ sets: 1 }), { equipment: GYM });
    expect(stepCodes(result)).toEqual(['estimate', 'reserve', 'stale_evidence', 'increment']);
    expect(loads(result)).toEqual([180, 145.95, 131.35, 130]);
    expect(result.steps[2]).toMatchObject({ detail: '10% off because the evidence is 43 days old', display: '131.4 lb' });
    expect(result).toMatchObject({ needsReview: true, estimate: { value: 180, ageDays: 43 } });
    expect(codes(result)).toEqual(['stale_evidence']);
  });

  it('comes after the reduction for more sets', () => {
    // 145.9459 × 0.95 = 138.6486. × 0.9 = 124.7838. Down to 120.
    const result = targetCandidate(input([six], DAY_43), ask(), { equipment: GYM });
    expect(stepCodes(result)).toEqual(['estimate', 'reserve', 'extra_sets', 'stale_evidence', 'increment']);
    expect(loads(result)).toEqual([180, 145.95, 138.65, 124.78, 120]);
  });

  it('comes before a miss cap, which is not reduced again', () => {
    // The miss is recent but unrated, so the estimate is still the old one: 124.7838 before the cap.
    const after = (load: number) => {
      const miss = session('miss', '2026-04-10', [...times(2, { load: lb(load), reps: 5 }), { load: lb(load), reps: 4, target: 5 }]);
      return targetCandidate(input([six, miss], DAY_43), ask(), { equipment: GYM });
    };
    // 125 × 0.95 = 118.75 is lower and holds. 135 × 0.95 = 128.25 is not, so it changes nothing.
    expect(stepCodes(after(125))).toEqual(['estimate', 'reserve', 'extra_sets', 'stale_evidence', 'miss_cap', 'increment']);
    expect(loads(after(125)).slice(-3)).toEqual([124.78, 118.75, 115]);
    expect(stepCodes(after(135))).not.toContain('miss_cap');
    expect(after(135).candidate.value).toBe(120);
  });

  it('applies to a load carried forward, before the caps', () => {
    // 60 × 0.975 for a fourth set = 58.5. × 0.9 = 52.65. Down to 50.
    const result = targetCandidate(input([dumbbells(times(3, sixty))], DAY_43), press({ sets: 4 }), { equipment: GYM });
    expect(stepCodes(result)).toEqual(['last_completed', 'extra_sets', 'stale_evidence', 'increment']);
    expect(loads(result)).toEqual([60, 58.5, 52.65, 50]);
    expect(codes(result)).toEqual(['stale_evidence']);

    // 60 × 0.9 = 54, then no heavier than the 45 that hurt since.
    const sore = dumbbells(times(3, { ...sixty, load: lb(45, 'per-hand'), flags: ['discomfort'] }), '2026-04-10', 'sore');
    expect(loads(targetCandidate(input([dumbbells(times(3, sixty)), sore], DAY_43), press(), { equipment: GYM }))).toEqual([60, 54, 45, 45]);
  });

  it('comes on top of the miss step when the start is an old missed load', () => {
    // 60 × 0.95 = 57 is where a fresh miss starts. × 0.9 = 51.3. Down to 50.
    const missed = dumbbells([...times(2, sixty), { ...sixty, reps: 9, target: 10 }]);
    const result = targetCandidate(input([missed], DAY_43), press(), { equipment: GYM });
    expect(stepCodes(result)).toEqual(['last_missed', 'miss_cap', 'stale_evidence', 'increment']);
    expect(loads(result)).toEqual([60, 57, 51.3, 50]);
  });

  it('goes by the age of the evidence, not of the last session', () => {
    // The unrated sets are recent, but the estimate still comes from the old one.
    const unrated = session('unrated', '2026-04-10', times(3, { load: lb(140), reps: 5 }));
    expect(stepCodes(targetCandidate(input([six, unrated], DAY_43), ask(), { equipment: GYM }))).toContain('stale_evidence');
    const rated = session('rated', '2026-04-10', times(3, { load: lb(140), reps: 5, effort: 'hard' }));
    expect(stepCodes(targetCandidate(input([six, rated], DAY_43), ask(), { equipment: GYM }))).not.toContain('stale_evidence');
  });

  it('takes a share of everything moved in a bodyweight movement', () => {
    const pull = session('pull', DAY, times(3, { exercise: PULL_UP, load: lb(25, 'bodyweight'), reps: 6, effort: 'hard' }));
    const request = ask({ exercise: PULL_UP, reps: 6 });
    const bodyWeights = [{ weight: { value: 150, unit: 'lb' as const }, measuredAt: '2026-03-01T12:00:00.000Z' }];
    // 175 moved × 0.9 = 157.5, which is 7.5 over body weight. No 7.5 lb was ever added, so bodyweight alone.
    const known = targetCandidate(input([pull], { ...DAY_43, bodyWeights }), request, { equipment: GYM });
    expect(stepCodes(known)).toEqual(['last_completed', 'stale_evidence', 'increment']);
    expect(loads(known)).toEqual([25, 7.5, 0]);

    // Without a body weight there is no number, but the reason to ask stays.
    const unknown = targetCandidate(input([pull], DAY_43), request, { equipment: GYM });
    expect(missing(unknown)).toBe('body_weight_unavailable');
    expect(codes(unknown)).toEqual(['stale_evidence']);
    expect(targetCandidate(input([pull], DAY_42), request, { equipment: GYM }).candidate.value).toBe(25);
  });
});

describe('insufficient evidence', () => {
  it.each([
    ['no history', [], ask(), 'no_observations'],
    ['an unsupported movement with no similar work', [session('few', DAY, [{ exercise: DB_BENCH, load: lb(70, 'per-hand'), reps: 3 }])], ask({ exercise: DB_BENCH, reps: 12 }), 'unsupported_exercise'],
    ['a lift with no usable set', [session('far', DAY, [{ load: lb(100), reps: 20, effort: 'hard' }])], ask(), 'no_qualifying_sets'],
    ['only flagged sets', [session('sore', DAY, times(3, { exercise: DB_BENCH, load: lb(50, 'per-hand'), reps: 10, flags: ['discomfort'] }))], ask({ exercise: DB_BENCH, reps: 10 }), 'review_required'],
    ['a movement without a load', [], ask({ exercise: 'pull-apart.standing.band' }), 'unsupported_exercise'],
    ['an unknown movement', [], ask({ exercise: 'bench.flat.imaginary' }), 'unknown_exercise'],
  ])('returns no number for %s', (_, records, request, code) => {
    const result = targetCandidate(input(records, NOW), request, { equipment: [...GYM, { equipment: 'resistance-band' }] });
    expect(missing(result)).toBe(code);
    expect(result).toMatchObject({ candidate: { value: null, display: null }, steps: [], implementLoad: null });
    expect(result.candidate.status === 'insufficient' && result.candidate.missing.message.length).toBeGreaterThan(30);
  });

  it('explains equipment that cannot make a load', () => {
    const at = (equipment: EquipmentItem[]) => targetCandidate(input([six], NOW), ask(), { equipment });
    const others = GYM.slice(1);
    expect(missing(at(others))).toBe('equipment_unavailable');
    expect(missing(at(GYM.filter((item) => item.equipment !== 'rack')))).toBe('equipment_unavailable');
    expect(missing(at([{ equipment: 'barbell', loading: { type: 'steps', unit: 'lb', min: 200, max: 300, step: 5 } }, ...others]))).toBe('below_minimum');
  });

  it('uses only loads the athlete has used while increments are unknown', () => {
    expect(missing(targetCandidate(input([six], NOW), ask()))).toBe('increments_unknown');
    const lighter = session('light', '2026-02-01', [{ load: lb(132), reps: 5 }]);
    const result = targetCandidate(input([lighter, six], NOW), ask());
    expect(result.candidate.value).toBe(132);
    expect(codes(result)).toContain('increments_unknown');
  });
});

describe('bodyweight movements', () => {
  const pull = (reps: number) => session('pull', DAY, times(3, { exercise: PULL_UP, load: lb(10, 'bodyweight'), reps, target: 6, effort: 'hard' }));
  const request = ask({ exercise: PULL_UP, reps: 6 });
  const bodyWeights = [{ weight: { value: 150, unit: 'lb' as const }, measuredAt: '2026-03-01T12:00:00.000Z' }];

  it('carry the added load forward without needing or revealing body weight', () => {
    const [known, unknown] = [{ bodyWeights }, {}].map((extra) => targetCandidate(input([pull(6)], { ...NOW, ...extra }), request, { equipment: GYM }));
    expect(known!.candidate).toMatchObject({ value: 10, display: { text: 'Bodyweight + 10 lb' } });
    expect(unknown!.candidate).toEqual(known!.candidate);
  });

  it('need body weight to step down', () => {
    // 160 moved × 0.95 = 152, which is 2 over body weight. No 2 lb was ever added, so bodyweight alone.
    const known = targetCandidate(input([pull(5)], { ...NOW, bodyWeights }), request, { equipment: GYM });
    expect(known.steps.map(({ load }) => Math.round(load * 100) / 100)).toEqual([10, 2, 0]);
    expect(known.candidate.display!.text).toBe('Bodyweight');
    expect(missing(targetCandidate(input([pull(5)], NOW), request, { equipment: GYM }))).toBe('body_weight_unavailable');
  });
});

describe('bodyweight floor', () => {
  const DAY_43 = '2026-04-14T18:00:00.000Z';
  const bodyWeights = [{ weight: { value: 150, unit: 'lb' as const }, measuredAt: '2026-03-01T12:00:00.000Z' }];
  const pulls = (added: number, spec: SetSpec = {}, id = 'pull', date = DAY) => session(id, date, times(3, { exercise: PULL_UP, load: lb(added, 'bodyweight'), reps: 6, effort: 'hard', ...spec }));
  const target = (records: ReturnType<typeof pulls>[], options: { asOf?: string; bodyWeights?: typeof bodyWeights } = {}, request: Partial<TargetRequest> = {}) =>
    targetCandidate(input(records, { ...NOW, ...options }), ask({ exercise: PULL_UP, reps: 6, ...request }), { equipment: GYM });
  const working = ({ steps }: TargetCandidate) => steps.map(({ code, load }) => [code, Math.round(load * 100) / 100]);

  it('answers bodyweight for stale bodyweight reps, with or without a body weight', () => {
    // 150 × 0.9 = 135 is 15 below bodyweight, whatever the body weight is.
    const [known, unknown] = [{ asOf: DAY_43, bodyWeights }, { asOf: DAY_43 }].map((options) => target([pulls(0)], options));
    expect(known!.candidate).toMatchObject({ status: 'available', value: 0, display: { text: 'Bodyweight' } });
    expect(working(known!)).toEqual([['last_completed', 0], ['stale_evidence', 0], ['increment', 0]]);
    expect(known!.steps[1]!.detail).toBe('10% off because the evidence is 43 days old, but the load cannot go below bodyweight');
    expect(codes(known!)).toEqual(['stale_evidence', 'below_bodyweight']);
    expect(known!.flags[1]).toMatchObject({ severity: 'warning', message: expect.stringMatching(/could not be applied.*fewer reps per set, or use an assisted variant/) as string });
    expect(known!.needsReview).toBe(true);
    const { candidate, steps, flags } = known!;
    expect(unknown).toMatchObject({ candidate, steps, flags });
  });

  it('holds for more sets, effort and a miss too', () => {
    for (const options of [{ bodyWeights }, {}]) {
      const more = target([pulls(0)], options, { sets: 4 });
      expect(working(more)).toEqual([['last_completed', 0], ['extra_sets', 0], ['increment', 0]]);
      expect(codes(more)).toEqual(['below_bodyweight']);
      const easier = target([pulls(0)], options, { targetRpe: 7 });
      expect(working(easier)).toEqual([['last_completed', 0], ['effort', 0], ['increment', 0]]);
      expect(codes(easier)).toEqual(['below_bodyweight', 'effort_above_target']);
      const missed = target([pulls(0, { reps: 5, target: 6 })], options);
      expect(working(missed)).toEqual([['last_missed', 0], ['miss_cap', 0], ['increment', 0]]);
      expect(codes(missed)).toEqual(['recent_miss', 'below_bodyweight']);
    }
  });

  it('leaves a reduction that stays above bodyweight alone', () => {
    // 175 moved × 0.9 = 157.5: 7.5 added. 5 was used before, so 5.
    const result = target([pulls(5, {}, 'light', '2026-02-20'), pulls(25)], { asOf: DAY_43, bodyWeights });
    expect(working(result)).toEqual([['last_completed', 25], ['stale_evidence', 7.5], ['increment', 5]]);
    expect(codes(result)).not.toContain('below_bodyweight');
  });

  it('stops at bodyweight when a weighted movement would cross it', () => {
    // 160 moved × 0.975 = 156 for a fourth set, 6 added. × 0.9 = 140.4, 9.6 below bodyweight.
    const result = target([pulls(10)], { asOf: DAY_43, bodyWeights }, { sets: 4 });
    expect(working(result)).toEqual([['last_completed', 10], ['extra_sets', 6], ['stale_evidence', 0], ['increment', 0]]);
    expect(codes(result)).toEqual(['stale_evidence', 'below_bodyweight']);
    // How far 10 lb goes is a question of body weight.
    expect(missing(target([pulls(10)], { asOf: DAY_43 }))).toBe('body_weight_unavailable');
  });

  it('uses assistance the athlete has logged, and no more than that', () => {
    const assisted = (value: number) => pulls(value, {}, 'assisted', '2026-02-20');
    // 150 × 0.9 = 135, so 15 of help. 20 was used before.
    const enough = target([assisted(-20), pulls(0)], { asOf: DAY_43, bodyWeights });
    expect(working(enough)).toEqual([['last_completed', 0], ['stale_evidence', -15], ['increment', -20]]);
    expect(codes(enough)).not.toContain('below_bodyweight');
    const short = target([assisted(-10), pulls(0)], { asOf: DAY_43, bodyWeights });
    expect(working(short)).toEqual([['last_completed', 0], ['stale_evidence', -10], ['increment', -10]]);
    expect(short.steps[1]!.detail).toContain('cannot go below Bodyweight − 10 lb, the most assistance logged');
    expect(codes(short)).toContain('below_bodyweight');
    // Whether help is needed, and how much, depends on body weight once there is some to use.
    expect(missing(target([assisted(-20), pulls(0)], { asOf: DAY_43 }))).toBe('body_weight_unavailable');
  });
});

describe('evaluateWorkoutTargets', () => {
  const profile: PlanProfile = { equipment: GYM, availability: { sessionMinutes: 60, days: [] } };
  const plan = (sets: Partial<SetTarget>[], exercise = BENCH, change: Partial<Workout> = {}): Workout => ({
    schemaVersion: 1,
    id: 'w',
    name: 'Synthetic',
    equipment: EXERCISES_BY_ID.get(exercise)!.equipment,
    blocks: [
      {
        id: 'b',
        type: 'solo',
        rounds: sets.length,
        movements: [{ id: 'm', exercise, sets: sets.map((set, i) => ({ id: `t${i}`, exercise, reps: 5, restSeconds: 120, targetRpe: 8, energy: 'determined', ...set })) }],
      },
    ],
    ...change,
  });
  const check = (workout: Workout, records = [six], who: Partial<AthleteProfile> = profile) => evaluateWorkoutTargets(input(records, NOW), workout, who);
  const brief = (found: PlanDiagnostic[]) => found.map(({ path, severity, code }) => `${severity} ${code} ${path}`);
  const M = 'blocks[0].movements[0]';

  it('has nothing to say about a plan the evidence supports', () => {
    expect(check(plan(times(3, {}).map(() => ({ load: lb(135) }))))).toEqual([]);
  });

  it('points at loads the equipment cannot make and suggests the nearest below', () => {
    const [found] = check(plan([{ load: lb(132) }]));
    expect(found).toMatchObject({ path: `${M}.sets[0].load`, severity: 'error', code: 'load_not_feasible', suggestedLoad: lb(130) });
    expect(brief(check(plan([{ load: lb(40) }])))).toEqual([`error load_below_minimum ${M}.sets[0].load`]);
    // 60 kg as the screen shows it in pounds.
    expect(check(plan([{ load: lb(132.3) }]), [six], { equipment: [PLATES_KG, ...GYM.slice(1)] })).toEqual([]);
  });

  it('lets a weight the athlete has one of go to one hand only', () => {
    const bells = (loads: number[]): EquipmentItem => ({ equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads, singles: [55] } });
    const carry = (exercise: string, loads = [30, 55]) => {
      const set: SetTarget = { id: 's', exercise, load: { value: 55, unit: 'lb', basis: 'per-hand' }, distance: { value: 40, unit: 'yd' }, restSeconds: 60, energy: 'determined' };
      const workout: Workout = {
        schemaVersion: 1, id: 'w', name: 'Synthetic', equipment: ['kettlebell'],
        blocks: [{ id: 'b', type: 'solo', rounds: 1, movements: [{ id: 'm', exercise, sets: [set] }] }],
      };
      return check(workout, [six], { equipment: [bells(loads)] }).filter(({ severity }) => severity === 'error');
    };
    expect(carry('carry.suitcase.kettlebell')).toEqual([]);
    expect(carry('carry.farmer.kettlebell')).toMatchObject([{ code: 'load_not_feasible', suggestedLoad: { value: 30, basis: 'per-hand' } }]);
    expect(carry('carry.farmer.kettlebell', [55])).toMatchObject([{ code: 'equipment_unavailable', remediation: 'Choose a movement that uses one' }]);
  });

  describe('equipment in a circuit', () => {
    const KB = 'swing.two-hand.kettlebell';
    const SLAM = 'slam.overhead.medicine-ball';
    const JUMP = 'jump.box.bodyweight';
    const CURL = 'curl.standing.dumbbell';
    const RAISE = 'raise.lateral.dumbbell';
    const circuit = (moves: [string, Partial<SetTarget>][], transitionSeconds = 10): Workout => ({
      schemaVersion: 1, id: 'w', name: 'Synthetic', equipment: moves.flatMap(([id]) => EXERCISES_BY_ID.get(id)!.equipment),
      blocks: [{
        id: 'b', type: 'circuit', rounds: 2, transitionSeconds, roundRestSeconds: 90,
        movements: moves.map(([exercise, set], m) => ({
          id: `m${m}`, exercise,
          sets: [0, 1].map((r) => ({ id: `s${m}-${r}`, exercise, reps: 5, restSeconds: 0, energy: 'excited' as const, ...set })),
        })),
      }],
    });
    const hand = (value: number): Partial<SetTarget> => ({ load: { value, unit: 'lb', basis: 'per-hand' } });
    const about = (workout: Workout, equipment: EquipmentItem[], code: string) => check(workout, [six], { equipment }).filter((found) => found.code === code);
    const pair = (adjustable: boolean): EquipmentItem[] => [{ equipment: 'dumbbells', loading: { type: 'steps', unit: 'lb', min: 5, max: 50, step: 5, ...(adjustable && { adjustable }) } }];

    it('warns when a shared implement has to change weight without time for it', () => {
      const uneven = [[CURL, hand(25)], [RAISE, hand(10)]] as [string, Partial<SetTarget>][];
      expect(about(circuit(uneven), pair(true), 'equipment_change')).toMatchObject([{ severity: 'warning', path: 'blocks[0].movements[1].sets[0].load' }]);
      expect(about(circuit(uneven, 20), pair(true), 'equipment_change')).toEqual([]);
      expect(about(circuit([[CURL, hand(10)], [RAISE, hand(10)]]), pair(true), 'equipment_change')).toEqual([]);
      expect(about(circuit(uneven), pair(false), 'equipment_change')).toEqual([]);
      // Work on something else in between does not free the athlete's hands.
      const between = [uneven[0]!, [JUMP, {}], uneven[1]!] as [string, Partial<SetTarget>][];
      expect(about(circuit(between, 5), pair(true), 'equipment_change')).toHaveLength(1);
      const bells: EquipmentItem[] = [{ equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads: [15, 30] } }];
      expect(about(circuit([[KB, { load: lb(30) }], ['press.single-arm.kettlebell', { load: lb(15) }]]), bells, 'equipment_change')).toEqual([]);
      const bar = [['row.bent-over.barbell', { load: lb(95) }], ['press.overhead.barbell', { load: lb(65) }]] as [string, Partial<SetTarget>][];
      expect(about(circuit(bar, 45), GYM, 'equipment_change')).toHaveLength(1);
    });

    it('asks which balls can be slammed, then holds the plan to the answer', () => {
      const balls = (slamRated?: number[]): EquipmentItem[] => [{ equipment: 'medicine-ball', loading: { type: 'fixed', unit: 'lb', loads: [10, 25], ...(slamRated && { slamRated }) } }];
      const slams = circuit([[SLAM, { load: lb(25) }], [JUMP, {}]]);
      expect(about(slams, balls(), 'slam_rating_unknown')).toHaveLength(1);
      expect(about(slams, balls([10]), 'slam_rating_unknown')).toEqual([]);
      expect(about(slams, balls([10]), 'load_not_feasible')).toMatchObject([{ suggestedLoad: lb(10) }, { suggestedLoad: lb(10) }]);
      // Also when the plan leaves the weight to the athlete.
      const FLOOR = 'push-up.standard.bodyweight';
      const timed = circuit([[SLAM, { reps: undefined, durationSeconds: 20 }], [FLOOR, {}]]);
      for (const workout of [circuit([[SLAM, { load: lb(25) }], [FLOOR, {}]]), timed]) {
        expect(about(workout, balls([]), 'equipment_unavailable')).toMatchObject([{ severity: 'error', remediation: 'Choose a throw instead' }]);
        expect(about(workout, balls([10]), 'equipment_unavailable')).toEqual([]);
      }
      const bells = (singles: number[]): EquipmentItem[] => [{ equipment: 'kettlebell', loading: { type: 'fixed', unit: 'lb', loads: [15, 30], singles } }];
      const cleans = circuit([['clean.double.kettlebell', {}], [FLOOR, {}]]);
      expect(about(cleans, bells([15, 30]), 'equipment_unavailable')).toMatchObject([{ severity: 'error', remediation: 'Choose a movement that uses one' }]);
      expect(about(cleans, bells([30]), 'equipment_unavailable')).toEqual([]);
      expect(about(slams, balls([25]), 'load_not_feasible')).toEqual([]);
      expect(about(circuit([['throw.scoop.medicine-ball', { load: lb(25) }], [JUMP, {}]]), balls([10]), 'load_not_feasible')).toEqual([]);
    });

    it('checks box heights and repeats what the athlete noted', () => {
      const box: EquipmentItem[] = [{ equipment: 'box', heights: { unit: 'in', values: [12, 18] }, note: 'Synthetic: garage only.' }];
      const jumps = (value?: number) => circuit([[JUMP, value === undefined ? {} : { boxHeight: { value, unit: 'in' } }], ['push-up.standard.bodyweight', {}]]);
      expect(about(jumps(16), box, 'height_not_available')[0]).toMatchObject({ severity: 'error', remediation: 'Use the 12 in box' });
      expect(about(jumps(12), box, 'height_not_available')).toEqual([]);
      expect(about(jumps(), box, 'box_height_unspecified')).toHaveLength(1);
      expect(about(jumps(12), box, 'equipment_note')).toMatchObject([{ message: 'The athlete noted about the box: Synthetic: garage only' }]);
    });
  });

  it('names missing equipment and unknown increments once per movement', () => {
    const workout = plan([{ load: lb(100) }, { load: lb(100) }]);
    expect(brief(check(workout, [six], { equipment: GYM.slice(1) }))).toEqual([`error equipment_unavailable ${M}.exercise`]);
    expect(brief(check(workout, [six], {}))).toEqual([`info increments_unknown ${M}.exercise`]);
  });

  it('weighs a load against the evidence: a warning over 5%, an error over 15%', () => {
    // One set of 5 at RPE 8 supports 145.9.
    expect(check(plan([{ load: lb(150) }]))).toEqual([]);
    expect(check(plan([{ load: lb(155) }]))).toMatchObject([{ severity: 'warning', code: 'load_above_evidence', suggestedLoad: lb(145) }]);
    expect(check(plan([{ load: lb(170) }]))).toMatchObject([{ severity: 'error', code: 'load_above_evidence', path: `${M}.sets[0].load` }]);
  });

  it('weighs a load against stale evidence once reduced', () => {
    // 145.9459 × 0.9 = 131.3514 on day 43, so 140 is 6.6% above and 155 is 18% above.
    const later = (load: number) => evaluateWorkoutTargets(input([six], { asOf: '2026-04-14T18:00:00.000Z' }), plan([{ load: lb(load) }]), profile);
    expect(brief(later(135))).toEqual([`warning stale_evidence ${M}`]);
    expect(later(140)).toMatchObject([{ code: 'stale_evidence' }, { severity: 'warning', code: 'load_above_evidence', suggestedLoad: lb(130) }]);
    expect(later(155)).toMatchObject([{ code: 'stale_evidence' }, { severity: 'error', code: 'load_above_evidence', suggestedLoad: lb(130) }]);
  });

  it('checks energy against the effort cap, and singles', () => {
    expect(brief(check(plan([{ energy: 'ignition', targetRpe: 10 }])))).toEqual([`warning effort_above_energy ${M}.sets[0].targetRpe`]);
    expect(brief(check(plan([{ energy: 'chill', targetRpe: 9 }])))).toEqual([`warning effort_above_energy ${M}.sets[0].targetRpe`]);
    expect(brief(check(plan([{ energy: 'ignition', targetRpe: 6 }])))).toEqual([`info effort_below_energy ${M}.sets[0].energy`]);
    const { targetRpe: _, ...uncapped } = plan([{ energy: 'ignition' }]).blocks[0]!.movements[0]!.sets[0]!;
    const workout = plan([{}]);
    workout.blocks[0]!.movements[0]!.sets[0] = uncapped;
    expect(brief(check(workout))).toEqual([`warning energy_without_cap ${M}.sets[0].targetRpe`]);
    expect(brief(check(plan([{ reps: 1, targetRpe: 9.5, energy: 'ember' }])))).toEqual([`warning max_attempt ${M}.sets[0].targetRpe`]);
  });

  it('asks for rest between heavy sets, counting the work in between', () => {
    expect(brief(check(plan([{ load: lb(135), restSeconds: 0 }, { load: lb(135), restSeconds: 60 }, { load: lb(135), restSeconds: 0 }])))).toEqual([
      `warning missing_rest ${M}.sets[0].restSeconds`,
      `warning short_rest ${M}.sets[1].restSeconds`,
    ]);
    const strength = fixtures.buildStrengthWorkout();
    expect(check(strength).filter(({ code }) => code.endsWith('_rest'))).toEqual([]);
  });

  it('compares the longer of the stated and derived time with the usual session', () => {
    const long = (change: Partial<Workout>) => check(plan([{ load: lb(135) }], BENCH, change), [six], { ...profile, availability: { sessionMinutes: 30, days: [] } });
    expect(long({})).toEqual([]);
    expect(long({ estimatedMinutes: 45 })).toMatchObject([{ path: 'estimatedMinutes', severity: 'warning', code: 'duration_over_availability' }]);
    // 20 sets × (15 s + 120 s), without the last rest: 43 minutes, whatever the plan claims.
    const sets = Array.from({ length: 20 }, () => ({ load: lb(125) }));
    expect(check(plan(sets, BENCH, { estimatedMinutes: 20 }), [six], { ...profile, availability: { sessionMinutes: 30, days: [] } })[0]).toMatchObject({
      code: 'duration_over_availability',
      message: expect.stringContaining('about 43 minutes') as string,
    });
  });

  it('repeats misses and discomfort once per movement', () => {
    const rough = session('rough', '2026-03-05', [...times(2, { load: lb(120), reps: 5, flags: ['discomfort'] }), { load: lb(120), reps: 3, target: 5 }]);
    expect(brief(check(plan([{ load: lb(100) }, { load: lb(100) }]), [six, rough]))).toEqual([`warning recent_miss ${M}`, `warning discomfort ${M}`]);
  });

  it('explains missing evidence as information', () => {
    expect(brief(check(plan([{ load: lb(135) }], SQUAT)))).toEqual([`info insufficient_evidence ${M}`]);
    const db = session('db', DAY, times(1, { exercise: DB_BENCH, load: lb(50, 'per-hand'), reps: 5, effort: 'hard' }));
    expect(brief(check(plan([{ load: lb(70, 'per-hand') }], DB_BENCH), [db]))).toEqual([`info estimate_unsupported ${M}`, `warning load_above_evidence ${M}.sets[0].load`]);
  });

  it('warns once when bodyweight is still more than the evidence supports', () => {
    const pull = session('pull', DAY, times(2, { exercise: PULL_UP, load: lb(0, 'bodyweight'), reps: 5, effort: 'hard' }));
    // One more set than shown: 2.5% off bodyweight is no load.
    const found = check(plan(times(3, {}).map(() => ({ load: lb(0, 'bodyweight') })), PULL_UP), [pull]);
    expect(brief(found)).toEqual([`warning below_bodyweight ${M}`, `info estimate_unsupported ${M}`]);
    expect(found[0]!.remediation).toBe('Lower the reps per set, or choose an assisted variant');
  });

  it('says that body weight is not available instead of guessing', () => {
    const pull = session('pull', DAY, [{ exercise: PULL_UP, load: lb(10, 'bodyweight'), reps: 5, effort: 'hard' }]);
    const workout = plan([{ load: lb(45, 'bodyweight') }], PULL_UP);
    expect(brief(check(workout, [pull]))).toEqual([`info estimate_unsupported ${M}`, `info body_weight_unavailable ${M}`]);
    // 35 more on 160 moved is 22%.
    const bodyWeights = [{ weight: { value: 150, unit: 'lb' as const }, measuredAt: '2026-03-01T12:00:00.000Z' }];
    expect(brief(evaluateWorkoutTargets(input([pull], { ...NOW, bodyWeights }), workout, profile))).toContain(`warning load_above_evidence ${M}.sets[0].load`);
  });
});

describe('work on a box', () => {
  const STEP_UP = 'step-up.box.dumbbell';
  const inches = (value: number) => ({ value, unit: 'in' as const });
  const hand = (value: number) => ({ value, unit: 'lb' as const, basis: 'per-hand' as const });
  const gym: EquipmentItem[] = [DUMBBELLS, { equipment: 'box', heights: { unit: 'in', values: [20, 30] } }];
  const at = (records: ReturnType<typeof session>[], boxHeight?: TargetRequest['boxHeight']) =>
    targetCandidate(input(records, NOW), ask({ exercise: STEP_UP, ...(boxHeight && { boxHeight }) }), { equipment: gym });
  const low = session('low', DAY, times(3, { exercise: STEP_UP, load: hand(40), box: 20 }));

  it('takes evidence from the same height only', () => {
    expect(at([low], inches(20))).toMatchObject({ candidate: { value: 40 }, scheme: { boxHeight: inches(20) } });
    expect(at([low], { value: 50.8, unit: 'cm' }).candidate.value).toBe(40);
    const high = at([low], inches(30));
    expect(high).toMatchObject({ candidate: { value: null, missing: { code: 'no_observations' } }, comparison: null });
    expect(high.candidate.status === 'insufficient' && high.candidate.missing.message).toContain('a load from another height does not carry over');
    // Not naming a height does not mix them either.
    expect(missing(at([low]))).toBe('no_observations');
  });

  it('goes by the box used, and never guesses an unknown one', () => {
    const swapped = session('swapped', DAY, times(3, { exercise: STEP_UP, load: hand(40), box: 30, usedBox: 20 }));
    expect(missing(at([swapped], inches(30)))).toBe('no_observations');
    expect(at([swapped], inches(20))).toMatchObject({ candidate: { value: 40 }, comparison: { sets: { planned: 3, completed: 3, unlogged: 0 } } });
    const unknown = session('unknown', DAY, times(3, { exercise: STEP_UP, load: hand(40), box: 30, usedBox: null }));
    expect([20, 30].map((height) => missing(at([unknown], inches(height))))).toEqual(['no_observations', 'no_observations']);
  });

  it('still warns about discomfort on another height', () => {
    const sore = session('sore', DAY, times(3, { exercise: STEP_UP, load: hand(40), box: 20, flags: ['discomfort'] }));
    expect(codes(at([sore], inches(30)))).toContain('discomfort');
  });
});
