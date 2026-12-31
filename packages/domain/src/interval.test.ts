import { describe, expect, it } from 'vitest';
import {
  estimateWorkoutSeconds,
  ExecutionInputSchema,
  fixtures,
  flattenWorkout,
  reduceTraining,
  timerRemainingMs,
  trainingStateOf,
  validateWorkout,
  type Block,
  type SetTarget,
  type TrainingEvent,
  type Workout,
} from './index';

const START = Date.parse('2030-03-13T15:00:00.000Z');
const SWING = 'swing.two-hand.kettlebell';
const PLANK = 'plank.front.bodyweight';

const targets = (exercise: string, prefix: string, spec: Partial<SetTarget>, rounds = 3): SetTarget[] =>
  Array.from({ length: rounds }, (_, i) => ({
    id: `${prefix}-${i + 1}`,
    exercise,
    restSeconds: 0,
    energy: 'determined',
    ...(exercise === SWING && { load: { value: 40, unit: 'lb', basis: 'total' } }),
    ...spec,
  }));

/** Swings and a plank on a clock, then one more plank. */
function emom(change: Partial<Extract<Block, { type: 'circuit' }>> = {}): Workout {
  return {
    schemaVersion: 1,
    id: 'emom',
    name: 'Synthetic EMOM',
    equipment: ['kettlebell'],
    blocks: [
      {
        id: 'clock',
        type: 'circuit',
        rounds: 3,
        intervalSeconds: 60,
        transitionSeconds: 0,
        roundRestSeconds: 90,
        movements: [
          { id: 'swing', exercise: SWING, sets: targets(SWING, 'swing', { reps: 8 }) },
          { id: 'plank', exercise: PLANK, sets: targets(PLANK, 'plank', { durationSeconds: 15 }) },
        ],
        ...change,
      },
      { id: 'end', type: 'solo', rounds: 1, movements: [{ id: 'last', exercise: PLANK, sets: targets(PLANK, 'last', { durationSeconds: 20 }, 1) }] },
    ],
  };
}

function train(workout = emom()) {
  const steps = flattenWorkout(workout);
  const at = new Date(START).toISOString();
  const session = { ...fixtures.ATHLETE_AURORA.record.session, prescription: workout, blockStarts: [{ blockId: workout.blocks[0]!.id, startedAt: at }] };
  let now = START;
  let state = trainingStateOf({ session, results: [], setRevisions: {}, execution: null }, steps);
  const self = {
    wait: (seconds: number) => ((now += seconds * 1000), self),
    send(...events: TrainingEvent['type'][]) {
      for (const type of events) {
        const event = (type === 'extend-rest' ? { type, seconds: 30 } : type === 'undo' ? { type, targetId: state.lastTargetId } : { type }) as TrainingEvent;
        state = reduceTraining(state, event, { steps, sessionId: 'session-1', now: new Date(now) });
        ExecutionInputSchema.parse(state.execution);
      }
      return self;
    },
    get at() {
      const { execution } = state;
      if (execution.stage === 'finished') return ['finished'];
      const rest = execution.stage === 'resting' ? [timerRemainingMs(execution.timer, now) / 1000] : [];
      return [execution.stage, execution.position.targetId, ...rest];
    },
  };
  return self;
}

describe('rounds on a clock', () => {
  it('rests for what is left of the interval, round after round', () => {
    const t = train().wait(20).send('log').wait(15).send('log');
    expect(t.at).toEqual(['resting', 'swing-2', 25]);
    t.wait(25).send('rest-over').wait(30).send('log').wait(20).send('log');
    expect(t.at).toEqual(['resting', 'swing-3', 10]);
  });

  it('counts from the deadline when the end of rest is noticed late', () => {
    const t = train().send('log').wait(30).send('log').wait(40).send('rest-over').wait(20).send('log', 'log');
    // The second round began at 60 s, and it is now 90 s.
    expect(t.at).toEqual(['resting', 'swing-3', 30]);
  });

  it('starts the next round at once after falling behind, with a fresh interval', () => {
    const t = train().wait(70).send('log', 'log');
    expect(t.at).toEqual(['working', 'swing-2']);
    expect(t.wait(20).send('log', 'log').at).toEqual(['resting', 'swing-3', 40]);
  });

  it('restarts the clock when rest is skipped or extended', () => {
    const t = train().wait(20).send('log', 'log').wait(5).send('end-rest').wait(20).send('log', 'log');
    expect(t.at).toEqual(['resting', 'swing-3', 40]);
    const extended = train().wait(20).send('log', 'log').wait(40).send('rest-over', 'extend-rest').wait(30).send('rest-over').wait(20).send('log', 'log');
    expect(extended.at).toEqual(['resting', 'swing-3', 40]);
  });

  it.each([1, 2])('stops the clock during a pause in round %i', (round) => {
    const t = train();
    if (round === 2) t.wait(10).send('log', 'log').send('end-rest');
    t.wait(10).send('pause').wait(300).send('resume').wait(10).send('log', 'log');
    expect(t.at).toEqual(['resting', `swing-${round + 1}`, 40]);
  });

  it('keeps the round clock when a set is undone and logged again', () => {
    expect(train().wait(20).send('log').wait(5).send('undo').wait(5).send('log', 'log').at).toEqual(['resting', 'swing-2', 30]);
  });

  it('uses the prescribed rest after the last round', () => {
    const t = train().send('log', 'log', 'end-rest', 'log', 'log', 'end-rest', 'log', 'log');
    expect(t.at).toEqual(['resting', 'last-1', 90]);
  });

  it('works for a single movement', () => {
    const workout = emom();
    workout.blocks[0] = { id: 'solo', type: 'solo', rounds: 3, intervalSeconds: 90, movements: [{ id: 'swing', exercise: SWING, sets: targets(SWING, 'swing', { reps: 10 }) }] };
    expect(validateWorkout(workout)).toMatchObject({ ok: true, issues: [] });
    expect(train(workout).wait(25).send('log').at).toEqual(['resting', 'swing-2', 65]);
  });

  it('leaves blocks without an interval as they were', () => {
    const { intervalSeconds: _, ...block } = emom().blocks[0]!;
    const workout = { ...emom(), blocks: [block, emom().blocks[1]!] } as Workout;
    expect(train(workout).wait(20).send('log', 'log').at).toEqual(['resting', 'swing-2', 90]);
    expect(flattenWorkout(workout)[0]).not.toHaveProperty('intervalSeconds');
  });
});

describe('prescribing an interval', () => {
  const issues = (workout: Workout) => validateWorkout(workout).issues.map(({ path, severity, code }) => [path, severity, code]);

  it('estimates each round as one interval', () => {
    // Two full minutes, 24 + 15 s of work, 90 s of rest and the last plank.
    expect(estimateWorkoutSeconds(emom())).toBe(120 + 39 + 90 + 20);
    expect(issues(emom())).toEqual([]);
  });

  it('refuses timed work that cannot fit, and warns when reps leave no rest', () => {
    expect(issues(emom({ intervalSeconds: 14 }))).toEqual([['blocks[0].intervalSeconds', 'error', 'interval_too_short']]);
    expect(issues(emom({ intervalSeconds: 39 }))).toEqual([['blocks[0].intervalSeconds', 'warning', 'interval_tight']]);
  });

  it('refuses rest that contradicts the clock', () => {
    const workout = emom();
    workout.blocks[0]!.movements[1]!.sets.forEach((target) => (target.restSeconds = 30));
    expect(issues(workout)).toEqual([0, 1].map((s) => [`blocks[0].movements[1].sets[${s}].restSeconds`, 'error', 'interval_rest']));
  });
});
