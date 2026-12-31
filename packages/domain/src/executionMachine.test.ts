import { describe, expect, it } from 'vitest';
import {
  currentStep,
  ExecutionInputSchema,
  fixtures,
  flattenWorkout,
  nextOpenStep,
  reduceTraining,
  timerRemainingMs,
  trainingStateOf,
  type SessionView,
  type TrainingEvent,
  type TrainingState,
  type Workout,
} from './index';

const START = Date.parse('2030-03-13T15:00:00.000Z');

/** Drives one session with a clock that only moves when told to. */
function train(workout: Workout = fixtures.buildStrengthWorkout(), view: Partial<SessionView> = {}) {
  const steps = flattenWorkout(workout);
  const session = { ...fixtures.ATHLETE_AURORA.record.session, prescription: workout };
  let now = START;
  let state = trainingStateOf({ session, results: [], setRevisions: {}, execution: null, ...view }, steps);
  const self = {
    steps,
    get state(): TrainingState {
      return state;
    },
    get execution() {
      return state.execution;
    },
    get target() {
      return currentStep(state, steps)?.targetId;
    },
    get rest() {
      return state.execution.stage === 'resting' ? remaining() : undefined;
    },
    wait(seconds: number) {
      now += seconds * 1000;
      return self;
    },
    send(...events: TrainingEvent[]) {
      for (const event of events) state = reduceTraining(state, event, { steps, sessionId: 'session-1', now: new Date(now) });
      ExecutionInputSchema.parse(state.execution);
      return self;
    },
    /** Logs up to, but not including, the named set. */
    skipTo(targetId: string) {
      while (self.target !== targetId) self.send({ type: 'log' });
      return self.send({ type: 'end-rest' });
    },
    remaining: () => remaining(),
  };
  const remaining = () => {
    const { execution } = state;
    return execution.stage === 'finished' || !execution.timer ? undefined : timerRemainingMs(execution.timer, now) / 1000;
  };
  return self;
}

const log = { type: 'log' } as const;

describe('logging', () => {
  it('records the target in one event, without effort, and starts the prescribed rest', () => {
    const t = train().send(log);
    expect(t.state.results['squat-1']).toMatchObject({ status: 'completed', reps: 8, load: { value: 95 }, revision: 1 });
    expect(t.state.results['squat-1']).not.toHaveProperty('effort');
    expect(t.state.lastTargetId).toBe('squat-1');
    expect([t.execution.stage, t.target, t.rest]).toEqual(['resting', 'squat-2', 60]);
  });

  it.each([0, 11])('records %i actual reps and still moves on', (reps) => {
    const t = train().send({ type: 'log', actual: { reps } });
    expect(t.state.results['squat-1']).toMatchObject({ status: 'completed', reps });
    expect(t.target).toBe('squat-2');
  });

  it('keeps skipping apart from logging', () => {
    const t = train().send({ type: 'skip-set' });
    expect(t.state.results['squat-1']).toMatchObject({ status: 'skipped' });
    expect(t.state.results['squat-1']).not.toHaveProperty('reps');
    expect(t.target).toBe('squat-2');
  });

  it('undoes to an unlogged set, puts the cursor back and stops the rest', () => {
    const t = train().send(log).wait(20).send({ type: 'undo', targetId: 'squat-1' });
    expect(t.state.results).toEqual({});
    expect(t.state.revisions).toEqual({ 'squat-1': 2 });
    expect([t.execution.stage, t.target, t.remaining()]).toEqual(['working', 'squat-1', undefined]);
    expect(t.state.lastTargetId).toBeUndefined();
    t.send(log);
    expect(t.state.results['squat-1']).toMatchObject({ reps: 8, revision: 3 });
  });

  it('corrects an earlier set without touching the timer', () => {
    const t = train().send(log).wait(10);
    const before = t.execution;
    t.send({ type: 'correct', targetId: 'squat-1', actual: { reps: 7, effort: 'hard' } });
    expect(t.state.results['squat-1']).toMatchObject({ reps: 7, effort: 'hard', load: { value: 95 }, revision: 2 });
    expect(t.execution).toBe(before);
  });
});

