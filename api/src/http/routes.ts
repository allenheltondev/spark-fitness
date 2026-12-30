import {
  AnnotateSessionSchema,
  CorrectMetricSchema,
  CorrectSetSchema,
  EndSessionSchema,
  EvaluatePhaseSchema,
  ExerciseIdSchema,
  IdSchema,
  InstantSchema,
  LocalDateSchema,
  LogMetricSchema,
  LogSetSchema,
  MetricKindSchema,
  PauseSessionSchema,
  PublishPhaseSchema,
  RescheduleWorkoutSchema,
  SaveExecutionSchema,
  SCHEMA_VERSION,
  SkipSetSchema,
  SkipWorkoutSchema,
  StartSessionSchema,
  SubstituteMovementSchema,
  UndoSetSchema,
  UpdateWorkoutsSchema,
  validateSchema,
  VoidMetricSchema,
} from '@spark/domain';
import type { z } from 'zod';
import { PERMISSIONS } from '../auth/principal';
import { invalid, NotFoundError, ValidationFailedError } from '../errors';
import { getCalendar, getToday } from '../services/calendar';
import {
  evaluatePhase,
  getPhase,
  getWorkout,
  getWorkoutsOn,
  listPhases,
  publishPhase,
  rescheduleWorkout,
  skipWorkout,
  substituteMovement,
  updateWorkouts,
} from '../services/plan';
import {
  correctBodyMetric,
  getLatestBodyWeight,
  listBodyMetrics,
  logBodyMetric,
  voidBodyMetric,
} from '../services/metrics';
import { getProfile, updateProfile, UpdateProfileSchema } from '../services/profile';
import { listRecords, RecordTypeSchema } from '../services/records';
import {
  getExerciseHistory,
  getSession,
  getSessionComparables,
  getSessionRecords,
  getWorkoutComparables,
  getWorkoutExceptions,
  listSessions,
} from '../services/sessionReads';
import {
  abandonSession,
  annotateSession,
  completeSession,
  correctSetResult,
  logSetResult,
  pauseSession,
  resumeSession,
  saveExecutionState,
  skipSet,
  startSession,
  undoSetResult,
} from '../services/sessions';
import type { RequestContext, Route } from './router';

const { read, plan, sensitive } = PERMISSIONS;

/** Checks one path or query value and names it in the 422. */
function parse<S extends z.ZodType>(name: string, schema: S, value: unknown): z.output<S> {
  const result = validateSchema(schema, value);
  if (!result.ok) throw new ValidationFailedError(result.issues.map((issue) => ({ ...issue, path: name })));
  return result.value;
}

const canSeePrivate = ({ principal }: RequestContext) => ({ sensitive: principal.permissions.has(sensitive) });
const occurrence = ({ params }: RequestContext) => ({
  phaseId: parse('phaseId', IdSchema, params.phaseId),
  occurrenceId: parse('occurrenceId', IdSchema, params.occurrenceId),
});
const sessionId = ({ params }: RequestContext) => parse('sessionId', IdSchema, params.sessionId);
const targetId = ({ params }: RequestContext) => parse('targetId', IdSchema, params.targetId);
const slot = ({ query }: RequestContext) => ({
  targetId: parse('targetId', IdSchema.optional(), query.targetId),
  exercise: parse('exercise', ExerciseIdSchema.optional(), query.exercise),
});
/** Newest first unless `order=asc`, within optional instants. */
const newestFirst = ({ query, page }: RequestContext) => {
  const from = parse('from', InstantSchema.optional(), query.from);
  const to = parse('to', InstantSchema.optional(), query.to);
  return { ...page(), descending: query.order !== 'asc', ...(from && { from }), ...(to && { to }) };
};

