import { addDays, daysBetween, fixtures, localDateInZone } from '@spark/domain';
import type { Phase, SessionRecord } from '@spark/domain';
import { putDay, putHeader, toDays } from '../services/planState';
import { currentResultRecord, observationRecord, sessionRecord } from '../services/sessions';
import { logBodyMetric } from '../services/metrics';
import { keys } from '../store/keys';
import type { TenantStore, TenantTransaction } from '../store/tenantStore';

/** Loads a synthetic athlete's profile, phase and one finished session into an empty partition. */
export async function seedAthlete(
  store: TenantStore,
  { profile, phase, record }: Pick<fixtures.SyntheticAthlete, 'profile' | 'phase' | 'record'>,
): Promise<void> {
  await seed(store, profile, phase, [record]);
}

/**
 * An athlete in the middle of the fixture phase, plus eight weeks of earlier lifting, placed around
 * `now`. Aurora has a workout today. Borealis rests today and trains tomorrow, under the same IDs.
 */
export async function seedDemo(store: TenantStore, athlete: fixtures.SyntheticAthlete, now: Date): Promise<void> {
  const { profile } = athlete;
  const { timeZone, preferredUnit: unit } = profile;
  const isAurora = athlete.subject === fixtures.ATHLETE_AURORA.subject;
  const today = localDateInZone(now, timeZone);
  const start = addDays(today, isAurora ? -7 : -9);
  const shifted = fixtures.shiftPhase(athlete.phase, daysBetween(fixtures.PHASE_START, start));
  const phase: Phase = {
    ...shifted,
    exceptions: shifted.exceptions.map((exception) => ({ ...exception, by: 'athlete' })),
    name: isAurora ? 'Spark starter' : 'Engine and iron',
  };

  // Two of the first week's workouts. The third is skipped.
  const trained = ['day-1', 'day-2'].map((occurrenceId, i) => {
    const occurrence = phase.schedule.find(({ id }) => id === occurrenceId)!;
    return fixtures.buildSessionRecord({
      id: `session-${i + 1}`,
      workout: phase.workouts.find(({ id }) => id === occurrence.workoutId)!,
      startedAt: `${occurrence.date}T17:00:00.000Z`,
      timeZone,
      source: { phaseId: phase.id, phaseRevision: phase.revision, occurrenceId },
      ...(occurrenceId === 'day-2' && { overrides: { 'bench-3': { reps: 4, effort: 'hard' } } }),
    });
  });
  const scale = unit === 'kg' ? 0.5 : 1;
  const lifts = [
    { exercise: 'squat.back.barbell', idPrefix: 'squat', startLoad: 150, increment: 5, offset: 0 },
    { exercise: 'bench.flat.barbell', idPrefix: 'bench', startLoad: 85, increment: 2.5, offset: 2 },
    { exercise: 'deadlift.conventional.barbell', idPrefix: 'deadlift', startLoad: 185, increment: 5, offset: 4 },
  ];
  const history = lifts.flatMap(({ offset, startLoad, increment, ...lift }) =>
    fixtures.buildLiftHistory({
      ...lift,
      startLoad: startLoad * scale,
      increment: increment * scale,
      sessions: 8,
      startDate: addDays(start, offset - 56),
      unit,
      timeZone,
    }),
  );
  await seed(store, { ...profile, ...demoProfile(isAurora) }, phase, [...history, ...trained]);
  await seedMetrics(store, isAurora, today, now);
}

async function seed(
  store: TenantStore,
  profile: fixtures.SyntheticAthlete['profile'],
  phase: Phase,
  records: readonly SessionRecord[],
): Promise<void> {
  await store.withIdempotency('seed', { action: 'seed', phase: phase.name }, (tx) => {
    tx.put({ key: keys.profile(), type: 'profile', data: profile }, 0);
    const { workouts: _, ...header } = phase;
    putHeader(tx, header);
    for (const day of toDays(phase)) {
      const session = records.find(({ session: { source } }) => source?.occurrenceId === day.occurrence.id)?.session;
      const link = session && { session: { id: session.id, status: session.status, localDate: session.localDate } };
      putDay(tx, undefined, { ...day, ...link });
    }
    return null;
  });
  for (const record of records) {
    const { id } = record.session;
    await store.withIdempotency(`seed-${id}`, { action: 'seed', session: id }, (tx) => {
      putRecord(tx, record);
      return null;
    });
  }
}

function putRecord(tx: TenantTransaction, { session, results }: SessionRecord) {
  tx.append(sessionRecord(session));
  for (const result of results) {
    tx.append(observationRecord(result));
    const superseded = results.some(({ id, revision }) => id === result.id && revision > result.revision);
    if (!superseded) tx.append(currentResultRecord(result));
  }
}

/** Fictional equipment, schedule and private notes, different for each athlete. */
function demoProfile(isAurora: boolean): Partial<fixtures.SyntheticAthlete['profile']> {
  const unit = isAurora ? 'lb' : 'kg';
  const plates = (isAurora ? [45, 25, 10, 5, 2.5] : [20, 15, 10, 5, 2.5, 1.25]).map((weight) => ({ weight, pairs: 2 }));
  return {
    equipment: [
      { equipment: 'barbell', loading: { type: 'plates', unit, bar: isAurora ? 45 : 20, plates } },
      { equipment: 'rack' },
      { equipment: 'bench' },
      {
        equipment: 'dumbbells',
        loading: isAurora
          ? { type: 'steps', unit, min: 5, max: 75, step: 5 }
          : { type: 'fixed', unit, loads: [6, 10, 14, 18, 22] },
      },
    ],
    availability: {
      sessionMinutes: isAurora ? 60 : 45,
      days: isAurora
        ? [{ day: 'mon', from: '06:00', to: '07:30' }, { day: 'wed', from: '06:00', to: '07:30' }, { day: 'fri' }]
        : [{ day: 'tue', from: '18:00', to: '19:00' }, { day: 'sat' }],
    },
    goals: isAurora ? 'Fictional goal: five clean pull-ups' : 'Fictional goal: a faster 2 km row',
    restrictions: isAurora ? 'Fictional limit: no overhead pressing' : 'Fictional limit: no running',
  };
}

/** Both athletes use the same IDs, so a mix-up between tenants shows at once. */
async function seedMetrics(store: TenantStore, isAurora: boolean, today: string, now: Date): Promise<void> {
  const unit = isAurora ? 'lb' : 'kg';
  const entries = [
    { id: 'weight-1', kind: 'body-weight', value: isAurora ? 152.4 : 88.2, unit, ago: 21 },
    { id: 'weight-2', kind: 'body-weight', value: isAurora ? 151.8 : 87.6, unit, ago: 14 },
    { id: 'weight-3', kind: 'body-weight', value: isAurora ? 151.2 : 87.9, unit, ago: 7 },
    { id: 'waist-1', kind: 'waist', value: isAurora ? 30.5 : 92, unit: isAurora ? 'in' : 'cm', ago: 14 },
  ] as const;
  for (const { ago, ...entry } of entries) {
    const input = {
      operationId: `seed-metric-${entry.id}`,
      expectedRevision: 0,
      payload: { ...entry, observedOn: addDays(today, -ago) },
    };
    await logBodyMetric(store, input, { now, actor: 'athlete' });
  }
}
