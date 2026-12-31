import {
  CalendarSchema,
  PlannedWorkoutSchema,
  startSession,
  TodayViewSchema,
  type CalendarEntry,
  type Id,
  type Instant,
  type SessionView,
  type TodayView,
} from '@spark/domain';
import { ApiError, type ComparableSets, type OccurrenceRef, type SessionGhosts } from '../api';
import { isRetryable, type DataSource, type RemoteSource } from '../data';
import { limited, TimeoutError, type OfflineEngine } from './engine';
import { presentCalendar, presentPlanned, presentToday, rollToday } from './present';

/** With a copy at hand, a weak connection should not keep anyone waiting. */
const READ_LIMIT_MS = 4_000;
/** How long a start waits for the API before the workout opens anyway. */
const START_LIMIT_MS = 4_000;

const keyOf = {
  today: 'today',
  calendar: (from: string, to: string) => `calendar:${from}:${to}`,
  workout: ({ phaseId, occurrenceId }: OccurrenceRef) => `workout:${phaseId}:${occurrenceId}`,
  /** For a workout that starts without a connection. */
  comparablesFor: ({ phaseId, occurrenceId }: OccurrenceRef) => `comparables-for:${phaseId}:${occurrenceId}`,
  comparables: (sessionId: Id) => `comparables:${sessionId}`,
  ghostsFor: ({ phaseId, occurrenceId }: OccurrenceRef) => `ghosts-for:${phaseId}:${occurrenceId}`,
  ghosts: (sessionId: Id) => `ghosts:${sessionId}`,
};

interface Schema<T> {
  parse(data: unknown): T;
}
/** Typed by the API client, which does not check them either. */
const Comparables: Schema<ComparableSets> = { parse: (data) => data as ComparableSets };
const Ghosts: Schema<SessionGhosts> = { parse: (data) => data as SessionGhosts };

/** Any failure to get an answer. A refusal is an answer. */
const isUnreachable = (error: unknown) =>
  error instanceof TimeoutError || isRetryable(error) || (error instanceof ApiError && error.failure.kind === 'unauthenticated');

/**
 * Reads ask the API first and fall back to what this device kept. Unsent work is always on top.
 * Training writes go through the engine's queue. Plan edits need a connection.
 */