const planRoutes: readonly Route[] = [
  { method: 'GET', path: '/today', permissions: [read], handle: async (c) => ({ body: await getToday(c.store, c.now, canSeePrivate(c)) }) },
  {
    method: 'GET',
    path: '/calendar',
    permissions: [read],
    handle: async ({ store, query, now }) => {
      const range = { from: parse('from', LocalDateSchema, query.from), to: parse('to', LocalDateSchema, query.to) };
      return { body: await getCalendar(store, range, now) };
    },
  },
  {
    method: 'GET',
    path: '/workouts',
    permissions: [read],
    handle: async ({ store, query, now }) => ({
      body: { items: await getWorkoutsOn(store, parse('date', LocalDateSchema, query.date), now) },
    }),
  },
  { method: 'GET', path: '/phases', permissions: [read], handle: async ({ store, page }) => ({ body: await listPhases(store, page()) }) },
  {
    method: 'POST',
    path: '/phases/evaluate',
    permissions: [read],
    handle: async ({ store, body, service }) => ({ body: await evaluatePhase(store, body(EvaluatePhaseSchema), service) }),
  },
  {
    method: 'GET',
    path: '/phases/{phaseId}',
    permissions: [read],
    handle: async ({ store, params }) => ({ body: await getPhase(store, parse('phaseId', IdSchema, params.phaseId)) }),
  },
  {
    method: 'PUT',
    path: '/phases/{phaseId}',
    permissions: [plan],
    handle: async ({ store, params, body, service }) => {
      const input = body(PublishPhaseSchema);
      if ((input.payload as { id?: unknown } | null)?.id !== params.phaseId) {
        throw invalid('id', 'id_mismatch', 'The phase ID differs from the one in the path', 'Send the draft to its own path');
      }
      return { body: await publishPhase(store, input, service) };
    },
  },
  {
    method: 'PATCH',
    path: '/phases/{phaseId}/workouts',
    permissions: [plan],
    handle: async ({ store, params, body, service }) => ({
      body: await updateWorkouts(store, parse('phaseId', IdSchema, params.phaseId), body(UpdateWorkoutsSchema), service),
    }),
  },
  {
    method: 'GET',
    path: '/phases/{phaseId}/workouts/{occurrenceId}',
    permissions: [read],
    handle: async (c) => ({ body: await getWorkout(c.store, occurrence(c), c.now) }),
  },
  {
    method: 'GET',
    path: '/phases/{phaseId}/workouts/{occurrenceId}/comparables',
    permissions: [read],
    handle: async (c) => ({ body: await getWorkoutComparables(c.store, { ...occurrence(c), ...slot(c) }, c.now, canSeePrivate(c)) }),
  },
  {
    method: 'POST',
    path: '/phases/{phaseId}/workouts/{occurrenceId}/reschedule',
    permissions: [plan],
    handle: async (c) => ({ body: await rescheduleWorkout(c.store, occurrence(c), c.body(RescheduleWorkoutSchema), c.service) }),
  },
  {
    method: 'POST',
    path: '/phases/{phaseId}/workouts/{occurrenceId}/skip',
    permissions: [plan],
    handle: async (c) => ({ body: await skipWorkout(c.store, occurrence(c), c.body(SkipWorkoutSchema), c.service) }),
  },
  {
    method: 'POST',
    path: '/phases/{phaseId}/workouts/{occurrenceId}/substitute',
    permissions: [plan],
    handle: async (c) => ({ body: await substituteMovement(c.store, occurrence(c), c.body(SubstituteMovementSchema), c.service) }),
  },
];

/** A mutation only the athlete's own app may send. */
const log = (method: Route['method'], path: string, run: (context: RequestContext) => Promise<unknown>): Route => ({
  method,
  path,
  permissions: [plan],
  athleteOnly: true,
  handle: async (context) => ({ body: await run(context) }),
});

const sessionRoutes: readonly Route[] = [
  {
    method: 'GET',
    path: '/sessions',
    permissions: [read],
    handle: async (c) => ({ body: await listSessions(c.store, newestFirst(c)) }),
  },
  {
    method: 'GET',
    path: '/sessions/{sessionId}',
    permissions: [read],
    handle: async (c) => ({
      body: await getSession(c.store, sessionId(c), { ...canSeePrivate(c), revisions: c.query.revisions === 'true' }),
    }),
  },
  {
    method: 'GET',
    path: '/sessions/{sessionId}/exceptions',
    permissions: [read],
    handle: async (c) => ({ body: await getWorkoutExceptions(c.store, sessionId(c), canSeePrivate(c)) }),
  },
  {
    method: 'GET',
    path: '/sessions/{sessionId}/comparables',
    permissions: [read],
    handle: async (c) => ({ body: await getSessionComparables(c.store, { sessionId: sessionId(c), ...slot(c) }, c.now, canSeePrivate(c)) }),
  },
  {
    method: 'GET',
    path: '/sessions/{sessionId}/records',
    permissions: [read],
    handle: async (c) => ({ body: await getSessionRecords(c.store, sessionId(c), c.now, canSeePrivate(c)) }),
  },
  {
    method: 'GET',
    path: '/exercises/{exercise}/history',
    permissions: [read],
    handle: async (c) => ({
      body: await getExerciseHistory(c.store, parse('exercise', ExerciseIdSchema, c.params.exercise), {
        ...newestFirst(c),
        ...canSeePrivate(c),
      }),
    }),
  },
  log('POST', '/sessions', (c) => startSession(c.store, c.body(StartSessionSchema), c.service)),
  log('PATCH', '/sessions/{sessionId}', (c) => annotateSession(c.store, sessionId(c), c.body(AnnotateSessionSchema))),
  log('POST', '/sessions/{sessionId}/pause', (c) => pauseSession(c.store, sessionId(c), c.body(PauseSessionSchema), c.service)),
  log('POST', '/sessions/{sessionId}/resume', (c) => resumeSession(c.store, sessionId(c), c.body(PauseSessionSchema), c.service)),
  log('POST', '/sessions/{sessionId}/complete', (c) => completeSession(c.store, sessionId(c), c.body(EndSessionSchema), c.service)),
  log('POST', '/sessions/{sessionId}/abandon', (c) => abandonSession(c.store, sessionId(c), c.body(EndSessionSchema), c.service)),
  log('PUT', '/sessions/{sessionId}/execution', (c) =>
    saveExecutionState(c.store, sessionId(c), c.body(SaveExecutionSchema), c.service),
  ),
  log('PUT', '/sessions/{sessionId}/sets/{targetId}', (c) =>
    logSetResult(c.store, sessionId(c), targetId(c), c.body(LogSetSchema), c.service),
  ),
  log('PATCH', '/sessions/{sessionId}/sets/{targetId}', (c) =>
    correctSetResult(c.store, sessionId(c), targetId(c), c.body(CorrectSetSchema), c.service),
  ),
  log('POST', '/sessions/{sessionId}/sets/{targetId}/skip', (c) =>
    skipSet(c.store, sessionId(c), targetId(c), c.body(SkipSetSchema), c.service),
  ),
  log('POST', '/sessions/{sessionId}/sets/{targetId}/undo', (c) =>
    undoSetResult(c.store, sessionId(c), targetId(c), c.body(UndoSetSchema), c.service),
  ),
];

