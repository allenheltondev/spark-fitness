import { comparableQuery, findComparable, prepare, recordsSetInSession } from '@spark/analytics';
import type { AnalyticsInput, AthleteRecord, ComparablePerformance, Metric } from '@spark/analytics';
import {
  deriveSessionExceptions,
  ExecutionStateSchema,
  flattenWorkout,
  isPerformed,
  SessionSchema,
  SetResultSchema,
  summarizeSession,
} from '@spark/domain';
import type {
  ExerciseId,
  Id,
  Instant,
  Session,
  SessionRecap,
  SessionRecord,
  SessionSummary,
  SessionView,
  SetResult,
  Workout,
  WorkoutExceptions,
} from '@spark/domain';
import { NotFoundError } from '../errors';
import { keys, ranges } from '../store/keys';
import type { PageOptions, TenantStore } from '../store/tenantStore';
import { requireId, requireProfile } from './operations';
import { getWorkout, type OccurrenceRef } from './plan';

export interface ReadOptions {
  /** Include notes, mood, readiness and feedback. Needs the `spark/sensitive` permission. */
  sensitive?: boolean;
}

export async function requireSession(store: TenantStore, sessionId: string): Promise<Session> {
  const record = await store.getItem(keys.session(requireId(sessionId, 'session')), SessionSchema);
  if (!record) throw new NotFoundError('Unknown session');
  return record.data;
}

/** The latest revision of each set, undone sets included. */
export async function loadHeads(store: TenantStore, sessionId: Id): Promise<SetResult[]> {
  return (await store.readAll(ranges.sessionResults(sessionId), SetResultSchema)).map(({ data }) => data);
}

const loadRevisions = async (store: TenantStore, sessionId: Id): Promise<SetResult[]> =>
  (await store.readAll(ranges.sessionSets(sessionId), SetResultSchema)).map(({ data }) => data);

function visibleSession(session: Session, { sensitive }: ReadOptions): Session {
  if (sensitive) return session;
  const { readiness: _, mood: __, notes: ___, ...rest } = session;
  return rest;
}

function visibleResult(result: SetResult, { sensitive }: ReadOptions): SetResult {
  if (sensitive) return result;
  const { feedback: _, ...rest } = result;
  return rest;
}

export async function getSession(
  store: TenantStore,
  sessionId: string,
  options: ReadOptions & { revisions?: boolean } = {},
): Promise<SessionView> {
  const session = await requireSession(store, sessionId);
  const [heads, execution, revisions] = await Promise.all([
    loadHeads(store, session.id),
    store.getItem(keys.execution(session.id), ExecutionStateSchema),
    options.revisions ? loadRevisions(store, session.id) : undefined,
  ]);
  return {
    session: visibleSession(session, options),
    results: heads.filter(({ status }) => status !== 'voided').map((result) => visibleResult(result, options)),
    setRevisions: Object.fromEntries(heads.map(({ targetId, revision }) => [targetId, revision])),
    execution: execution?.data ?? null,
    ...(revisions && { revisions: revisions.map((result) => visibleResult(result, options)) }),
  };
}

/** By start time, from an eventually consistent index: a session begun moments ago may be missing. */
export async function listSessions(
  store: TenantStore,
  page: PageOptions & { from?: Instant; to?: Instant } = {},
): Promise<{ items: SessionSummary[]; nextCursor?: string }> {
  const { items, nextCursor } = await store.queryTimeline(SessionSchema, page);
  return { items: items.map(({ data }) => summarizeSession(data)), ...(nextCursor && { nextCursor }) };
}

/** Planned versus actual, from effective results only. */
export async function getWorkoutExceptions(
  store: TenantStore,
  sessionId: string,
  options: ReadOptions = {},
): Promise<WorkoutExceptions> {
  const session = await requireSession(store, sessionId);
  const { exceptions, unloggedTargetIds } = deriveSessionExceptions(session, await loadHeads(store, session.id));
  return {
    session: summarizeSession(session),
    planChanges: session.planChanges ?? [],
    exceptions: exceptions.map((exception) => ({ ...exception, result: visibleResult(exception.result, options) })),
    unloggedTargetIds,
  };
}

