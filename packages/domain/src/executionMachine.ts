import type { ExecutionInput, Timer } from './execution';
import { applyActual } from './logging';
import type { ActualSet, SessionView } from './logging';
import { SCHEMA_VERSION } from './primitives';
import type { Id, Instant } from './primitives';
import { correctResult } from './results';
import { mergeBlockStarts, SetResultSchema } from './session';
import type { BlockStart, SetResult } from './session';
import { findStep, stepPosition } from './steps';
import type { WorkoutStep } from './steps';

/** Everything the training screen shows, apart from the prescription and the time. */
export interface TrainingState {
  execution: ExecutionInput;
  /** The result that counts for each logged or skipped set. */
  results: Readonly<Record<Id, SetResult>>;
  /** Latest revision of each set ever logged, undone ones included. */
  revisions: Readonly<Record<Id, number>>;
  /** The set just logged or skipped here. Undo and effort refer to it. */
  lastTargetId?: Id | undefined;
  /** When each block was first reached. Only ever grows. */
  blockStarts?: readonly BlockStart[] | undefined;
}

export type TrainingEvent =
  /** "Nailed it" without `actual`. Logs the current set unless another is named. */
  | { type: 'log'; actual?: ActualSet | undefined; targetId?: Id | undefined }
  | { type: 'skip-set'; targetId?: Id | undefined }
  | { type: 'correct'; targetId: Id; actual: ActualSet }
  /** Back to unlogged, with the cursor on that set. */
  | { type: 'undo'; targetId: Id }
  /** Start the next set now. */
  | { type: 'end-rest' }
  /** The deadline passed. The expired timer stays, so the screen can say so. */
  | { type: 'rest-over' }
  | { type: 'extend-rest'; seconds: number }
  | { type: 'start-interval' }
  | { type: 'stop-interval' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'go-to'; targetId: Id }
  /** Leave the current set open and move to the next one. It comes round again at the end. */
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'finish' };

export interface TrainingContext {
  /** From `flattenWorkout`. */
  steps: readonly WorkoutStep[];
  sessionId: Id;
  now: Date;
}

/** From the wall clock, so it is right after a reload or a suspended tab. Never negative. */
export function timerRemainingMs(timer: Timer, nowMs: number): number {
  if (timer.state === 'paused') return timer.remainingMs;
  // A clock that jumps back must not lengthen the timer.
  return Math.min(Math.max(Date.parse(timer.deadline) - nowMs, 0), timer.durationSeconds * 1000);
}

/** The first set without a result after `after`, then from the top. */
export function nextOpenStep(
  steps: readonly WorkoutStep[],
  results: TrainingState['results'],
  after = -1,
): WorkoutStep | undefined {
  return [...steps.slice(after + 1), ...steps.slice(0, after + 1)].find((step) => !results[step.targetId]);
}

export function previousOpenStep(state: TrainingState, steps: readonly WorkoutStep[]): WorkoutStep | undefined {
  const current = currentStep(state, steps);
  return current && steps.slice(0, current.index).findLast((step) => !state.results[step.targetId]);
}

/** While resting, the step that comes next. */
export function currentStep({ execution }: TrainingState, steps: readonly WorkoutStep[]): WorkoutStep | undefined {
  return execution.stage === 'finished' ? undefined : findStep(steps, execution.position);
}

/** Resumes the server's copy of a session, or starts at the first open set. */
export function trainingStateOf(view: SessionView, steps: readonly WorkoutStep[]): TrainingState {
  const results = Object.fromEntries(view.results.map((result) => [result.targetId, result]));
  const execution = view.execution ? executionInput(view.execution) : at(nextOpenStep(steps, results));
  const blockStarts = mergeBlockStarts(view.session.blockStarts, view.execution?.blockStarts);
  return settleTraining(
    { execution, results, revisions: view.setRevisions, ...(blockStarts.length > 0 && { blockStarts }) },
    steps,
  );
}

/** Starts the timing of the block being worked in, once. Returns the same object otherwise. */
export function markBlockStart(state: TrainingState, at: Instant): TrainingState {
  const { execution, blockStarts = [] } = state;
  if (execution.stage !== 'working' || execution.pausedAt !== undefined) return state;
  const { blockId } = execution.position;
  if (blockStarts.some((start) => start.blockId === blockId)) return state;
  return { ...state, blockStarts: mergeBlockStarts(blockStarts, [{ blockId, startedAt: at }]) };
}

/** Moves a cursor off a set that already has a result, such as one logged on another device. */
export function settleTraining(state: TrainingState, steps: readonly WorkoutStep[]): TrainingState {
  const { execution, results } = state;
  if (execution.stage === 'finished') return state;
  const current = currentStep(state, steps);
  if (current && !results[current.targetId]) return state;
  const next = nextOpenStep(steps, results, current?.index);
  if (!next) return { ...state, execution: { stage: 'finished' } };
  if (execution.stage === 'resting') return { ...state, execution: { ...execution, position: stepPosition(next) } };
  return { ...state, execution: { ...at(next), ...(execution.pausedAt && { pausedAt: execution.pausedAt }) } };
}

