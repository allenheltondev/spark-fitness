import type {
  AthleteRecord,
  BlockGhost,
  ComparablePerformance,
  ExerciseAnalytics,
  Metric,
  ProgressSummary,
  StrengthTotal,
  TrendReport,
} from '@spark/analytics';
import {
  AthleteProfileSchema,
  BodyMetricSchema,
  CalendarSchema,
  ChangedWorkoutSchema,
  CreatedMcpKeySchema,
  ExecutionStateSchema,
  McpKeyListSchema,
  PhaseEvaluationSchema,
  PhaseSchema,
  PhaseSummarySchema,
  PlannedWorkoutSchema,
  PublishedPhaseSchema,
  SessionSchema,
  SessionSummarySchema,
  SessionViewSchema,
  SetResultSchema,
  StartedSessionSchema,
  TodayViewSchema,
  UpdatedWorkoutsSchema,
  ValidationIssueSchema,
  type AnnotateSession,
  type AthleteProfile,
  type CorrectMetric,
  type CreateMcpKey,
  type LogMetric,
  type MetricKind,
  type VoidMetric,
  type CorrectSet,
  type EndSession,
  type EvaluatePhase,
  type ExerciseId,
  type Id,
  type Instant,
  type Load,
  type LocalDate,
  type LogSet,
  type MutationEnvelope,
  type PauseSession,
  type PhaseDraft,
  type RescheduleWorkout,
  type SaveExecution,
  type SkipSet,
  type SkipWorkout,
  type StartSession,
  type SubstituteMovement,
  type UndoSet,
  type UpdateWorkouts,
  type ValidationIssue,
  type WorkoutExceptions,
} from '@spark/domain';

/** The server assigns the revision and timestamp. */
export type ProfileInput = Omit<AthleteProfile, 'revision' | 'updatedAt'>;

export interface Me {
  subject: string;
  permissions: string[];
  profile: AthleteProfile | null;
}

export type ApiFailure =
  /** No token, or the API refused it. */
  | { kind: 'unauthenticated' }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }
  /** Reread, reconcile, then write with the current revision and a new operation ID. */
  | { kind: 'revision-conflict'; currentRevision: number }
  /** The operation ID was already used for something else. */
  | { kind: 'operation-conflict' }
  | { kind: 'invalid'; issues: ValidationIssue[] }
  /** No answer, so the write may have happened. Retry with the same operation ID. */
  | { kind: 'network' }
  /** Safe to retry with the same operation ID when `status` is 5xx or 429. */
  | { kind: 'server'; status: number };

export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly failure: ApiFailure,
    message: string,
  ) {
    super(message);
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  getAccessToken: () => Promise<string | null>;
  fetch?: typeof fetch;
}

export interface Paged<T> {
  items: T[];
  nextCursor?: string;
}

export interface PageRequest {
  /** 1-100. */
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
}

/** Instants, both included. Newest first unless `order` is `asc`. */
export interface TimeRange extends PageRequest {
  from?: Instant;
  to?: Instant;
}

export interface OccurrenceRef {
  phaseId: Id;
  occurrenceId: Id;
}

/** The ghost of each block, as the API computed it. */
export interface SessionGhosts {
  asOf: Instant;
  blocks: BlockGhost[];
}

/** Limits comparables to one set, and names the exercise after a substitution. */
export interface ComparableOptions {
  targetId?: Id;
  exercise?: ExerciseId;
}

export interface ComparableSets {
  asOf: Instant;
  sets: { targetId: Id; comparable: Metric<ComparablePerformance> }[];
}

export interface SessionRecords {
  sessionId: Id;
  asOf: Instant;
  records: AthleteRecord[];
}

export type Mutation<T> = MutationEnvelope & { payload: T };

/** Create once per user action and keep it for every retry of that action. */
export const newOperationId = (): Id => crypto.randomUUID();

export type ApiClient = ReturnType<typeof createApiClient>;

