import { fixtures, flattenWorkout } from '@spark/domain';
import { describe, expect, it } from 'vitest';
import type { TenantStore } from '../store/tenantStore';
import { getSessionGhosts, getWorkoutGhosts } from './sessionGhost';
import { getSession, requireSession } from './sessionReads';
import { completeSession, correctSetResult, logSetResult, saveExecutionState } from './sessions';
import { at, createWorld, DAY_4, draftOf, op, publish, start } from './testing';

const PLUS = (from: string, seconds: number) => new Date(Date.parse(from) + seconds * 1000).toISOString();
const FIRST = '2026-01-12T15:00:00.000Z';
const BLOCK = 'bench-block';

async function world() {
  const made = await createWorld();
  await publish(made.a);
  await publish(made.b, draftOf(fixtures.ATHLETE_BOREALIS));
  return made;
}

/** Starts the bench superset at once and logs every set of it, `pace` seconds apart. */
async function runBlock(store: TenantStore, sessionId: string, began: string, pace: number) {
  const session = await requireSession(store, sessionId);
  const steps = flattenWorkout(session.prescription).filter(({ blockId }) => blockId === BLOCK);
  await saveExecutionState(
    store,
    sessionId,
    op(0, {
      at: began,
      state: { stage: 'working', position: { blockId: BLOCK, round: 1, movementId: steps[0]!.movementId, targetId: steps[0]!.targetId } },
    }),
    at(began),
  );
  for (const [i, { targetId }] of steps.entries()) {
    const when = PLUS(began, pace * (i + 1));
    await logSetResult(store, sessionId, targetId, op(0, { at: when }), at(when));
  }
}
const benchGhost = async (store: TenantStore, sessionId: string, now: string) =>
  (await getSessionGhosts(store, sessionId, new Date(now))).blocks.find(({ blockId }) => blockId === BLOCK)!.ghost;

/** A finished first run of `day-4`, then a second session of the same workout on `day-4` of the same week. */
async function twoRuns(store: TenantStore, pace: number) {
  const day = (await getWorkoutGhosts(store, DAY_4, new Date(FIRST))).blocks;
  expect(day.find(({ blockId }) => blockId === BLOCK)!.ghost).toMatchObject({ missing: { code: 'no_observations' } });
  await start(store, FIRST, DAY_4.occurrenceId, 'session-1');
  await runBlock(store, 'session-1', FIRST, pace);
  const end = PLUS(FIRST, 3600);
  await completeSession(store, 'session-1', op(1, { at: end }), at(end));
}

describe('block timing', () => {
  it('keeps device starts, clamped to the session, once', async () => {
    const { a } = await world();
    await start(a, FIRST);
    const later = PLUS(FIRST, 600);
    const input = op(1, {
      at: later,
      blockStarts: [
        { blockId: 'squat-block', startedAt: PLUS(FIRST, -30) },
        { blockId: BLOCK, startedAt: PLUS(FIRST, 300) },
        { blockId: 'not-in-this-workout', startedAt: PLUS(FIRST, 300) },
      ],
    });
    const ended = await completeSession(a, 'session-1', input, at(later));
    expect(ended.blockStarts).toEqual([
      { blockId: 'squat-block', startedAt: FIRST },
      { blockId: BLOCK, startedAt: PLUS(FIRST, 300) },
    ]);
    // The same operation again answers the same, and writes nothing more.
    await expect(completeSession(a, 'session-1', input, at(later))).resolves.toEqual(ended);
  });

  it('writes nothing on a stale revision, and recovers from a lost write', async () => {
    const { a, failNextWrite } = await world();
    await start(a, FIRST);
    const now = PLUS(FIRST, 60);
    const state = { stage: 'finished' as const };
    const blockStarts = [{ blockId: 'squat-block', startedAt: now }];
    await expect(saveExecutionState(a, 'session-1', op(3, { at: now, state, blockStarts }), at(now))).rejects.toMatchObject({
      currentRevision: 0,
    });
    expect((await getSession(a, 'session-1')).execution).toBeNull();

    const input = op(0, { at: now, state, blockStarts });
    failNextWrite();
    await expect(saveExecutionState(a, 'session-1', input, at(now))).rejects.toThrow('connection lost');
    await expect(saveExecutionState(a, 'session-1', input, at(now))).resolves.toMatchObject({ revision: 1, blockStarts });
    // A later save with a later start for the same block keeps the first.
    const again = PLUS(FIRST, 120);
    await expect(
      saveExecutionState(a, 'session-1', op(1, { at: again, state, blockStarts: [{ blockId: 'squat-block', startedAt: again }] }), at(again)),
    ).resolves.toMatchObject({ blockStarts });
    expect((await getSession(a, 'session-1')).execution?.blockStarts).toEqual(blockStarts);
  });
});

describe('ghosts', () => {
  const NEXT = '2026-01-16T15:00:00.000Z';

  it('gives the previous run of the same course, and follows its corrections', async () => {
    const { a } = await world();
    await twoRuns(a, 150);
    await start(a, NEXT, 'day-6', 'session-2');
    // 150 s a set, but never less than the rest before it.
    const ghost = await benchGhost(a, 'session-2', NEXT);
    expect(ghost).toMatchObject({ status: 'available', value: { sessionId: 'session-1', totalMs: 900_000 }, sampleSize: 6 });

    await correctSetResult(a, 'session-1', 'bench-1', op(1, { actual: { flags: ['discomfort'] } }), at(PLUS(NEXT, 5)));
    await expect(benchGhost(a, 'session-2', PLUS(NEXT, 10))).resolves.toMatchObject({ missing: { code: 'review_required' } });
  });

  it('never shows one athlete the other, though every ID matches', async () => {
    const { a, b } = await world();
    await twoRuns(a, 150);
    await start(a, NEXT, 'day-6', 'session-2');
    await start(b, NEXT, 'day-6', 'session-2');
    await expect(benchGhost(a, 'session-2', NEXT)).resolves.toMatchObject({ status: 'available' });
    await expect(benchGhost(b, 'session-2', NEXT)).resolves.toMatchObject({ missing: { code: 'no_observations' } });
    await start(b, PLUS(NEXT, 60), 'day-4', 'session-1');
    await expect(benchGhost(b, 'session-1', PLUS(NEXT, 90))).resolves.toMatchObject({ status: 'insufficient' });
  });
});