export const routes: readonly Route[] = [
  {
    method: 'GET',
    path: '/health',
    public: true,
    handle: () => Promise.resolve({ body: { status: 'ok', schemaVersion: SCHEMA_VERSION } }),
  },
  {
    method: 'GET',
    path: '/me',
    permissions: [read],
    handle: async (c) => ({
      body: {
        subject: c.principal.subject,
        permissions: [...c.principal.permissions],
        profile: (await getProfile(c.store, canSeePrivate(c))) ?? null,
      },
    }),
  },
  {
    method: 'GET',
    path: '/profile',
    permissions: [read],
    handle: async (c) => {
      const profile = await getProfile(c.store, canSeePrivate(c));
      if (!profile) throw new NotFoundError('No profile yet. Create one with expectedRevision 0');
      return { body: profile };
    },
  },
  {
    method: 'PUT',
    path: '/profile',
    permissions: [plan],
    handle: async (c) => ({ body: await updateProfile(c.store, c.body(UpdateProfileSchema), c.now, canSeePrivate(c)) }),
  },
  {
    method: 'GET',
    path: '/records/{type}',
    permissions: [read, sensitive],
    handle: async ({ store, params, page }) => {
      return { body: await listRecords(store, parse('type', RecordTypeSchema, params.type), page()) };
    },
  },
  {
    method: 'GET',
    path: '/export',
    permissions: [read, sensitive],
    handle: async ({ store }) => ({ body: await store.exportAll() }),
  },
  ...planRoutes,
  ...sessionRoutes,
  ...metricRoutes(),
];

/** Body measurements. Reading needs `sensitive`; writing also needs Spark's own client. */
function metricRoutes(): readonly Route[] {
  const metricId = ({ params }: RequestContext) => parse('metricId', IdSchema, params.metricId);
  const write = (method: Route['method'], path: string, run: (context: RequestContext) => Promise<unknown>): Route => ({
    method,
    path,
    permissions: [plan, sensitive],
    athleteOnly: true,
    handle: async (context) => ({ body: await run(context) }),
  });
  return [
    {
      method: 'GET',
      path: '/metrics',
      permissions: [read, sensitive],
      handle: async ({ store, query, page }) => {
        const kind = parse('kind', MetricKindSchema, query.kind);
        return { body: await listBodyMetrics(store, { ...page(), kind, descending: query.order !== 'asc' }) };
      },
    },
    {
      method: 'GET',
      path: '/metrics/latest-body-weight',
      permissions: [read, sensitive],
      handle: async ({ store, query }) => {
        const on = parse('on', LocalDateSchema, query.on);
        const asOf = parse('asOf', InstantSchema.optional(), query.asOf);
        return { body: { metric: await getLatestBodyWeight(store, { on, ...(asOf && { asOf }) }) } };
      },
    },
    write('POST', '/metrics', (c) => logBodyMetric(c.store, c.body(LogMetricSchema), c.service)),
    write('PATCH', '/metrics/{metricId}', (c) => correctBodyMetric(c.store, metricId(c), c.body(CorrectMetricSchema), c.service)),
    write('POST', '/metrics/{metricId}/void', (c) => voidBodyMetric(c.store, metricId(c), c.body(VoidMetricSchema), c.service)),
  ];
}
