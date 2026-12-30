import { render } from '@testing-library/react';
import {
  applyActual,
  deriveSessionExceptions,
  fixtures,
  flattenWorkout,
  SCHEMA_VERSION,
  summarizeSession,
  type ActualSet,
  type Calendar,
  type CalendarEntry,
  type ExecutionInput,
  type ExecutionState,
  type PlannedWorkout,
  type Session,
  type SessionView,
  type SetResult,
  type TodayView,
} from '@spark/domain';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { App } from '../App';
import { ApiError, type ApiClient } from '../api';
import { ApiContext } from '../api/context';
import { AuthProvider, createDevAuthClient } from '../auth';

/** A Wednesday. All data here is synthetic. */
export const TODAY = '2030-03-13';
export const workout = fixtures.buildStrengthWorkout();

export function planned(overrides: Partial<PlannedWorkout> = {}): PlannedWorkout {
  const date = overrides.date ?? TODAY;
  return {
    phaseId: 'phase-1',
    phaseName: 'Spark starter',
    phaseRevision: 1,
    occurrenceId: 'day-4',
    originalDate: date,
    date,
    week: 2,
    emphasis: 'strength',
    status: 'planned',
    moved: false,
    skipped: false,
    exceptions: [],
    session: null,
    workout,
    ...overrides,
  };
}

export function entry(overrides: Partial<PlannedWorkout> = {}): CalendarEntry {
  const { workout: full, exceptions: _, ...rest } = planned(overrides);
  return { ...rest, workoutId: full.id, workoutName: full.name, estimatedMinutes: full.estimatedMinutes ?? null };
}

export const session = {
  ...fixtures.ATHLETE_AURORA.record.session,
  id: 'session-9',
  revision: 2,
  status: 'active' as const,
  localDate: TODAY,
  startedAt: `${TODAY}T17:00:00.000Z`,
  prescription: workout,
};
delete (session as { endedAt?: string }).endedAt;
export const sessionView: SessionView = { session, results: [], setRevisions: {}, execution: null };

export const base = {
  schemaVersion: 1 as const,
  timeZone: 'America/Chicago',
  date: TODAY,
  generatedAt: `${TODAY}T15:00:00.000Z`,
  recoveryDay: false,
  entries: [] as CalendarEntry[],
  next: null as CalendarEntry | null,
  missed: [] as CalendarEntry[],
};

export const todayViews = {
  workout: { ...base, kind: 'workout', entries: [entry()], workout: planned() },
  resume: {
    ...base,
    kind: 'resume',
    current: sessionView,
    carriedOver: false,
    options: ['finish', 'leave'],
    otherUnfinished: [],
  },
  recap: {
    ...base,
    kind: 'recap',
    recaps: [
      {
        session: {
          ...summarizeSession(session),
          status: 'completed',
          endedAt: `${TODAY}T17:47:00.000Z`,
        },
        performedSets: 17,
        skippedSets: 1,
        unloggedSets: 0,
        exceptions: 2,
      },
    ],
  },
  rest: { ...base, kind: 'rest', next: entry({ date: '2030-03-14', occurrenceId: 'day-5' }) },
} satisfies Record<string, TodayView>;

/** A calendar holding `entries`; every other day is a rest day inside the phase, or empty. */
export function calendar(from: string, to: string, entries: CalendarEntry[], covered = true): Calendar {
  const days: Calendar['days'] = [];
  for (let date = from; date <= to; date = new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
    const on = entries.filter((e) => e.date === date);
    days.push({ date, status: on[0]?.status ?? (covered ? 'rest' : 'empty'), recoveryDay: false, entries: on, sessions: [] });
  }
  return { timeZone: 'America/Chicago', today: TODAY, days };
}

export function fakeApi(overrides: Partial<Record<keyof ApiClient, unknown>> = {}) {
  const api = {
    getToday: vi.fn(() => Promise.resolve<TodayView>(todayViews.workout)),
    getCalendar: vi.fn((from: string, to: string) => Promise.resolve(calendar(from, to, [entry()]))),
    getWorkout: vi.fn(() => Promise.resolve(planned())),
    getSession: vi.fn(() => Promise.resolve(sessionView)),
    startSession: vi.fn(() => Promise.resolve({ session, created: true })),
    completeSession: vi.fn(() => Promise.resolve(session)),
    abandonSession: vi.fn(() => Promise.resolve(session)),
    rescheduleWorkout: vi.fn(() => Promise.resolve({})),
    skipWorkout: vi.fn(() => Promise.resolve({})),
    getSessionComparables: vi.fn((_: string): Promise<unknown> => Promise.resolve({ asOf: base.generatedAt, sets: [] })),
    getSessionRecords: vi.fn((_: string): Promise<unknown> => Promise.resolve({ sessionId: session.id, asOf: base.generatedAt, records: [] })),
    mcpUrl: 'https://spark.test/api/mcp',
    listMcpKeys: vi.fn((): Promise<unknown> => Promise.resolve([])),
    // No trends unless a test brings them.
    getTrends: vi.fn((): Promise<unknown> => Promise.reject(new ApiError({ kind: 'not-found' }, 'none'))),
    ...overrides,
  };
  return api as typeof api & ApiClient;
}

