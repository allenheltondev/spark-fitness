import {
  BodyMetricSchema,
  bodyWeightReadings,
  compareByObservation,
  correctMetric,
  latestBodyWeight,
  localDateInZone,
  addDays,
  MetricKindSchema,
  resolveEffectiveMetrics,
  SCHEMA_VERSION,
  SchemaVersionSchema,
  voidMetric,
} from '@spark/domain';
import type {
  BodyMetric,
  CorrectMetric,
  Instant,
  LocalDate,
  LogMetric,
  MetricKind,
  TimeZone,
  VoidMetric,
} from '@spark/domain';
import { z } from 'zod';
import { ForbiddenError, invalid, NotFoundError } from '../errors';
import { keys, ranges } from '../store/keys';
import type { PageOptions, StoredRecord, TenantStore } from '../store/tenantStore';
import {
  checked,
  operate,
  requireId,
  requireProfile,
  requireRevision,
  type Mutation,
  type ServiceContext,
} from './operations';
import { getProfile } from './profile';

/**
 * One entry with every revision ever observed. Keyed by the current observation date, so a page of
 * keys is a page of dates; correcting the date moves the record.
 */
const MetricRecordSchema = z.strictObject({
  schemaVersion: SchemaVersionSchema,
  observations: z.array(BodyMetricSchema).min(1),
});
type MetricRecord = z.infer<typeof MetricRecordSchema>;

/** Keeps one record well under the DynamoDB item limit. */
const MAX_REVISIONS = 50;

const headOf = ({ observations }: MetricRecord): BodyMetric => observations.at(-1)!;

/**
 * Every function here returns or changes body measurements, which are sensitive: a transport must
 * require `spark/sensitive` before calling it. Writes also refuse any actor but the athlete.
 */
function requireAthlete(ctx: ServiceContext): void {
  if (ctx.actor !== 'athlete') throw new ForbiddenError('athlete');
}

const loadRecords = (store: TenantStore, kind?: MetricKind) =>
  store.readAll(kind ? ranges.metricsOf(kind) : ranges.metrics(), MetricRecordSchema);

/** Every revision of every entry, superseded and voided ones included. */
export async function loadMetricObservations(store: TenantStore, kind?: MetricKind): Promise<BodyMetric[]> {
  return (await loadRecords(store, kind)).flatMap(({ data }) => data.observations);
}

/**
 * The observation date plus the time of day it was entered. Entries entered at the same millisecond
 * of different days, or backdated to one, are nudged apart.
 */
function metricKey(kind: MetricKind, observedOn: LocalDate, enteredAt: Instant, taken: readonly StoredRecord[]) {
  let at = Date.parse(`${observedOn}T${enteredAt.slice(11)}`);
  const used = new Set<string>(taken.map(({ key }) => key));
  while (used.has(keys.metric(kind, new Date(at).toISOString()))) at += 1;
  return keys.metric(kind, new Date(at).toISOString());
}

async function requireNotFuture(store: TenantStore, observedOn: LocalDate, now: Date): Promise<void> {
  const profile = await getProfile(store);
  // Without a profile the zone is unknown, so allow the date that is current anywhere on Earth.
  const latest = profile ? localDateInZone(now, profile.timeZone) : addDays(now.toISOString().slice(0, 10), 1);
  if (observedOn > latest) {
    throw invalid('payload.observedOn', 'future_date', 'This date has not happened yet', 'Use today or an earlier date');
  }
}

export async function logBodyMetric(store: TenantStore, input: LogMetric, ctx: ServiceContext): Promise<BodyMetric> {
  requireAthlete(ctx);
  const { payload, expectedRevision } = input;
  return operate(store, 'metric.log', {}, input, async (tx) => {
    await requireNotFuture(store, payload.observedOn, ctx.now);
    const records = await loadRecords(store);
    const existing = records.find(({ data }) => headOf(data).id === payload.id);
    requireRevision(existing ? headOf(existing.data).revision : 0, expectedRevision);
    if (existing) throw invalid('payload.id', 'duplicate_id', 'This entry already exists', 'Choose a new ID');
    const recordedAt = ctx.now.toISOString();
    const metric = checked('payload', () =>
      BodyMetricSchema.parse({ ...payload, schemaVersion: SCHEMA_VERSION, revision: 1, recordedAt }),
    );
    const key = metricKey(metric.kind, metric.observedOn, recordedAt, records);
    tx.put({ key, type: 'metric', data: { schemaVersion: SCHEMA_VERSION, observations: [metric] } }, 0);
    return metric;
  });
}

