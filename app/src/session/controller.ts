import {
  flattenWorkout,
  markBlockStart,
  reduceTraining,
  type ActualSet,
  type Id,
  type SessionView,
  type SetResult,
  type TrainingEvent,
  type TrainingState,
  type WorkoutStep,
} from '@spark/domain';
import { localTraining, type OfflineEngine, type SyncStatus } from '../offline/engine';
import { presentSession, sameResult, trainingState } from '../offline/present';
import type { Change, LocalTraining, SessionRecord } from '../offline/types';
import { exerciseName } from '../workout/format';
import { describeResult } from './format';

export interface TrainingSnapshot {
  state: TrainingState;
  /** The session with unsent work on top. */
  view: SessionView;
  /** Milliseconds since the epoch when this was made, so that a fresh timer is not read with an old clock. */
  at: number;
  sync: SyncStatus;
}

export interface TrainingOptions {
  engine: OfflineEngine;
  sessionId: Id;
  now?: () => Date;
}

/** One session on screen. A tap becomes a new training state and the changes that the engine stores and sends. */
export class TrainingController {
  readonly steps: readonly WorkoutStep[];
  readonly engine: OfflineEngine;
  private readonly sessionId: Id;
  private readonly now: () => Date;
  private snapshot: TrainingSnapshot;
  private record: SessionRecord;

  /** The engine must already know the session. */
  constructor({ engine, sessionId, now = () => new Date() }: TrainingOptions) {
    this.engine = engine;
    this.sessionId = sessionId;
    this.now = now;
    this.record = engine.session(sessionId)!;
    this.steps = flattenWorkout(this.record.view.session.prescription);
    this.snapshot = this.read();
  }

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    // The engine may have moved on between the first render and this.
    this.snapshot = this.read();
    return this.engine.subscribe(() => {
      this.snapshot = this.read();
      listener();
    });
  };

  /** Saves the first position, so that the API knows when the first block began. */
  start(): void {
    const { view } = this.record;
    const saved = view.execution ?? this.engine.entriesOf(this.record.id).find(({ change }) => change.kind === 'execution');
    if (saved || view.session.status !== 'active') return;
    const at = this.now().toISOString();
    const kept = this.training();
    const state = markBlockStart(trainingState(view, kept, this.steps), at);
    const training = { ...kept, ...(state.blockStarts && { blockStarts: state.blockStarts }) };
    this.engine.add(this.sessionId, [this.cursor(training.execution, training.blockStarts)], { training, at: training.at });
  }

  private read(): TrainingSnapshot {
    // Gone after sign-out, while this screen closes.
    this.record = this.engine.session(this.sessionId) ?? this.record;
    const { view, training } = this.record;
    return {
      state: trainingState(view, training, this.steps),
      view: presentSession(this.record, this.engine.entriesOf(this.record.id)),
      at: this.now().getTime(),
      sync: this.engine.getStatus(),
    };
  }

  private training = (): LocalTraining => this.record.training ?? localTraining(this.record.view);

  /** `seen` is the set as it was when the athlete began to edit it, if that was not just now. */
  dispatch(event: TrainingEvent, seen?: { result: SetResult | undefined }): void {
    const { state: latest, view } = this.read();
    const targetId = targetOf(event, latest);
    // Another version arrived meanwhile. This edit builds on the older one, so the API has to refuse it.
    const stale = seen !== undefined && targetId !== undefined && !sameResult(seen.result ?? null, latest.results[targetId] ?? null);
    const before = stale ? { ...latest, results: withSet(latest.results, targetId, seen.result) } : latest;
    const now = this.now();
    let state = reduceTraining(before, event, { steps: this.steps, sessionId: this.record.id, now });
    if (state === before) return;
    // An ended session has no cursor left to move, but its sets can still be put right.
    if (view.session.status !== 'active') state = { ...state, execution: before.execution };

    const changes: { change: Change; label: string; revision?: number }[] = [];
    const training = this.training();
    const sets = { ...training.sets };
    if (targetId) {
      const result = state.results[targetId];
      const change = setChange(event, targetId);
      const revision = Math.max(0, (before.revisions[targetId] ?? 0) - (stale ? 1 : 0));
      if (change) changes.push({ change, label: `${this.setName(targetId)}: ${result ? describeResult(result) : 'not logged'}`, revision });
      sets[targetId] = { revision: state.revisions[targetId]!, ...(result && { result }) };
    }
    if (event.type === 'pause') changes.push({ change: { kind: 'pause' }, label: 'A pause' });
    if (event.type === 'resume') changes.push({ change: { kind: 'resume' }, label: 'The end of a pause' });

    const { name } = view.session.prescription;
    const finishes = state.execution.stage === 'finished' && before.execution.stage !== 'finished';
    const moved = state.execution !== before.execution;
    const blockStarts = state.blockStarts && [...state.blockStarts];
    if (finishes) changes.push({ change: { kind: 'complete', ...(blockStarts && { blockStarts }) }, label: `Finish of ${name}` });
    else if (moved) changes.push(this.cursor(state.execution, blockStarts));
    const at = now.toISOString();
    this.engine.add(this.sessionId, changes, {
      training: {
        ...training,
        sets,
        lastTargetId: state.lastTargetId,
        ...(blockStarts && { blockStarts }),
        ...(moved && { execution: state.execution, at }),
      },
      at,
    });
  }

  /** `Bench press, round 1`. */
  setName(targetId: Id): string {
    const step = this.steps.find((candidate) => candidate.targetId === targetId);
    return step ? `${exerciseName(step.target.exercise)}, ${step.blockType === 'solo' ? 'set' : 'round'} ${step.round}` : 'A set';
  }

  private cursor(state: LocalTraining['execution'], blockStarts?: LocalTraining['blockStarts']) {
    const blockId = state.stage === 'working' ? state.position.blockId : undefined;
    const reached = [
      ...(this.record.view.execution?.blockStarts ?? []).map((start) => start.blockId),
      ...this.engine.entriesOf(this.record.id).flatMap(({ change }) =>
        change.kind === 'execution' && change.milestone && change.state.stage !== 'finished' ? [change.state.position.blockId] : [],
      ),
    ];
    const milestone = blockId !== undefined && !reached.includes(blockId);
    const change = { kind: 'execution' as const, state, milestone, ...(blockStarts && { blockStarts: [...blockStarts] }) };
    return { change, label: 'Your place in the workout' };
  }

  /** Finish again after a refused end, or leave without finishing. What was logged is kept. */
  end(kind: 'complete' | 'abandon'): void {
    this.engine.end(this.sessionId, kind);
  }
}

function withSet(results: TrainingState['results'], targetId: Id, result: SetResult | undefined): TrainingState['results'] {
  const { [targetId]: _, ...others } = results;
  return result ? { ...others, [targetId]: result } : others;
}

function setChange(event: TrainingEvent, targetId: Id): Change | undefined {
  switch (event.type) {
    case 'log':
      return { kind: 'log', targetId, ...(event.actual && { actual: event.actual satisfies ActualSet }) };
    case 'correct':
      return { kind: 'correct', targetId, actual: event.actual };
    case 'skip-set':
      return { kind: 'skip', targetId };
    case 'undo':
      return { kind: 'undo', targetId };
    default:
      return undefined;
  }
}

function targetOf(event: TrainingEvent, { execution }: TrainingState): Id | undefined {
  const current = execution.stage === 'finished' ? undefined : execution.position.targetId;
  if (event.type === 'log' || event.type === 'skip-set') return event.targetId ?? current;
  return event.type === 'correct' || event.type === 'undo' ? event.targetId : undefined;
}
