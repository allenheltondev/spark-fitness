import { fixtures, resolveEffectiveResults } from '@spark/domain';
import type { Session, SessionRecord } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import { BENCH, corrected, input, lb, session, type SetSpec } from './fixtures/build';
import { ghostBenchmarks, ghostRace, ghostRun, sessionDensity } from './index';

/** Seconds after 17:00 UTC on `date`. */
const at = (date: string, seconds: number) => new Date(Date.parse(`${date}T17:00:00.000Z`) + seconds * 1000).toISOString();
const SETS: SetSpec[] = [{ load: lb(100) }, { load: lb(100) }, { load: lb(100) }];
const OLD = '2026-03-02';
const NEW = '2026-03-09';

/** One block of three sets, started at 17:00, with each set done `done[i]` seconds in. */
function run(id: string, date: string, done: (number | null)[] = [120, 240, 360], sets = SETS): SessionRecord {
  const record = session(id, date, sets);
  return {
    session: { ...record.session, blockStarts: [{ blockId: 'b1', startedAt: at(date, 0) }] },
    results: record.results.flatMap((result, i) => {
      const seconds = done[i];
      return seconds === null || seconds === undefined
        ? []
        : [{ ...result, completedAt: at(date, seconds), recordedAt: at(date, seconds) }];
    }),
  };
}
const workout = run('x', OLD).session.prescription;
const bench = (history: SessionRecord[], planned = workout) =>
  ghostBenchmarks(input(history), { workout: planned })[0]!.ghost;

function race(current: SessionRecord, seconds: number, history = [run('old', OLD)], change: Partial<Session> = {}) {
  return ghostRace({
    session: { ...current.session, status: 'active', endedAt: undefined, ...change },
    results: [...resolveEffectiveResults(current.results).values()],
    blockId: 'b1',
    now: at(NEW, seconds),
    ghost: bench(history),
  });
}

