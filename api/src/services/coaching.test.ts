import type { Workout } from '@spark/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import type { TenantStore } from '../store/tenantStore';
import { getAthleteContext, getCoachingBrief, loadProgressQuery } from './coaching';
import { evaluateWorkoutChanges } from './evaluation';
import { getPhase, rescheduleWorkout, updateWorkouts } from './plan';
import { updateProfile, type ProfileInput } from './profile';
import { completeSession, correctSetResult, logSetResult, skipSet } from './sessions';
import { at, BEFORE, createWorld, draftOf, MONDAY, op, publish, start } from './testing';

let a: TenantStore;
let b: TenantStore;
let writes: number[];
beforeEach(async () => {
  ({ a, b, writes } = await createWorld());
});
const monday = new Date(MONDAY);
const codes = (brief: { flags: { code: string }[] }) => brief.flags.map(({ code }) => code);

describe('getAthleteContext', () => {
  it('names empty fields, and withholds private ones without saying whether they are filled in', async () => {
    const profile = { schemaVersion: 1, timeZone: 'America/Chicago', preferredUnit: 'lb', goals: 'Synthetic goal' } as const;
    await updateProfile(a, op(1, profile), monday, { sensitive: true });
    const partial = await getAthleteContext(a, monday);
    expect(partial).toMatchObject({ today: '2026-01-12', withheld: ['goals', 'restrictions', 'preferences', 'background', 'birthYear', 'height', 'strengthSex'] });
    expect(partial.missing).toEqual(['preferredLengthUnit', 'equipment', 'availability']);
    expect(partial).not.toHaveProperty('bodyWeight');
    expect(JSON.stringify(partial)).not.toContain('Synthetic goal');
    const full = await getAthleteContext(a, monday, { sensitive: true });
    expect(full).toMatchObject({ profile: { goals: 'Synthetic goal' }, withheld: [], bodyWeight: null });
    expect(full.missing).toEqual(['preferredLengthUnit', 'equipment', 'availability', 'restrictions', 'preferences', 'background', 'birthYear', 'height', 'strengthSex']);
    // Those three are the athlete's to leave out, so the brief does not warn about them.
    const { flags } = await getCoachingBrief(a, monday, { sensitive: true });
    expect(flags.find(({ code }) => code === 'profile_incomplete')!.message).toBe(
      'Not in the profile: preferredLengthUnit, equipment, availability, restrictions, preferences, background',
    );
  });
});

describe('getCoachingBrief', () => {
  it('lists what differed, what was flagged and what is unknown', async () => {
    await publish(a);
    await start(a);
    const ctx = at(MONDAY);
    await logSetResult(a, 'session-1', 'bench-1', op(0, {}), ctx);
    await correctSetResult(a, 'session-1', 'bench-1', op(1, { actual: { reps: 4 } }), ctx);
    // On target, but it hurt: not an exception, and still worth asking about.
    await logSetResult(a, 'session-1', 'squat-2', op(0, { actual: { effort: 'solid', flags: ['discomfort'] } }), ctx);
    await skipSet(a, 'session-1', 'row-1', op(0, {}), ctx);
    expect(codes(await getCoachingBrief(a, monday))).toContain('unfinished_session');
    await completeSession(a, 'session-1', op(1, {}), ctx);

    const brief = await getCoachingBrief(a, monday);
    expect(brief.recentSessions).toHaveLength(1);
    expect(brief.recentSessions[0]).toMatchObject({
      performedSets: 2,
      skippedSets: 1,
      unratedSets: 1,
      exceptions: [
        { targetId: 'bench-1', effort: null, differences: [{ kind: 'reps', planned: 5, actual: 4 }] },
        { targetId: 'row-1', status: 'skipped' },
      ],
      flagged: [{ targetId: 'squat-2', effort: 'solid', differences: [] }],
    });
    expect(brief.recentSessions[0]!.unloggedSets).toBeGreaterThan(0);
    expect(codes(brief)).toEqual(expect.arrayContaining(['unlogged_sets', 'effort_unrated', 'discomfort_reported', 'missed_workouts', 'phase_ending']));
    expect(brief.schedule.find(({ occurrenceId }) => occurrenceId === 'day-1')?.status).toBe('missed');
    expect((await getCoachingBrief(b, monday)).recentSessions).toEqual([]);
  });

  it('asks for the loads of equipment that comes in weights', async () => {
    const equipment = [{ equipment: 'rack' }, { equipment: 'kettlebell' }, { equipment: 'dumbbells', loading: { type: 'fixed', unit: 'lb', loads: [20] } }];
    const profile = { schemaVersion: 1, timeZone: 'America/Chicago', preferredUnit: 'lb', equipment } as ProfileInput;
    await updateProfile(a, op(1, profile), monday);
    const { flags, profile: shown } = await getCoachingBrief(a, monday);
    expect(shown?.equipment).toEqual(equipment);
    expect(flags.find(({ code }) => code === 'increments_unknown')?.message).toBe('No available loads recorded for: kettlebell');
    expect(codes(await getCoachingBrief(b, monday))).not.toContain('increments_unknown');
  });

  it('picks the phase that covers today and reports overlaps and gaps', async () => {
    await publish(a);
    await publish(a, draftOf(undefined, { id: 'phase-2', name: 'Second' }));
    const during = await getCoachingBrief(a, monday);
    expect(during.activePhase).toMatchObject({ id: 'phase-1', week: 2, endDate: '2026-01-18', workoutCount: 6 });
    expect(codes(during)).toContain('overlapping_phases');
    const later = await getCoachingBrief(a, new Date('2026-03-01T18:00:00.000Z'));
    expect(later.activePhase).toBeNull();
    expect(later.phases.map(({ state }) => state)).toEqual(['past', 'past']);
    expect(codes(later)).toEqual(expect.arrayContaining(['no_active_phase', 'no_recent_session']));
  });
});