/** Drops what the server adds. */
export function executionInput(state: NonNullable<SessionView['execution']>): ExecutionInput {
  const { schemaVersion: _, sessionId: __, revision: ___, updatedAt: ____, blockStarts: _____, ...input } = state;
  return input;
}

/** Pure. Returns the same object when the event does not apply. Only `log` and `correct` record work. */
export function reduceTraining(state: TrainingState, event: TrainingEvent, context: TrainingContext): TrainingState {
  const next = applyEvent(state, event, context);
  if (next === state) return state;
  // A rest that ran out unseen, such as with the app closed, still ended at its deadline.
  const timer = state.execution.stage === 'resting' && event.type === 'rest-over' ? state.execution.timer : undefined;
  const at = timer?.state === 'running' ? timer.deadline : context.now.toISOString();
  return markBlockStart(markRoundStart(state, next, event, at, context), at);
}

/** When the round being worked in began. The first one begins with its block. */
function roundStart({ execution, blockStarts }: TrainingState): Instant | undefined {
  if (execution.stage === 'finished') return undefined;
  if (execution.roundStartedAt || execution.stage === 'resting' || execution.position.round > 1) return execution.roundStartedAt;
  return blockStarts?.find(({ blockId }) => blockId === execution.position.blockId)?.startedAt;
}

/** Keeps the clock of an interval block: a new round starts it, and a pause stops it. */
function markRoundStart(before: TrainingState, next: TrainingState, event: TrainingEvent, at: Instant, { steps, now }: TrainingContext): TrainingState {
  const { execution } = next;
  if (execution === before.execution || execution.stage === 'finished') return next;
  const step = findStep(steps, execution.position);
  if (step?.intervalSeconds === undefined) return next;

  const from = before.execution;
  const sameRound = from.stage !== 'finished' && from.position.blockId === step.blockId && from.position.round === step.round;
  let started = sameRound ? roundStart(before) : undefined;
  if (started !== undefined && event.type === 'resume' && from.stage !== 'finished' && from.pausedAt) {
    started = new Date(Date.parse(started) + Math.max(0, now.getTime() - Date.parse(from.pausedAt))).toISOString();
  }
  if (execution.stage === 'resting') {
    // More rest before a round puts off its start.
    if (event.type === 'extend-rest' && step.movementIndex === 0) started = undefined;
  } else started ??= at;
  const { roundStartedAt: _, ...rest } = execution;
  return { ...next, execution: { ...rest, ...(started !== undefined && { roundStartedAt: started }) } };
}