describe('benchmarks', () => {
  it('starts a new benchmark on a course never run', () => {
    expect(bench([])).toMatchObject({ status: 'insufficient', missing: { code: 'no_observations' } });
    const first = run('first', NEW);
    expect(
      ghostRun({ session: first.session, results: first.results, blockId: 'b1', now: at(NEW, 400) }),
    ).toMatchObject({ value: { totalMs: 360_000 }, display: { text: '6:00' }, method: 'ghost-benchmark' });
  });

  it('takes the fastest clean run, and the earliest of equals', () => {
    const history = [run('slow', '2026-02-16', [150, 300, 450]), run('old', OLD), run('again', '2026-03-05')];
    expect(bench(history)).toMatchObject({
      value: { sessionId: 'old', localDate: OLD, totalMs: 360_000, splitsMs: [120_000, 240_000, 360_000] },
      display: { value: 360, text: '6:00' },
      methodVersion: 'ghost-benchmark-v1',
      sampleSize: 3,
      sourceIds: [{ ref: 'old/t1@1' }, { ref: 'old/t2@1' }, { ref: 'old/t3@1' }],
    });
  });

  it('counts rest cut short as the prescribed rest', () => {
    // 60 s of rest is prescribed, so the 10 s gaps count as 60 s.
    expect(bench([run('rushed', OLD, [120, 130, 140])]).value).toMatchObject({ splitsMs: [120_000, 180_000, 240_000] });
  });

  it('is a new course when the load, reps or rest change', () => {
    for (const sets of [
      [{ load: lb(105) }, { load: lb(105) }, { load: lb(105) }],
      [{ load: lb(100), reps: 6 }, ...SETS.slice(1)],
    ]) {
      const planned = session('plan', NEW, sets).session.prescription;
      expect(bench([run('old', OLD)], planned)).toMatchObject({ missing: { code: 'course_changed' } });
    }
  });

  it('gives no ghost for interrupted, short, flagged, untimed or muddled runs', () => {
    const missing = (record: SessionRecord) => bench([record]);
    expect(missing(run('left', OLD, [120, 240, null]))).toMatchObject({ missing: { code: 'no_qualifying_sets' } });
    expect(missing(run('order', OLD, [240, 120, 360]))).toMatchObject({ missing: { code: 'no_qualifying_sets' } });
    const short = corrected(run('short', OLD), 't2', { reps: 4 }, at(OLD, 900));
    expect(missing(short)).toMatchObject({ missing: { code: 'no_qualifying_sets' } });
    const skipped = corrected(run('skip', OLD), 't2', { status: 'skipped' }, at(OLD, 900));
    expect(missing(skipped)).toMatchObject({ missing: { code: 'no_qualifying_sets' } });
    const lighter = corrected(run('light', OLD), 't1', { load: lb(95) }, at(OLD, 900));
    expect(missing(lighter)).toMatchObject({ missing: { code: 'no_qualifying_sets' } });
  });

  it('does not race a run saved without block timing, and says why', () => {
    const stored = session('stored', OLD, SETS);
    expect(bench([stored])).toMatchObject({
      missing: { code: 'no_block_timing', message: expect.stringContaining('without block timing') as string },
    });
  });

  it('holds the race after discomfort or form breakdown, until a clean run', () => {
    for (const flag of ['discomfort', 'form-breakdown'] as const) {
      const hurt = corrected(run('hurt', '2026-03-05'), 't3', { flags: [flag] }, at('2026-03-05', 900));
      expect(bench([run('old', OLD), hurt])).toMatchObject({ missing: { code: 'review_required' } });
      expect(bench([run('old', OLD), hurt, run('clean', '2026-03-07')])).toMatchObject({ value: { sessionId: 'old' } });
    }
  });

  it('never races rounds that start on a clock, even a repeat of the same one', () => {
    const emom = (record: SessionRecord, intervalSeconds = 120): SessionRecord => ({
      ...record,
      session: { ...record.session, prescription: { ...record.session.prescription, blocks: record.session.prescription.blocks.map((block) => ({ ...block, intervalSeconds })) } },
    });
    const before = emom(run('before', OLD));
    expect(bench([before], before.session.prescription)).toMatchObject({ value: null, missing: { code: 'not_raced' } });
    // 5 reps are taken to last 15 s, so 75 s intervals leave an estimated 60 s: exactly the rest of the ordinary block.
    const shorter = emom(run('emom', OLD), 75);
    expect(bench([shorter])).toMatchObject({ value: null, missing: { code: 'course_changed' } });
    expect(bench([shorter, run('ordinary', '2026-03-05')])).toMatchObject({ value: { sessionId: 'ordinary' } });
    const again = emom(run('again', NEW));
    expect(ghostRun({ session: again.session, results: again.results, blockId: 'b1', now: at(NEW, 400) })).toMatchObject({ missing: { code: 'not_raced' } });
  });

  it('never races warm-ups, clock-timed blocks or near-limit work', () => {
    const planned = (sets: SetSpec[]) => session('p', NEW, sets).session.prescription;
    const code = (w: typeof workout) => bench([], w);
    expect(code(planned([{ load: lb(45), role: 'warmup' }]))).toMatchObject({ missing: { code: 'not_raced' } });
    expect(code(planned([{ load: lb(200), reps: 1 }]))).toMatchObject({ missing: { code: 'not_raced' } });
    expect(code(planned([{ exercise: 'jump.box.bodyweight', reps: 3 }]))).toMatchObject({ missing: { code: 'not_raced', message: 'Jumps are not raced. Land each one well.' } });
    const strength = fixtures.buildStrengthWorkout();
    const reasons = ghostBenchmarks(input([]), { workout: strength }).map(({ ghost }) => (ghost.status === 'insufficient' ? ghost.missing.code : null));
    // Squats reach RPE 9. The bench superset and the trunk circuit with a carry are raced.
    expect(reasons).toEqual(['not_raced', 'no_observations', 'no_observations']);
  });
});