export function createOfflineSource(remote: RemoteSource, engine: OfflineEngine, now: () => Date = () => new Date()): DataSource {
  const time = (): Instant => now().toISOString();
  const known = <T>(schema: Schema<T>, data: unknown): T | undefined => {
    try {
      return schema.parse(data);
    } catch {
      // Kept by an older version of the app.
      return undefined;
    }
  };

  /** `asOf` is when the answer was asked for. */
  async function read<T>(key: string, load: () => Promise<T>, schema: Schema<T>): Promise<{ data: T; asOf: Instant; fresh: boolean }> {
    await engine.ready();
    const cached = await engine.readCached(key);
    const copy = cached && known(schema, cached.data);
    const asOf = time();
    try {
      const data = await (copy === undefined ? load() : limited(load(), READ_LIMIT_MS));
      engine.keep({ key, fetchedAt: asOf, data });
      return { data, asOf, fresh: true };
    } catch (error) {
      if (!isUnreachable(error) || !cached || copy === undefined) throw error;
      engine.fellBack(cached.fetchedAt);
      return { data: copy, asOf: cached.fetchedAt, fresh: false };
    }
  }

  const readWorkout = (ref: OccurrenceRef) => read(keyOf.workout(ref), () => remote.getWorkout(ref), PlannedWorkoutSchema);

  const prepared = new Set<string>();
  /** Fetches what Today leads to, so that it opens without a connection. */
  function prepare(view: TodayView) {
    const once = (key: string, load: () => Promise<unknown>) => {
      if (prepared.has(key)) return;
      prepared.add(key);
      const asOf = time();
      Promise.resolve()
        .then(load)
        .then((data) => engine.keep({ key: key.split('@')[0]!, fetchedAt: asOf, data }))
        .catch(() => prepared.delete(key));
    };
    const revision = ({ phaseRevision }: Pick<CalendarEntry, 'phaseRevision'>) => `@${phaseRevision}`;
    if (view.kind === 'workout') {
      const { workout } = view;
      engine.keep({ key: keyOf.workout(workout), fetchedAt: time(), data: workout });
      once(keyOf.comparablesFor(workout) + revision(workout), () => remote.getWorkoutComparables(workout));
      once(keyOf.ghostsFor(workout) + revision(workout), () => remote.getWorkoutGhosts(workout));
    }
    if (view.kind === 'resume') {
      const { id } = view.current.session;
      once(keyOf.comparables(id), () => remote.getComparables(id));
      once(keyOf.ghosts(id), () => remote.getGhosts(id));
    }
    const { next } = view;
    if (next) {
      once(keyOf.workout(next) + revision(next), () => remote.getWorkout(next));
      once(keyOf.comparablesFor(next) + revision(next), () => remote.getWorkoutComparables(next));
      once(keyOf.ghostsFor(next) + revision(next), () => remote.getWorkoutGhosts(next));
    }
  }

  async function timeZone(): Promise<string> {
    const cached = await engine.readCached(keyOf.today);
    const view = cached && known(TodayViewSchema, cached.data);
    return view?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  async function getSession(id: Id): Promise<SessionView> {
    await engine.ready();
    const sessionId = engine.resolveId(id);
    const record = engine.session(sessionId);
    if (record && engine.isLocalOnly(sessionId)) return engine.present(sessionId)!;
    const askedAt = time();
    try {
      const view = await (record ? limited(remote.getSession(sessionId), READ_LIMIT_MS) : remote.getSession(sessionId));
      engine.adopt(view, askedAt);
      engine.keep();
    } catch (error) {
      if (!isUnreachable(error) || !record) throw error;
      engine.fellBack(record.knownAt);
    }
    return engine.present(sessionId)!;
  }

  /**
   * What earlier sessions say about this one. A session that began without a connection uses the copy
   * fetched for its planned workout.
   */
  async function aboutSession<T>(
    id: Id,
    of: {
      key: (sessionId: Id) => string;
      plannedKey: (ref: OccurrenceRef) => string;
      load: (sessionId: Id) => Promise<T>;
      schema: Schema<T>;
      nothing: () => T;
    },
  ): Promise<T> {
    await engine.ready();
    const sessionId = engine.resolveId(id);
    const source = engine.session(sessionId)?.view.session.source;
    const planned = async () => {
      const cached = source && (await engine.readCached(of.plannedKey(source)));
      return cached && known(of.schema, cached.data);
    };
    if (engine.isLocalOnly(sessionId)) return (await planned()) ?? of.nothing();
    try {
      return (await read(of.key(sessionId), () => of.load(sessionId), of.schema)).data;
    } catch (error) {
      const fallback = isUnreachable(error) ? await planned() : undefined;
      if (!fallback) throw error;
      return fallback;
    }
  }

  return {
    ...remote,

    async getToday() {
      const { data, asOf, fresh } = await read(keyOf.today, () => remote.getToday(), TodayViewSchema);
      if (fresh) {
        if (data.kind === 'resume') engine.adopt(data.current, asOf);
        prepare(data);
        return presentToday(data, engine.presentSince(asOf));
      }
      const cached = data.next && (await engine.readCached(keyOf.workout(data.next)));
      const preview = cached ? known(PlannedWorkoutSchema, cached.data) : undefined;
      return presentToday(rollToday(data, now(), preview), engine.presentSince(asOf));
    },
    async getCalendar(from, to) {
      const { data, asOf } = await read(keyOf.calendar(from, to), () => remote.getCalendar(from, to), CalendarSchema);
      return presentCalendar(data, engine.presentSince(asOf));
    },
    async getWorkout(ref) {
      const { data, asOf } = await readWorkout(ref);
      return presentPlanned(data, engine.presentSince(asOf));
    },
    getSession,

    getComparables: (id) =>
      aboutSession(id, {
        key: keyOf.comparables,
        plannedKey: keyOf.comparablesFor,
        load: (sessionId) => remote.getComparables(sessionId),
        schema: Comparables,
        nothing: () => ({ asOf: time(), sets: [] }),
      }),
    getGhosts: (id) =>
      aboutSession(id, {
        key: keyOf.ghosts,
        plannedKey: keyOf.ghostsFor,
        load: (sessionId) => remote.getGhosts(sessionId),
        schema: Ghosts,
        nothing: () => ({ asOf: time(), blocks: [] }),
      }),
    async getRecords(id) {
      await engine.ready();
      const sessionId = engine.resolveId(id);
      // Records need the whole history, which only the API has.
      return engine.isLocalOnly(sessionId) ? { sessionId, asOf: time(), records: [] } : remote.getRecords(sessionId);
    },

    async startWorkout(workout, { operationId, sessionId }) {
      await engine.ready();
      const { phaseId, occurrenceId, phaseRevision } = workout;
      const waiting = engine
        .presentSince(time())
        .find(({ session: { status, source } }) => status === 'active' && source?.phaseId === phaseId && source.occurrenceId === occurrenceId);
      if (waiting) return { sessionId: waiting.session.id };

      const planChanges = workout.exceptions.filter(({ type }) => type !== 'skipped');
      const session = startSession({
        id: sessionId,
        workout: workout.workout,
        startedAt: time(),
        timeZone: await timeZone(),
        source: { phaseId, occurrenceId, phaseRevision },
      });
      const change = { kind: 'start' as const, phaseId, occurrenceId, snapshot: { phaseRevision, prescription: workout.workout } };
      engine.begin({ ...session, ...(planChanges.length > 0 && { planChanges }) }, change, operationId);
      const settled = await engine.settled(operationId, START_LIMIT_MS);
      if (settled.status === 'refused') {
        // Nothing was trained yet, so there is nothing to keep.
        engine.resolve(operationId, 'theirs');
        throw settled.error;
      }
      return { sessionId: engine.resolveId(sessionId) };
    },
    finishSession: (id, _revision, { operationId }) => end(id, 'complete', operationId),
    leaveSession: (id, _revision, { operationId }) => end(id, 'abandon', operationId),
    async setMood(id, _revision, mood, { operationId }) {
      const before = engine.present(id)?.session.mood ?? null;
      engine.add(id, [{ change: { kind: 'mood', mood, before }, label: 'How you felt', operationId }]);
      await engine.settled(operationId, READ_LIMIT_MS);
    },
  };

  async function end(id: Id, kind: 'complete' | 'abandon', operationId: Id) {
    await engine.ready();
    if (!engine.session(id)) await getSession(id);
    engine.end(id, kind, operationId);
    await engine.settled(operationId, READ_LIMIT_MS);
  }
}