describe('sequencing', () => {
  /** Each set with the rest that follows it. */
  const walk = (workout: Workout, blockId: string) => {
    const t = train(workout);
    const seen: [string, number | undefined][] = [];
    while (t.target) {
      const step = t.steps.find(({ targetId }) => targetId === t.target)!;
      t.send(log);
      if (step.blockId === blockId) seen.push([step.targetId, t.rest]);
    }
    return seen;
  };

  it('rests after each solo set', () => {
    expect(walk(fixtures.buildStrengthWorkout(), 'squat-block')).toEqual([
      ['squat-1', 60],
      ['squat-2', 120],
      ['squat-3', 150],
      ['squat-4', 180],
    ]);
  });

  it('alternates a superset with a transition, then rests at the round boundary', () => {
    expect(walk(fixtures.buildStrengthWorkout(), 'bench-block')).toEqual([
      ['bench-1', 20],
      ['row-1', 120],
      ['bench-2', 20],
      ['row-2', 120],
      ['bench-3', 20],
      ['row-3', 120],
    ]);
  });

  it('runs every circuit station per round and finishes without a rest', () => {
    const workout = fixtures.buildAthleticWorkout();
    expect(walk(workout, 'circuit')).toEqual([
      ['ropes-1', 10],
      ['swing-1', 10],
      ['erg-1', 60],
      ['ropes-2', 10],
      ['swing-2', 10],
      ['erg-2', undefined],
    ]);
  });

  it('goes straight to the next set when no rest is prescribed', () => {
    const workout = fixtures.buildStrengthWorkout();
    workout.blocks[0]!.movements[0]!.sets[0]!.restSeconds = 0;
    const t = train(workout).send(log);
    expect([t.execution.stage, t.target]).toEqual(['working', 'squat-2']);
  });

  it('leaves a set open and returns to it before finishing', () => {
    const t = train().send({ type: 'next' });
    expect(t.target).toBe('squat-2');
    t.send({ type: 'previous' });
    expect(t.target).toBe('squat-1');
    t.send({ type: 'go-to', targetId: 'carry-2' }, log);
    expect([t.execution.stage, t.target]).toEqual(['working', 'squat-1']);
    while (t.target) t.send(log);
    expect(t.execution).toEqual({ stage: 'finished' });
    expect(nextOpenStep(t.steps, t.state.results)).toBeUndefined();
  });

  it('will not move the cursor onto a logged set', () => {
    const t = train().send(log, { type: 'go-to', targetId: 'squat-1' });
    expect(t.target).toBe('squat-2');
  });

  it('finishes early and leaves the rest unlogged', () => {
    const t = train().send(log, { type: 'finish' });
    expect(t.execution).toEqual({ stage: 'finished' });
    expect(Object.keys(t.state.results)).toEqual(['squat-1']);
  });
});

describe('rest', () => {
  it('extends the deadline and can be skipped', () => {
    const t = train().send(log).wait(50);
    expect(t.rest).toBe(10);
    t.send({ type: 'extend-rest', seconds: 30 });
    expect(t.rest).toBe(40);
    t.send({ type: 'end-rest' });
    expect(t.execution).toMatchObject({ stage: 'working', position: { targetId: 'squat-2' } });
    expect(t.remaining()).toBeUndefined();
  });

  it('ends at the deadline without logging, however late anyone looks', () => {
    const t = train().send(log).wait(59).send({ type: 'rest-over' });
    expect(t.rest).toBe(1);
    t.wait(3600);
    expect(t.rest).toBe(0);
    t.send({ type: 'rest-over' });
    expect(t.execution).toMatchObject({ stage: 'working', timer: { kind: 'rest' } });
    expect(Object.keys(t.state.results)).toEqual(['squat-1']);
    t.send({ type: 'extend-rest', seconds: 30 });
    expect([t.execution.stage, t.rest]).toEqual(['resting', 30]);
  });

  it('lets the next set be logged during rest', () => {
    const t = train().send(log, log);
    expect([t.target, t.rest]).toEqual(['squat-3', 120]);
  });

  it('is not lengthened by a clock that jumps back', () => {
    expect(train().send(log).wait(-500).rest).toBe(60);
  });
});

