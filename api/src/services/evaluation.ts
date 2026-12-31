import { evaluateWorkoutTargets, prepare } from '@spark/analytics';
import { hasErrors, resolveSchedule } from '@spark/domain';
import type { EvaluatePhase, Id, PhaseEvaluation, PlanDiagnostic, UpdateWorkouts, ValidationIssue, Workout } from '@spark/domain';
import { ValidationFailedError } from '../errors';
import type { TenantStore } from '../store/tenantStore';
import { requireProfile, type ServiceContext } from './operations';
import { getPhase, planPublish, updateWorkouts } from './plan';
import { getHeader } from './planState';
import { loadAnalyticsInput, type ReadOptions } from './sessionReads';

/** A large plan can repeat one problem on hundreds of sets. */
export const MAX_DIAGNOSTICS = 200;

const SEVERITY = { error: 0, warning: 1, info: 2 } as const;

/** Without `sensitive`, checks that need body weight say that it is not available, whether or not one is stored. */
async function diagnose(
  store: TenantStore,
  workouts: readonly { path: string; workout: Workout }[],
  now: Date,
  options: ReadOptions,
): Promise<Pick<PhaseEvaluation, 'diagnostics' | 'diagnosticsOmitted'>> {
  const [profile, input] = await Promise.all([requireProfile(store), loadAnalyticsInput(store, now, options)]);
  const data = prepare(input);
  const all = workouts
    .flatMap(({ path, workout }) =>
      evaluateWorkoutTargets(data, workout, profile).map(
        (diagnostic): PlanDiagnostic => ({ ...diagnostic, path: diagnostic.path ? `${path}.${diagnostic.path}` : path }),
      ),
    )
    .sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);
  return { diagnostics: all.slice(0, MAX_DIAGNOSTICS), diagnosticsOmitted: Math.max(0, all.length - MAX_DIAGNOSTICS) };
}

const UNCHECKED = { diagnostics: null, diagnosticsOmitted: 0 };

const staleRevision = (currentRevision: number): ValidationIssue => ({
  path: 'expectedRevision',
  severity: 'error',
  code: 'stale_revision',
  message: `The phase is at revision ${currentRevision}`,
  remediation: 'Reread the phase and reconcile before publishing',
});

/** Checks and previews a publish. Writes nothing. */
export async function evaluatePhase(
  store: TenantStore,
  input: EvaluatePhase,
  ctx: ServiceContext,
  options: ReadOptions = {},
): Promise<PhaseEvaluation> {
  const { issues, phaseId, change, draft } = await planPublish(store, input.payload, ctx);
  const currentRevision = change ? change.header.revision - 1 : phaseId ? ((await getHeader(store, phaseId))?.revision ?? 0) : 0;
  if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) issues.push(staleRevision(currentRevision));
  let checked: Pick<PhaseEvaluation, 'diagnostics' | 'diagnosticsOmitted'> = UNCHECKED;
  if (change && draft) {
    // Only days still ahead can change, so advice about the others would be of no use.
    const locked = new Set(change.summary.preserved.flatMap(({ id, reason }) => (reason === 'athlete-change' ? [] : [id])));
    const ahead = new Set(draft.schedule.flatMap(({ id, workoutId }) => (locked.has(id) ? [] : [workoutId])));
    const workouts = draft.workouts.flatMap((workout, i) => (ahead.has(workout.id) ? [{ path: `workouts[${i}]`, workout }] : []));
    checked = await diagnose(store, workouts, ctx.now, options);
  }
  return { valid: !hasErrors(issues), currentRevision, issues, summary: change?.summary ?? null, ...checked };
}

/** Reads as usual and drops every write, so a service runs all its rules without effect. */
function dryRun(store: TenantStore): TenantStore {
  const discard = () => {};
  return {
    ...store,
    putItem: () => Promise.reject(new Error('A dry run writes nothing')),
    transact: () => Promise.reject(new Error('A dry run writes nothing')),
    withIdempotency: async (_operationId, _payload, run) => run({ put: discard, append: discard, delete: discard, addKeyLookup: discard, deleteKeyLookup: discard }),
  };
}

/** What `updateWorkouts` would answer, in the shape of `evaluatePhase`. Writes nothing. */
export async function evaluateWorkoutChanges(
  store: TenantStore,
  phaseId: string,
  input: { expectedRevision?: number | undefined; payload: UpdateWorkouts['payload'] },
  ctx: ServiceContext,
  options: ReadOptions = {},
): Promise<PhaseEvaluation> {
  const phase = await getPhase(store, phaseId);
  const currentRevision = phase.revision;
  const issues: ValidationIssue[] = [];
  let changed: readonly Id[] | undefined;
  try {
    const mutation = { operationId: 'dry-run', expectedRevision: currentRevision, payload: input.payload };
    const result = await updateWorkouts(dryRun(store), phaseId, mutation, ctx);
    issues.push(...result.issues);
    changed = result.occurrenceIds;
  } catch (error) {
    if (!(error instanceof ValidationFailedError)) throw error;
    issues.push(...error.issues);
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) issues.push(staleRevision(currentRevision));
  const summary = changed && {
    added: [],
    updated: resolveSchedule(phase).flatMap(({ occurrenceId, date }) =>
      changed.includes(occurrenceId) ? [{ id: occurrenceId, date, changed: ['workout' as const] }] : [],
    ),
    removed: [],
    preserved: [],
    unchanged: phase.schedule.length - changed.length,
  };
  const workouts = input.payload.changes.map(({ workout }, i) => ({ path: `payload.changes[${i}].workout`, workout }));
  const checked = changed ? await diagnose(store, workouts, ctx.now, options) : UNCHECKED;
  return { valid: !hasErrors(issues), currentRevision, issues, summary: summary ?? null, ...checked };
}
