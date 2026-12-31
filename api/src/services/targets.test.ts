import { fixtures } from '@spark/domain';
import type { EquipmentItem, PhaseDraft, TargetRequest } from '@spark/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TenantStore } from '../store/tenantStore';
import { evaluatePhase, evaluateWorkoutChanges, MAX_DIAGNOSTICS } from './evaluation';
import { logBodyMetric } from './metrics';
import { getPhase } from './plan';
import { updateProfile, type ProfileInput } from './profile';
import { completeSession, correctSetResult, logSetResult, observationRecord, sessionRecord } from './sessions';
import { PRIVATE_BODY_WEIGHT } from './sessionReads';
import { getTargetCandidates, MAX_EXCLUSIONS } from './targets';
import { at, createWorld, draftOf, MONDAY, op, publish, start } from './testing';

const EQUIPMENT: EquipmentItem[] = [
  { equipment: 'barbell', loading: { type: 'plates', unit: 'lb', bar: 45, plates: [45, 25, 10, 5, 2.5].map((weight) => ({ weight, pairs: 2 })) } },
  { equipment: 'dumbbells', loading: { type: 'steps', unit: 'lb', min: 5, max: 75, step: 5 } },
  ...(['rack', 'bench', 'pull-up-bar'] as const).map((equipment) => ({ equipment })),
];
const bench: TargetRequest = { exercise: 'bench.flat.barbell', sets: 3, reps: 5, restSeconds: 120, targetRpe: 8 };
const pullUp: TargetRequest = { exercise: 'pull-up.strict.bodyweight', sets: 1, reps: 5, restSeconds: 90, targetRpe: 8 };
const monday = at(MONDAY);
const later = new Date('2026-01-13T15:00:00.000Z');
const coach = at(later.toISOString(), 'coach');

let world: Awaited<ReturnType<typeof createWorld>>;
let a: TenantStore;
let b: TenantStore;
beforeEach(async () => {
  world = await createWorld();
  ({ a, b } = world);
  const { timeZone, preferredUnit } = fixtures.ATHLETE_AURORA.profile;
  const profile: ProfileInput = { schemaVersion: 1, timeZone, preferredUnit, equipment: EQUIPMENT, availability: { sessionMinutes: 45, days: [] } };
  await updateProfile(a, op(1, profile), monday.now);
  await publish(a);
});

/** Bench on 12 January: one hard set of 150 × 6. */
async function trainBench() {
  await start(a);
  const actual = { load: { value: 150, unit: 'lb', basis: 'total' }, reps: 6, effort: 'hard' } as const;
  await logSetResult(a, 'session-1', 'bench-1', op(0, { actual }), monday);
}
const target = async (store: TenantStore, request: TargetRequest, options = {}) =>
  (await getTargetCandidates(store, { requests: [request] }, later, options)).candidates[0]!;
const snapshot = async () => JSON.stringify([(await a.exportAll()).records, (await b.exportAll()).records]);

describe('getTargetCandidates', () => {
  it('follows a correction, keeps to the athlete’s plates, and stays within one tenant', async () => {
    await trainBench();
    // 180 ÷ 37/30 × 0.95 = 138.6, then 170 ÷ 37/30 × 0.95 = 130.9. The set of 4 also missed its five at 150: at most 142.5.
    expect((await target(a, bench)).candidate).toMatchObject({ status: 'available', value: 135, unit: 'lb' });
    await correctSetResult(a, 'session-1', 'bench-1', op(1, { actual: { reps: 4 } }), monday);
    const corrected = await target(a, bench);
    expect(corrected.candidate).toMatchObject({ value: 130, sourceIds: [{ ref: 'session-1/bench-1@2' }] });
    expect(corrected.flags.map(({ code }) => code)).toContain('recent_miss');
    expect((await target(b, bench)).candidate).toMatchObject({ status: 'insufficient', unit: 'kg', missing: { code: 'no_observations' } });
  });

  it('bounds the exclusions of a long history for every transport', async () => {
    for (const { session, results } of fixtures.buildLiftHistory({ sessions: 10, effort: 'easy', startLoad: 100, increment: 0 })) {
      await a.withIdempotency(`seed-${session.id}`, {}, (tx) => {
        tx.append(sessionRecord(session));
        results.forEach((result) => tx.append(observationRecord(result)));
        return null;
      });
    }
    // 30 sets were rated too easy to estimate from.
    const { candidate } = await target(a, bench);
    expect(candidate).toMatchObject({ value: 100, method: 'target-carry-forward', exclusionsOmitted: 10 });
    expect(candidate.exclusions).toHaveLength(MAX_EXCLUSIONS);
  });

  it('never tells a caller without the sensitive permission whether a body weight exists', async () => {
    await publish(a, { ...draftOf(), schedule: draftOf().schedule.map((day) => (day.id === 'day-4' ? { ...day, workoutId: 'workout-athletic' } : day)) }, 1);
    await start(a);
    const load = { value: 10, unit: 'lb', basis: 'bodyweight' } as const;
    await logSetResult(a, 'session-1', 'pullup-1', op(0, { actual: { load, reps: 4, effort: 'maxed' } }), monday);
    await completeSession(a, 'session-1', op(1, {}), monday);

    // The miss calls for a lighter load, which depends on body weight.
    const before = await target(a, pullUp);
    expect(before.candidate).toMatchObject({ status: 'insufficient', missing: { code: 'body_weight_unavailable' } });
    expect(before.candidate.limitations).toContain(PRIVATE_BODY_WEIGHT);
    const heavy = draftOf();
    heavy.workouts[0]!.blocks[1]!.movements[1]!.sets[0]!.load = { ...load, value: 90 };
    const evaluated = await evaluatePhase(a, { payload: heavy }, coach);
    expect(evaluated.diagnostics!.map(({ code }) => code)).toContain('body_weight_unavailable');

    const payload = { id: 'weight-1', kind: 'body-weight', value: 150, unit: 'lb', observedOn: '2026-01-10' } as const;
    await logBodyMetric(a, op(0, payload), monday);
    expect(await target(a, pullUp)).toEqual(before);
    expect(await evaluatePhase(a, { payload: heavy }, coach)).toEqual(evaluated);

    // 160 × 0.95 = 152: bodyweight alone, as no 2 lb was ever used.
    expect((await target(a, pullUp, { sensitive: true })).candidate).toMatchObject({ status: 'available', value: 0 });
    const own = await evaluatePhase(a, { payload: heavy }, coach, { sensitive: true });
    expect(own.diagnostics).toContainEqual(expect.objectContaining({ path: 'workouts[0].blocks[1].movements[1].sets[0].load', code: 'load_above_evidence' }));
  });
});