describe('pause', () => {
  it('keeps the remaining rest and moves the deadline on resume', () => {
    const t = train().send(log).wait(15).send({ type: 'pause' });
    expect(t.execution).toMatchObject({ timer: { state: 'paused', remainingMs: 45_000 } });
    t.wait(600);
    expect(t.rest).toBe(45);
    t.send({ type: 'resume' });
    expect(t.rest).toBe(45);
    expect(t.execution).not.toHaveProperty('pausedAt');
    expect(t.wait(5).rest).toBe(40);
  });

  it('holds everything but resuming, ending and putting the record right', () => {
    const t = train().send(log, { type: 'pause' });
    const held = t.state;
    t.send(log, { type: 'end-rest' }, { type: 'extend-rest', seconds: 30 }, { type: 'next' }, { type: 'pause' });
    expect(t.state).toBe(held);
    t.send({ type: 'undo', targetId: 'squat-1' });
    expect(t.execution).toMatchObject({ stage: 'working', position: { targetId: 'squat-1' } });
    expect(t.execution).toHaveProperty('pausedAt');
  });

  it('pauses a set that has no timer', () => {
    const t = train().send({ type: 'pause' });
    expect(t.execution).toHaveProperty('pausedAt');
    expect(t.send({ type: 'resume' }).execution).toEqual(train().execution);
  });
});

describe('timed intervals', () => {
  const plank = () => train().skipTo('plank-1');

  it('counts down but never credits the work', () => {
    const t = plank().send({ type: 'start-interval' }).wait(30);
    expect(t.remaining()).toBe(15);
    t.wait(100);
    expect([t.remaining(), t.target, t.state.results['plank-1']]).toEqual([0, 'plank-1', undefined]);
    t.send(log);
    expect(t.state.results['plank-1']).toMatchObject({ durationSeconds: 45 });
  });

  it('records the target, not the time on the clock, when confirmed early', () => {
    const t = plank().send({ type: 'start-interval' }).wait(5).send(log);
    expect(t.state.results['plank-1']).toMatchObject({ durationSeconds: 45 });
  });

  it('pauses and resets', () => {
    const t = train().skipTo('carry-1').send(log, { type: 'end-rest' }, { type: 'start-interval' });
    expect([t.target, t.remaining()]).toEqual(['plank-2', 45]);
    t.wait(10).send({ type: 'pause' }).wait(99).send({ type: 'resume' });
    expect(t.remaining()).toBe(35);
    expect(t.send({ type: 'stop-interval' }).remaining()).toBeUndefined();
  });

  it('does not start a countdown for reps', () => {
    expect(train().send({ type: 'start-interval' }).remaining()).toBeUndefined();
  });
});

describe('resuming a stored session', () => {
  const position = { blockId: 'squat-block', round: 2, movementId: 'squat', targetId: 'squat-2' };
  const stored = { schemaVersion: 1 as const, sessionId: 'session-1', revision: 4, updatedAt: '2030-03-13T14:59:00.000Z' };
  const timer = { state: 'running' as const, kind: 'rest' as const, durationSeconds: 120, deadline: '2030-03-13T15:01:00.000Z' };

  it('recomputes the rest from the deadline', () => {
    const t = train(undefined, { execution: { ...stored, stage: 'resting', position, timer } });
    expect([t.target, t.rest]).toEqual(['squat-2', 60]);
  });

  it('steps past a set that was logged elsewhere', () => {
    const done = train().send(log, log).state.results;
    const view = { results: Object.values(done), execution: { ...stored, stage: 'resting' as const, position, timer } };
    expect(train(undefined, view).target).toBe('squat-3');
  });

  it('starts at the first open set without a saved position', () => {
    const results = Object.values(train().send(log).state.results);
    expect(train(undefined, { results }).target).toBe('squat-2');
  });
});

describe('block timing', () => {
  const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

  it('starts a block when it is first worked, once, and keeps it through undo', () => {
    const session = train();
    session.wait(10).send({ type: 'go-to', targetId: 'bench-1' });
    session.wait(10).send({ type: 'log' }, { type: 'undo', targetId: 'bench-1' }, { type: 'log' });
    expect(session.state.blockStarts).toEqual([{ blockId: 'bench-block', startedAt: at(10) }]);
  });

  it('starts the next block when its rest ended, even if nobody was looking', () => {
    const session = train();
    session.skipTo('squat-4').send({ type: 'log' });
    const rest = session.rest!;
    session.wait(rest + 600).send({ type: 'rest-over' });
    expect(session.state.blockStarts?.at(-1)).toEqual({ blockId: 'bench-block', startedAt: at(rest) });
  });
});