function applyEvent(state: TrainingState, event: TrainingEvent, context: TrainingContext): TrainingState {
  const { execution } = state;
  const { steps, sessionId, now } = context;
  const recordedAt = now.toISOString();
  const current = currentStep(state, steps);

  const write = (targetId: Id, change: (step: WorkoutStep, previous: SetResult | undefined) => SetResult): TrainingState => {
    const step = steps.find((candidate) => candidate.targetId === targetId);
    if (!step) return state;
    const revision = (state.revisions[targetId] ?? 0) + 1;
    const result = { ...change(step, state.results[targetId]), revision };
    const { [targetId]: _, ...others } = state.results;
    return {
      ...state,
      results: result.status === 'voided' ? others : { ...others, [targetId]: result },
      revisions: { ...state.revisions, [targetId]: revision },
    };
  };
  /** Moves on only when the set was the current one. */
  const complete = (targetId: Id, change: Parameters<typeof write>[1]): TrainingState => {
    const next = write(targetId, change);
    if (next === state) return state;
    const done = { ...next, lastTargetId: targetId };
    return current?.targetId === targetId ? { ...done, execution: advance(done, current, context) } : done;
  };
  const go = (step: WorkoutStep | undefined) => (step ? { ...state, execution: at(step) } : state);

  // While paused the workout only resumes, ends or has its record put right.
  const paused = execution.stage !== 'finished' && execution.pausedAt !== undefined;
  if (paused && !['resume', 'finish', 'undo', 'correct'].includes(event.type)) return state;

  switch (event.type) {
    case 'log': {
      const targetId = event.targetId ?? current?.targetId;
      if (!targetId) return state;
      return complete(targetId, ({ target }) =>
        applyActual({ target, sessionId, actual: event.actual, completedAt: recordedAt, recordedAt }),
      );
    }
    case 'skip-set': {
      const targetId = event.targetId ?? current?.targetId;
      if (!targetId) return state;
      return complete(targetId, ({ target }) =>
        SetResultSchema.parse({
          schemaVersion: SCHEMA_VERSION,
          id: target.id,
          revision: 1,
          sessionId,
          targetId: target.id,
          exercise: target.exercise,
          status: 'skipped',
          recordedAt,
        }),
      );
    }
    case 'correct':
      if (!state.results[event.targetId]) return state;
      return write(event.targetId, ({ target }, previous) =>
        applyActual({ target, sessionId, previous, actual: event.actual, completedAt: recordedAt, recordedAt }),
      );
    case 'undo': {
      if (!state.results[event.targetId]) return state;
      const next = write(event.targetId, (_, previous) => correctResult(previous!, { status: 'voided' }, recordedAt));
      const step = steps.find(({ targetId }) => targetId === event.targetId)!;
      return {
        ...next,
        lastTargetId: undefined,
        execution: { ...at(step), ...(paused && { pausedAt: execution.pausedAt }) },
      };
    }
    case 'end-rest':
      if (execution.stage !== 'resting') return state;
      return { ...state, execution: { stage: 'working', position: execution.position } };
    case 'rest-over':
      if (execution.stage !== 'resting' || timerRemainingMs(execution.timer, now.getTime()) > 0) return state;
      return { ...state, execution: { ...execution, stage: 'working' } };
    case 'extend-rest': {
      if (execution.stage === 'finished' || execution.timer?.kind !== 'rest') return state;
      // Extending from an expired rest starts from now, not from the old deadline.
      const remaining = timerRemainingMs(execution.timer, now.getTime()) + event.seconds * 1000;
      const durationSeconds = execution.timer.durationSeconds + event.seconds;
      return { ...state, execution: { ...execution, stage: 'resting', timer: running('rest', durationSeconds, remaining, now) } };
    }
    case 'start-interval':
      if (execution.stage !== 'working') return state;
      return { ...state, execution: { ...execution, ...interval(current, now) } };
    case 'stop-interval':
      if (execution.stage !== 'working' || execution.timer?.kind !== 'interval') return state;
      return { ...state, execution: { stage: 'working', position: execution.position } };
    case 'pause': {
      if (execution.stage === 'finished') return state;
      const { timer } = execution;
      if (!timer) return { ...state, execution: { ...execution, pausedAt: recordedAt } };
      const remainingMs = Math.round(timerRemainingMs(timer, now.getTime()));
      const held: Timer = { state: 'paused', kind: timer.kind, durationSeconds: timer.durationSeconds, remainingMs };
      return { ...state, execution: { ...execution, timer: held, pausedAt: recordedAt } };
    }
    case 'resume': {
      if (execution.stage === 'finished' || !paused) return state;
      const { pausedAt: _, ...rest } = execution;
      if (rest.timer?.state !== 'paused') return { ...state, execution: rest };
      const { kind, durationSeconds, remainingMs } = rest.timer;
      return { ...state, execution: { ...rest, timer: running(kind, durationSeconds, remainingMs, now) } };
    }
    case 'go-to':
      return go(steps.find(({ targetId }) => targetId === event.targetId && !state.results[targetId]));
    case 'next': {
      const step = current && nextOpenStep(steps, state.results, current.index);
      return step === current ? state : go(step);
    }
    case 'previous':
      return go(previousOpenStep(state, steps));
    case 'finish':
      return execution.stage === 'finished' ? state : { ...state, execution: { stage: 'finished' } };
  }
}

function at(step: WorkoutStep | undefined): ExecutionInput {
  return step ? { stage: 'working', position: stepPosition(step) } : { stage: 'finished' };
}

/** The prescribed rest after `from` leads to the next open set. */
function advance(state: TrainingState, from: WorkoutStep, { steps, now }: TrainingContext): ExecutionInput {
  const next = nextOpenStep(steps, state.results, from.index);
  const started = roundStart(state);
  let { seconds } = from.restAfter;
  if (from.intervalSeconds !== undefined && from.endsRound && next?.blockId === from.blockId && started !== undefined) {
    // What is left of the interval. Someone who has fallen behind starts the next round now.
    const left = from.intervalSeconds - (now.getTime() - Date.parse(started)) / 1000;
    seconds = Math.min(Math.max(left, 0), from.intervalSeconds);
  }
  if (!next || seconds === 0) return at(next);
  return { stage: 'resting', position: stepPosition(next), timer: running('rest', seconds, seconds * 1000, now) };
}

function running(kind: Timer['kind'], durationSeconds: number, remainingMs: number, now: Date): Timer {
  return { state: 'running', kind, durationSeconds, deadline: new Date(now.getTime() + remainingMs).toISOString() };
}

function interval(step: WorkoutStep | undefined, now: Date): { timer?: Timer } {
  const seconds = step?.target.durationSeconds;
  return seconds === undefined ? {} : { timer: running('interval', seconds, seconds * 1000, now) };
}