function changeMetric(
  store: TenantStore,
  action: string,
  metricId: string,
  input: Mutation<unknown>,
  ctx: ServiceContext,
  change: (current: BodyMetric) => BodyMetric,
): Promise<BodyMetric> {
  requireAthlete(ctx);
  const id = requireId(metricId, 'measurement');
  return operate(store, action, { metricId: id }, input, async (tx) => {
    const records = await loadRecords(store);
    const record = records.find(({ data }) => headOf(data).id === id);
    if (!record) throw new NotFoundError('Unknown measurement');
    const current = headOf(record.data);
    requireRevision(current.revision, input.expectedRevision);
    // Removing a removed entry changes nothing.
    if (current.voided && action === 'metric.void') return current;
    if (record.data.observations.length >= MAX_REVISIONS) {
      throw invalid('payload', 'too_many_revisions', 'This entry was corrected too often', 'Remove it and add a new one');
    }
    const next = checked('payload', () => change(current));
    if (next.observedOn !== current.observedOn) await requireNotFuture(store, next.observedOn, ctx.now);
    const data = { schemaVersion: SCHEMA_VERSION, observations: [...record.data.observations, next] };
    if (next.observedOn === current.observedOn) {
      tx.put({ key: record.key, type: 'metric', data }, record.revision);
    } else {
      tx.delete(record.key, record.revision);
      tx.put({ key: metricKey(next.kind, next.observedOn, data.observations[0]!.recordedAt, records), type: 'metric', data }, 0);
    }
    return next;
  });
}

/** Supersedes a measurement. The earlier revisions are kept. Correcting a removed entry restores it. */
export function correctBodyMetric(
  store: TenantStore,
  metricId: string,
  input: CorrectMetric,
  ctx: ServiceContext,
): Promise<BodyMetric> {
  return changeMetric(store, 'metric.correct', metricId, input, ctx, (current) =>
    correctMetric(current, input.payload, ctx.now.toISOString()),
  );
}

export function voidBodyMetric(store: TenantStore, metricId: string, input: VoidMetric, ctx: ServiceContext): Promise<BodyMetric> {
  return changeMetric(store, 'metric.void', metricId, input, ctx, (current) => voidMetric(current, ctx.now.toISOString()));
}

/**
 * Effective entries of one kind, by observation date: newest first with `descending`. Removed entries
 * are left out, so a page can be shorter than `limit` while `nextCursor` says there is more.
 */
export async function listBodyMetrics(
  store: TenantStore,
  { kind, ...page }: PageOptions & { kind: MetricKind },
): Promise<{ items: BodyMetric[]; nextCursor?: string }> {
  const { items, nextCursor } = await store.queryByPrefix(ranges.metricsOf(MetricKindSchema.parse(kind)), MetricRecordSchema, page);
  const effective = resolveEffectiveMetrics(items.flatMap(({ data }) => data.observations));
  const shown = [...effective.values()].sort(compareByObservation);
  return { items: page.descending ? shown : shown.reverse(), ...(nextCursor && { nextCursor }) };
}

/** The body weight that applied on a date, as known at `asOf`. Null when none was recorded by then. */
export async function getLatestBodyWeight(
  store: TenantStore,
  { on, asOf }: { on: LocalDate; asOf?: Instant },
): Promise<BodyMetric | null> {
  const observations = await loadMetricObservations(store, 'body-weight');
  return latestBodyWeight(observations, { on, ...(asOf && { asOf }) }) ?? null;
}

/** The `bodyWeights` of an `@spark/analytics` input, as known at `asOf`. */
export async function loadBodyWeightReadings(store: TenantStore, timeZone?: TimeZone, asOf?: Instant) {
  const zone = timeZone ?? (await requireProfile(store)).timeZone;
  const observations = await loadMetricObservations(store, 'body-weight');
  return bodyWeightReadings(asOf === undefined ? observations : observations.filter(({ recordedAt }) => recordedAt <= asOf), zone);
}