describe('dry-run diagnostics', () => {
  const heavier = (draft: PhaseDraft = draftOf()) => {
    const [first, second] = draft.workouts[1]!.blocks[1]!.movements[0]!.sets;
    first!.load = { value: 101, unit: 'lb', basis: 'total' };
    second!.load = { value: 200, unit: 'lb', basis: 'total' };
    return draft;
  };

  it('check a draft against history, equipment and time, and change nothing at all', async () => {
    await trainBench();
    const before = await snapshot();
    const count = world.writes.length;
    const phase = await evaluatePhase(a, { payload: heavier() }, coach);
    const changes = [{ occurrenceId: 'day-6', workout: { ...heavier().workouts[1]!, id: 'workout-new' } }];
    const change = await evaluateWorkoutChanges(a, 'phase-1', { payload: { changes } }, coach);
    await getTargetCandidates(a, { requests: [bench] }, later);
    expect(await snapshot()).toBe(before);
    expect(world.writes).toHaveLength(count);

    const bar = 'blocks[1].movements[0].sets';
    for (const [{ valid, diagnostics }, prefix] of [[phase, 'workouts[1]'], [change, 'payload.changes[0].workout']] as const) {
      // Publishing has its own rules, so `valid` stays true.
      expect(valid).toBe(true);
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: `${prefix}.${bar}[0].load`, severity: 'error', code: 'load_not_feasible' }),
          expect.objectContaining({ path: `${prefix}.${bar}[1].load`, severity: 'error', code: 'load_above_evidence' }),
          expect.objectContaining({ path: `${prefix}.estimatedMinutes`, severity: 'warning', code: 'duration_over_availability' }),
          expect.objectContaining({ path: `${prefix}.blocks[0].movements[0]`, severity: 'info', code: 'insufficient_evidence' }),
        ]),
      );
      expect(diagnostics!.every(({ remediation }) => remediation.length > 0)).toBe(true);
      const ranks = diagnostics!.map(({ severity }) => ['error', 'warning', 'info'].indexOf(severity));
      expect(ranks).toEqual(ranks.toSorted());
    }
    expect((await getPhase(a, 'phase-1')).revision).toBe(1);
  });

  it('leave out workouts that can no longer change', async () => {
    const wednesday = at('2026-01-15T15:00:00.000Z', 'coach');
    const { diagnostics } = await evaluatePhase(a, { payload: draftOf() }, wednesday);
    expect(diagnostics!.length).toBeGreaterThan(0);
    // Every athletic day has passed.
    expect(diagnostics!.filter(({ path }) => path.startsWith('workouts[0]'))).toEqual([]);
  });

  it('are absent when the draft or change is too broken to check', async () => {
    const [occurrenceId, workout] = ['day-9', draftOf().workouts[1]!];
    expect(await evaluateWorkoutChanges(a, 'phase-1', { payload: { changes: [{ occurrenceId, workout }] } }, coach)).toMatchObject({ valid: false, diagnostics: null });
    expect(await evaluatePhase(a, { payload: {} }, coach)).toMatchObject({ valid: false, diagnostics: null });
  });

  it('keep the most severe when there are too many', async () => {
    const draft = draftOf();
    const squat = draft.workouts[1]!.blocks[0]!;
    const [set] = squat.movements[0]!.sets.slice(1);
    squat.rounds = 50;
    const many = (prefix: string) => ({
      ...structuredClone(squat),
      id: `block-${prefix}`,
      movements: [{ id: `move-${prefix}`, exercise: 'squat.back.barbell', sets: Array.from({ length: 50 }, (_, i) => ({ ...set!, id: `${prefix}-${i}`, load: { value: 151, unit: 'lb', basis: 'total' } })) }],
    });
    draft.workouts[1] = { ...draft.workouts[1]!, blocks: ['p', 'q', 'r', 's', 't'].map(many) as (typeof squat)[] };
    draft.benchmarks = [];
    const { diagnostics, diagnosticsOmitted } = await evaluatePhase(a, { payload: draft }, coach);
    expect(diagnostics).toHaveLength(MAX_DIAGNOSTICS);
    expect(diagnostics!.every(({ severity }) => severity === 'error')).toBe(true);
    expect(diagnosticsOmitted).toBeGreaterThanOrEqual(50);
  });
});