describe('evaluateWorkoutChanges', () => {
  const change = (id: string, occurrenceId = 'day-6'): { changes: { occurrenceId: string; workout: Workout }[] } => {
    const workout = { ...structuredClone(draftOf().workouts[1]!), id };
    workout.blocks[0]!.movements[0]!.sets[3]!.reps = 2;
    return { changes: [{ occurrenceId, workout }] };
  };

  it('answers as the update would, and writes nothing', async () => {
    await publish(a);
    await rescheduleWorkout(a, { phaseId: 'phase-1', occurrenceId: 'day-6' }, op(1, { toDate: '2026-01-17' }), at(MONDAY));
    const before = await getPhase(a, 'phase-1');
    const count = writes.length;
    const evaluate = (payload: ReturnType<typeof change>, expectedRevision?: number) =>
      evaluateWorkoutChanges(a, 'phase-1', { expectedRevision, payload }, at(MONDAY, 'coach'));

    const good = await evaluate(change('lighter'), 2);
    expect(good).toMatchObject({ valid: true, currentRevision: 2, summary: { updated: [{ id: 'day-6', date: '2026-01-17' }], unchanged: 5 } });
    expect(await evaluate(change('lighter'), 1)).toMatchObject({ valid: false, issues: expect.arrayContaining([expect.objectContaining({ code: 'stale_revision' })]) as unknown[] });
    expect(await evaluate(change('lighter', 'day-9'))).toMatchObject({ valid: false, summary: null, issues: [{ code: 'unknown_occurrence' }] });
    expect(await evaluate(change('workout-strength', 'day-1'))).toMatchObject({ valid: false, issues: [{ code: 'past_date' }] });
    expect(writes).toHaveLength(count);
    expect(await getPhase(a, 'phase-1')).toEqual(before);

    const { issues } = await updateWorkouts(a, 'phase-1', op(2, change('lighter')), at(MONDAY, 'coach'));
    expect(good.issues).toEqual(issues);
  });

  it('answers not found for a phase the athlete does not have', async () => {
    await publish(a);
    await expect(evaluateWorkoutChanges(b, 'phase-1', { payload: change('x') }, BEFORE)).rejects.toMatchObject({ code: 'not_found' });
  });
});

it('loadProgressQuery returns the schedule of every phase', async () => {
  await publish(a);
  const query = await loadProgressQuery(a);
  expect(query).toMatchObject({ timeZone: 'America/Chicago', phases: [{ id: 'phase-1' }] });
  expect(query.phases![0]!.schedule).toHaveLength(6);
});