export async function recapSession(store: TenantStore, session: Session): Promise<SessionRecap> {
  const heads = await loadHeads(store, session.id);
  const { exceptions, unloggedTargetIds } = deriveSessionExceptions(session, heads);
  return {
    session: summarizeSession(session),
    performedSets: heads.filter(isPerformed).length,
    skippedSets: heads.filter(({ status }) => status === 'skipped').length,
    unloggedSets: unloggedTargetIds.length,
    exceptions: exceptions.length,
  };
}

/** Effective performed sets of one exact variant by time. Corrected and undone revisions never appear. */
export async function getExerciseHistory(
  store: TenantStore,
  exercise: ExerciseId,
  page: PageOptions & { from?: Instant; to?: Instant } & ReadOptions = {},
): Promise<{ items: SetResult[]; nextCursor?: string }> {
  const { sensitive, ...query } = page;
  const { items, nextCursor } = await store.queryHistory(exercise, SetResultSchema, query);
  return { items: items.map(({ data }) => visibleResult(data, { sensitive: sensitive === true })), ...(nextCursor && { nextCursor }) };
}

/** Every session with every raw revision, strongly consistent: the input `@spark/analytics` expects. */
export async function loadSessionRecords(store: TenantStore): Promise<SessionRecord[]> {
  // Results first, so that each one's session is already there when sessions are read.
  const results = await store.readAll(ranges.sets(), SetResultSchema);
  const sessions = await store.readAll(ranges.sessions(), SessionSchema);
  const bySession = new Map<Id, SetResult[]>();
  for (const { data } of results) {
    const known = bySession.get(data.sessionId);
    if (known) known.push(data);
    else bySession.set(data.sessionId, [data]);
  }
  return sessions.map(({ data: session }) => ({ session, results: bySession.get(session.id) ?? [] }));
}

/** Spread this into any `@spark/analytics` query. */
export async function loadAnalyticsInput(store: TenantStore, now: Date): Promise<AnalyticsInput> {
  const [{ preferredUnit }, sessions] = await Promise.all([requireProfile(store), loadSessionRecords(store)]);
  return { sessions, asOf: now.toISOString(), unit: preferredUnit };
}

export interface ComparableSets {
  asOf: Instant;
  sets: { targetId: Id; comparable: Metric<ComparablePerformance> }[];
}

/** The last comparable performance of each set in a session, or of one set. */
export async function getSessionComparables(
  store: TenantStore,
  query: { sessionId: string; targetId?: string | undefined; exercise?: ExerciseId | undefined },
  now: Date,
): Promise<ComparableSets> {
  const session = await requireSession(store, query.sessionId);
  return comparables(store, session.prescription, now, query, { excludeSessionId: session.id, before: session.startedAt });
}

/** The same before a workout starts. */
export async function getWorkoutComparables(
  store: TenantStore,
  query: OccurrenceRef & { targetId?: string | undefined; exercise?: ExerciseId | undefined },
  now: Date,
): Promise<ComparableSets> {
  return comparables(store, (await getWorkout(store, query, now)).workout, now, query, {});
}

async function comparables(
  store: TenantStore,
  workout: Workout,
  now: Date,
  { targetId, exercise }: { targetId?: string | undefined; exercise?: ExerciseId | undefined },
  scope: { excludeSessionId?: Id; before?: Instant },
): Promise<ComparableSets> {
  const steps = flattenWorkout(workout).filter((step) => targetId === undefined || step.targetId === targetId);
  if (steps.length === 0) throw new NotFoundError('Unknown set');
  const data = prepare(await loadAnalyticsInput(store, now));
  return {
    asOf: data.asOf,
    sets: steps.map((step) => ({
      targetId: step.targetId,
      comparable: findComparable(data, comparableQuery(step, { ...scope, ...(exercise && { exercise }) })),
    })),
  };
}

export interface SessionRecords {
  sessionId: Id;
  asOf: Instant;
  records: AthleteRecord[];
}

/** Records this session holds now. A later correction can revoke one. */
export async function getSessionRecords(store: TenantStore, sessionId: string, now: Date): Promise<SessionRecords> {
  const { id } = await requireSession(store, sessionId);
  const data = prepare(await loadAnalyticsInput(store, now));
  return { sessionId: id, asOf: data.asOf, records: recordsSetInSession(data, { sessionId: id }) };
}