describe('live race', () => {
  it('sets the lead at each set, holds it, and gives it up once the ghost moves on', () => {
    const current = run('new', NEW, [100, null, null]);
    expect(race(current, 110)).toMatchObject({
      value: { leadSeconds: 20, checkpoint: 1, checkpoints: 3, ghostCheckpoint: 0, outcome: 'ahead' },
      display: { value: 20, text: '0:20 ahead' },
    });
    expect(race(current, 220).value).toMatchObject({ leadSeconds: 20, ghostCheckpoint: 1 });
    expect(race(current, 270)).toMatchObject({ value: { leadSeconds: -30, ghostCheckpoint: 2 }, display: { text: '0:30 behind' } });
    expect(race(run('new', NEW, [null, null, null]), 60)).toMatchObject({ value: { leadSeconds: 0 }, display: { text: 'Even' } });
    expect(race(run('new', NEW, [null, null, null]), 130).value).toMatchObject({ leadSeconds: -10, splitLeadSeconds: 0 });
  });

  it('stops the clock while paused', () => {
    const current = run('new', NEW, [120, null, null]);
    const paused = { pauses: [{ startedAt: at(NEW, 130) }] };
    expect(race(current, 900, undefined, paused)).toMatchObject({ value: { leadSeconds: 0, elapsedMs: 130_000 } });
    const resumed = run('new', NEW, [720, null, null]);
    expect(
      race(resumed, 720, undefined, { pauses: [{ startedAt: at(NEW, 60), endedAt: at(NEW, 660) }] }).value,
    ).toMatchObject({ leadSeconds: 0, elapsedMs: 120_000 });
  });

  it('finishes with a new best, a tie or a time behind', () => {
    expect(race(run('new', NEW, [100, 220, 340]), 999)).toMatchObject({
      value: { finished: true, leadSeconds: 20, elapsedMs: 340_000 },
      display: { text: 'New best by 0:20' },
    });
    expect(race(run('new', NEW), 999)).toMatchObject({ value: { outcome: 'even' }, display: { text: 'Tied your best' } });
    expect(race(run('new', NEW, [130, 260, 375]), 999).display?.text).toBe('0:15 behind your best');
  });

  it('is called off at once after unsafe or short work, with the set that says so', () => {
    for (const flags of [['discomfort'], ['form-breakdown']] as const) {
      const flagged = corrected(run('new', NEW, [100, null, null]), 't1', { flags: [...flags] }, at(NEW, 110));
      expect(race(flagged, 120)).toMatchObject({
        status: 'insufficient',
        value: null,
        display: null,
        missing: { code: 'race_called_off' },
        exclusions: [{ source: { ref: 'new/t1@2' } }],
      });
    }
    const short = corrected(run('new', NEW, [100, null, null]), 't1', { reps: 2 }, at(NEW, 110));
    expect(race(short, 120)).toMatchObject({ missing: { code: 'race_called_off' } });
  });

  it('ends a race when the same movement already hurt today', () => {
    const sets: SetSpec[] = [{ load: lb(100) }, { exercise: 'squat.back.barbell', load: lb(150) }, { load: lb(100) }];
    const record = session('new', NEW, sets);
    const current = corrected(
      { ...record, session: { ...record.session, blockStarts: [{ blockId: 'b3', startedAt: at(NEW, 250) }] } },
      't1',
      { flags: ['discomfort'] },
      at(NEW, 260),
    );
    expect(
      ghostRun({
        session: current.session,
        results: [...resolveEffectiveResults(current.results).values()],
        blockId: 'b3',
        now: at(NEW, 400),
      }),
    ).toMatchObject({ missing: { code: 'race_called_off' } });
  });

  it('never reads mood', () => {
    const moody = run('old', OLD);
    const changed = { ...moody, session: { ...moody.session, mood: { before: 1, after: 5, change: 'better' as const } } };
    expect(bench([changed])).toEqual(bench([moody]));
    expect(race(run('new', NEW), 999, [changed], { mood: { change: 'worse' } })).toEqual(race(run('new', NEW), 999, [moody]));
  });

  it('waits for the block to start', () => {
    const unstarted = session('new', NEW, SETS);
    expect(race({ ...unstarted, results: [] }, 10)).toMatchObject({ missing: { code: 'checkpoint_not_reached' } });
  });
});

describe('density with block timing', () => {
  const query = { sessionId: 's', exercise: BENCH };
  const sets = [...SETS, { exercise: 'squat.back.barbell' as const, load: lb(150) }];

  it('covers only the block with the movement, without pauses', () => {
    const record = session('s', OLD, sets, { pauses: [{ startedAt: at(OLD, 130), endedAt: at(OLD, 190) }] });
    // Whole session: 1500 lb over (4 + 1) × 120 s less the pause.
    expect(sessionDensity(input([record]), query).value).toBeCloseTo(1500 / 9, 5);
    const timed = { ...record, session: { ...record.session, blockStarts: [{ blockId: 'b1', startedAt: at(OLD, 0) }] } };
    // The block ran to its last set at 360 s, less the 60 s pause.
    expect(sessionDensity(input([timed]), query)).toMatchObject({
      value: 300,
      methodVersion: 'density-v2',
      limitations: [expect.stringContaining('blocks with this movement')],
    });
  });

  it('falls back to the whole session when blocks were interleaved', () => {
    const record = session('s', OLD, sets);
    const mixed = {
      session: { ...record.session, blockStarts: [{ blockId: 'b1', startedAt: at(OLD, 0) }] },
      results: record.results.map((r) => (r.targetId === 't4' ? { ...r, completedAt: at(OLD, 200) } : r)),
    };
    expect(sessionDensity(input([mixed]), query).limitations[0]).toContain('whole session');
  });
});