type Sent = { operationId: string; expectedRevision: number; payload: { actual?: ActualSet; at?: string; state?: ExecutionInput; mood?: unknown } };

/** A session that remembers what it is sent, with the API's revision and retry rules. */
export function trainingApi(start: Partial<SessionView> = {}, overrides: object = {}) {
  let current: Session = start.session ?? session;
  let execution: ExecutionState | null = start.execution ?? null;
  const heads = new Map<string, SetResult>((start.results ?? []).map((result) => [result.targetId, result]));
  const answers = new Map<string, unknown>();

  /** Applies once per operation ID, and refuses a stale revision. */
  const once = <T,>({ operationId, expectedRevision }: Sent, revision: number, apply: () => T): Promise<T> => {
    if (answers.has(operationId)) return Promise.resolve(answers.get(operationId) as T);
    if (expectedRevision !== revision) {
      return Promise.reject(new ApiError({ kind: 'revision-conflict', currentRevision: revision }, 'stale'));
    }
    const answer = apply();
    answers.set(operationId, answer);
    return Promise.resolve(answer);
  };
  const now = () => new Date().toISOString();
  const writeSet = (targetId: string, sent: Sent, change: (previous: SetResult | undefined) => SetResult) =>
    once(sent, heads.get(targetId)?.revision ?? 0, () => {
      const result = change(heads.get(targetId));
      heads.set(targetId, result);
      return result;
    });
  const target = (targetId: string) => flattenWorkout(workout).find((step) => step.targetId === targetId)!.target;
  const apply = (targetId: string, sent: Sent, previous: SetResult | undefined) =>
    applyActual({ target: target(targetId), sessionId: session.id, previous, actual: sent.payload.actual, completedAt: sent.payload.at ?? now(), recordedAt: now() });
  const bare = (targetId: string, status: 'skipped' | 'voided', revision: number): SetResult => ({
    schemaVersion: SCHEMA_VERSION,
    id: targetId,
    revision,
    sessionId: session.id,
    targetId,
    exercise: target(targetId).exercise,
    status,
    recordedAt: now(),
  });
  const changeSession = (changes: (sent: Sent) => Partial<Session>) =>
    vi.fn((_: string, sent: Sent) =>
      once(sent, current.revision, () => (current = { ...current, ...changes(sent), revision: current.revision + 1 })),
    );

  const api = {
    getSession: vi.fn(() =>
      Promise.resolve<SessionView>({
        session: current,
        results: [...heads.values()].filter(({ status }) => status !== 'voided'),
        setRevisions: Object.fromEntries([...heads].map(([id, { revision }]) => [id, revision])),
        execution,
      }),
    ),
    logSet: vi.fn((_: string, targetId: string, sent: Sent) =>
      writeSet(targetId, sent, (previous) => apply(targetId, sent, previous && { ...previous, status: 'voided' })),
    ),
    correctSet: vi.fn((_: string, targetId: string, sent: Sent) => writeSet(targetId, sent, (previous) => apply(targetId, sent, previous))),
    skipSet: vi.fn((_: string, targetId: string, sent: Sent) => writeSet(targetId, sent, (p) => bare(targetId, 'skipped', (p?.revision ?? 0) + 1))),
    undoSet: vi.fn((_: string, targetId: string, sent: Sent) => writeSet(targetId, sent, (p) => bare(targetId, 'voided', p!.revision + 1))),
    saveExecution: vi.fn((_: string, sent: Sent) =>
      once(sent, execution?.revision ?? 0, () => {
        const revision = (execution?.revision ?? 0) + 1;
        return (execution = { ...sent.payload.state!, schemaVersion: 1, sessionId: session.id, revision, updatedAt: sent.payload.at! });
      }),
    ),
    pauseSession: changeSession(({ payload }) => ({ pauses: [{ startedAt: payload.at! }] })),
    resumeSession: changeSession(() => ({ pauses: [] })),
    completeSession: changeSession(({ payload }) => ({ status: 'completed', endedAt: payload.at ?? now() })),
    abandonSession: changeSession(({ payload }) => ({ status: 'abandoned', endedAt: payload.at ?? now() })),
    annotateSession: changeSession(({ payload }) => payload as Partial<Session>),
    getWorkoutExceptions: vi.fn(() =>
      Promise.resolve({ session: summarizeSession(current), planChanges: [], ...deriveSessionExceptions(current, [...heads.values()]) }),
    ),
  };
  return { ...api, client: { ...fakeApi(), ...api, ...overrides } as unknown as ApiClient };
}

export function renderApp(api: ApiClient, path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider client={createDevAuthClient({ initial: 'aurora' })}>
        <ApiContext value={api}>
          <App />
        </ApiContext>
      </AuthProvider>
    </MemoryRouter>,
  );
}