export function createApiClient({ baseUrl, getAccessToken, fetch: send = (...args) => fetch(...args) }: ApiClientOptions) {
  /** `parse` checks a successful body. Add endpoint methods below rather than calling this from screens. */
  async function request<T>(
    method: 'GET' | 'PUT' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    parse: (body: unknown) => T,
    body?: unknown,
  ): Promise<T> {
    const token = await getAccessToken();
    if (!token) throw new ApiError({ kind: 'unauthenticated' }, 'Sign in and try again');
    let response: Response;
    let text: string;
    try {
      response = await send(`${baseUrl.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      text = await response.text();
    } catch {
      throw new ApiError({ kind: 'network' }, 'Could not reach Spark');
    }
    const parsed = parseJson(text);
    if (!response.ok) throw toApiError(response.status, parsed);
    return parse(parsed);
  }

  // MCP keys. Not part of the offline layer, so a key or a secret is never stored on the device.
  const mcp = {
    /** Absolute, because it is for other programs. */
    mcpUrl: new URL(`${baseUrl.replace(/\/$/, '')}/mcp`, window.location.origin).href,
    /** Newest first. */
    listMcpKeys: () => request('GET', '/mcp-keys', (body) => McpKeyListSchema.parse(body).items),
    createMcpKey: (mutation: CreateMcpKey) => request('POST', '/mcp-keys', (body) => CreatedMcpKeySchema.parse(body), mutation),
    revokeMcpKey: (keyId: Id) => request('DELETE', `/mcp-keys/${encodeURIComponent(keyId)}`, () => undefined),
  };

  const mutate = <P, T>(method: 'PUT' | 'POST' | 'PATCH' | 'DELETE', path: string, mutation: Mutation<P>, parse: (body: unknown) => T) =>
    request(method, path, parse, mutation);

  const get = <T>(path: string, parse: (body: unknown) => T, query: object = {}) => {
    const pairs = Object.entries(query).filter(([, value]) => value !== undefined);
    const search = new URLSearchParams(pairs.map(([name, value]) => [name, String(value)])).toString();
    return request('GET', search ? `${path}?${search}` : path, parse);
  };
  const part = encodeURIComponent;
  const phasePath = (phaseId: Id) => `/phases/${part(phaseId)}`;
  const workoutPath = ({ phaseId, occurrenceId }: OccurrenceRef) => `${phasePath(phaseId)}/workouts/${part(occurrenceId)}`;
  const sessionPath = (sessionId: Id) => `/sessions/${part(sessionId)}`;
  const setPath = (sessionId: Id, targetId: Id) => `${sessionPath(sessionId)}/sets/${part(targetId)}`;

  return {
    request,
    mutate,
    ...mcp,
    getMe: () => request('GET', '/me', (body) => body as Me),
    getProfile: () => request('GET', '/profile', (body) => AthleteProfileSchema.parse(body)),
    putProfile: (mutation: Mutation<ProfileInput>) =>
      mutate('PUT', '/profile', mutation, (body) => AthleteProfileSchema.parse(body)),

    // Plan
    getToday: () => get('/today', (body) => TodayViewSchema.parse(body)),
    /** Local dates, both included, up to 100 days. */
    getCalendar: (from: LocalDate, to: LocalDate) => get('/calendar', (body) => CalendarSchema.parse(body), { from, to }),
    getWorkoutsOn: (date: LocalDate) =>
      get('/workouts', (body) => PlannedWorkoutSchema.array().parse((body as { items: unknown }).items), { date }),
    listPhases: (page: PageRequest = {}) => get('/phases', paged(PhaseSummarySchema), page),
    getPhase: (phaseId: Id) => get(phasePath(phaseId), (body) => PhaseSchema.parse(body)),
    evaluatePhase: (input: EvaluatePhase) => request('POST', '/phases/evaluate', (body) => PhaseEvaluationSchema.parse(body), input),
    publishPhase: (mutation: Mutation<PhaseDraft>) =>
      mutate('PUT', phasePath(mutation.payload.id), mutation, (body) => PublishedPhaseSchema.parse(body)),
    updateWorkouts: (phaseId: Id, mutation: UpdateWorkouts) =>
      mutate('PATCH', `${phasePath(phaseId)}/workouts`, mutation, (body) => UpdatedWorkoutsSchema.parse(body)),
    getWorkout: (ref: OccurrenceRef) => get(workoutPath(ref), (body) => PlannedWorkoutSchema.parse(body)),
    getWorkoutComparables: (ref: OccurrenceRef, options: ComparableOptions = {}) =>
      get(`${workoutPath(ref)}/comparables`, (body) => body as ComparableSets, options),
    rescheduleWorkout: (ref: OccurrenceRef, mutation: RescheduleWorkout) =>
      mutate('POST', `${workoutPath(ref)}/reschedule`, mutation, (body) => ChangedWorkoutSchema.parse(body)),
    skipWorkout: (ref: OccurrenceRef, mutation: SkipWorkout) =>
      mutate('POST', `${workoutPath(ref)}/skip`, mutation, (body) => ChangedWorkoutSchema.parse(body)),
    substituteMovement: (ref: OccurrenceRef, mutation: SubstituteMovement) =>
      mutate('POST', `${workoutPath(ref)}/substitute`, mutation, (body) => ChangedWorkoutSchema.parse(body)),

    // Sessions
    /** Use the returned session's ID: it differs from the requested one when the workout was already under way. */
    startSession: (mutation: StartSession) => mutate('POST', '/sessions', mutation, (body) => StartedSessionSchema.parse(body)),
    listSessions: (page: TimeRange = {}) => get('/sessions', paged(SessionSummarySchema), page),
    getSession: (sessionId: Id, options: { revisions?: boolean } = {}) =>
      get(sessionPath(sessionId), (body) => SessionViewSchema.parse(body), options),
    getWorkoutExceptions: (sessionId: Id) => get(`${sessionPath(sessionId)}/exceptions`, (body) => body as WorkoutExceptions),
    getWorkoutGhosts: (ref: OccurrenceRef) => get(`${workoutPath(ref)}/ghost`, (body) => body as SessionGhosts),
    getSessionGhosts: (sessionId: Id) => get(`${sessionPath(sessionId)}/ghost`, (body) => body as SessionGhosts),
    getSessionComparables: (sessionId: Id, options: ComparableOptions = {}) =>
      get(`${sessionPath(sessionId)}/comparables`, (body) => body as ComparableSets, options),
    getSessionRecords: (sessionId: Id) => get(`${sessionPath(sessionId)}/records`, (body) => body as SessionRecords),
    getExerciseHistory: (exercise: ExerciseId, page: TimeRange = {}) =>
      get(`/exercises/${part(exercise)}/history`, paged(SetResultSchema), page),
    /** An empty payload is "Nailed it". */
    logSet: (sessionId: Id, targetId: Id, mutation: LogSet) =>
      mutate('PUT', setPath(sessionId, targetId), mutation, (body) => SetResultSchema.parse(body)),
    correctSet: (sessionId: Id, targetId: Id, mutation: CorrectSet) =>
      mutate('PATCH', setPath(sessionId, targetId), mutation, (body) => SetResultSchema.parse(body)),
    skipSet: (sessionId: Id, targetId: Id, mutation: SkipSet) =>
      mutate('POST', `${setPath(sessionId, targetId)}/skip`, mutation, (body) => SetResultSchema.parse(body)),
    undoSet: (sessionId: Id, targetId: Id, mutation: UndoSet) =>
      mutate('POST', `${setPath(sessionId, targetId)}/undo`, mutation, (body) => SetResultSchema.parse(body)),
    saveExecution: (sessionId: Id, mutation: SaveExecution) =>
      mutate('PUT', `${sessionPath(sessionId)}/execution`, mutation, (body) => ExecutionStateSchema.parse(body)),
    pauseSession: (sessionId: Id, mutation: PauseSession) =>
      mutate('POST', `${sessionPath(sessionId)}/pause`, mutation, (body) => SessionSchema.parse(body)),
    resumeSession: (sessionId: Id, mutation: PauseSession) =>
      mutate('POST', `${sessionPath(sessionId)}/resume`, mutation, (body) => SessionSchema.parse(body)),
    completeSession: (sessionId: Id, mutation: EndSession) =>
      mutate('POST', `${sessionPath(sessionId)}/complete`, mutation, (body) => SessionSchema.parse(body)),
    /** "Leave it". */
    abandonSession: (sessionId: Id, mutation: EndSession) =>
      mutate('POST', `${sessionPath(sessionId)}/abandon`, mutation, (body) => SessionSchema.parse(body)),
    annotateSession: (sessionId: Id, mutation: AnnotateSession) =>
      mutate('PATCH', sessionPath(sessionId), mutation, (body) => SessionSchema.parse(body)),

    // Body measurements
    /** By observation date, newest first unless `order` is `asc`. */
    listBodyMetrics: (kind: MetricKind, page: PageRequest = {}) => get('/metrics', paged(BodyMetricSchema), { kind, ...page }),
    getLatestBodyWeight: (on: LocalDate) =>
      get(
        '/metrics/latest-body-weight',
        (body) => BodyMetricSchema.nullable().parse((body as { metric: unknown }).metric),
        { on },
      ),
    logBodyMetric: (mutation: LogMetric) => mutate('POST', '/metrics', mutation, (body) => BodyMetricSchema.parse(body)),
    correctBodyMetric: (metricId: Id, mutation: CorrectMetric) =>
      mutate('PATCH', `/metrics/${part(metricId)}`, mutation, (body) => BodyMetricSchema.parse(body)),
    voidBodyMetric: (metricId: Id, mutation: VoidMetric) =>
      mutate('POST', `/metrics/${part(metricId)}/void`, mutation, (body) => BodyMetricSchema.parse(body)),

    // Progress. Figures arrive as analytics envelopes; render `display.text` as is.
    getProgress: (query: { phaseId?: Id | undefined } = {}) => get('/progress', (body) => body as ProgressOverview, query),
    getTrends: (query: TrendsRequest = {}) => get('/progress/trends', (body) => body as TrendReport, { ...query }),
    getExerciseProgress: (exercise: ExerciseId, { phaseId, pinReps, pinLoad }: ExerciseProgressRequest = {}) =>
      get(`/progress/exercises/${part(exercise)}`, (body) => body as ExerciseProgressDetail, {
        phaseId,
        pinReps,
        pinLoadValue: pinLoad?.value,
        pinLoadUnit: pinLoad?.unit,
        pinLoadBasis: pinLoad?.basis,
      }),
  };
}

const paged =
  <T>(schema: { parse(value: unknown): T }) =>
  (body: unknown): Paged<T> => {
    const { items, nextCursor } = body as { items: unknown[]; nextCursor?: string };
    return { items: items.map((item) => schema.parse(item)), ...(nextCursor !== undefined && { nextCursor }) };
  };

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toApiError(status: number, body: unknown): ApiError {
  // API Gateway answers some failures itself, with a different body. Fall back to the status alone.
  const error = ((body as { error?: unknown } | undefined)?.error ?? {}) as Record<string, unknown>;
  const message = typeof error.message === 'string' ? error.message : `Spark answered ${status}`;
  return new ApiError(toFailure(status, error), message);
}

function toFailure(status: number, { code, currentRevision, issues }: Record<string, unknown>): ApiFailure {
  if (status === 401) return { kind: 'unauthenticated' };
  if (status === 403) return { kind: 'forbidden' };
  if (status === 404) return { kind: 'not-found' };
  if (status === 409 && code === 'revision_conflict' && typeof currentRevision === 'number') {
    return { kind: 'revision-conflict', currentRevision };
  }
  if (status === 409 && code === 'operation_conflict') return { kind: 'operation-conflict' };
  if (status === 422) {
    return { kind: 'invalid', issues: ValidationIssueSchema.array().catch([]).parse(issues) };
  }
  return { kind: 'server', status };
}

export interface ProgressPhase {
  id: Id;
  name: string;
  startDate: LocalDate;
  endDate: LocalDate;
  current: boolean;
  week: number | null;
  durationWeeks: number;
}

/** `GET /progress`. */
export interface ProgressOverview extends ProgressSummary {
  phase: ProgressPhase | null;
  phases: ProgressPhase[];
  records: AthleteRecord[];
  projected: StrengthTotal | null;
  achieved: StrengthTotal | null;
  trends: { exercise: ExerciseId; points: { localDate: LocalDate; value: number }[] }[];
}

/** `GET /progress/exercises/{exercise}`. */
export interface ExerciseProgressDetail extends ExerciseAnalytics {
  phases: ProgressPhase[];
  window: { from?: LocalDate; to?: LocalDate } | null;
}

/** Without an exercise: the main lifts and mood. */
export interface TrendsRequest {
  exercise?: ExerciseId | undefined;
  phaseId?: Id | undefined;
}

export interface ExerciseProgressRequest {
  phaseId?: Id | undefined;
  pinReps?: number | undefined;
  pinLoad?: Load | undefined;
}
