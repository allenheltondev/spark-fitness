import { fixtures } from '@spark/domain';
import type { Actor, PhaseDraft } from '@spark/domain';
import { createLocalIssuer } from '../auth/localIssuer';
import { keys } from '../store/keys';
import { createMemoryTable } from '../store/memoryTable';
import type { Table } from '../store/table';
import { createTenantStore, type TenantStore } from '../store/tenantStore';
import type { Mutation, ServiceContext } from './operations';
import { publishPhase } from './plan';
import { startSession } from './sessions';

const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();

/** Test support: two athletes on one table, whose records can only differ by partition. */
export async function createWorld(inner: Table = createMemoryTable()) {
  const writes: number[] = [];
  let failNext = false;
  const table: Table = {
    get: (key) => inner.get(key),
    query: (query) => inner.query(query),
    write: async (items) => {
      if (failNext) {
        failNext = false;
        throw new Error('connection lost');
      }
      await inner.write(items);
      writes.push(items.length);
    },
  };
  const storeFor = async ({ subject, profile }: fixtures.SyntheticAthlete) => {
    const headers = { authorization: `Bearer ${issuer.mintAppToken({ subject })}` };
    const store = createTenantStore(table, await authenticate({ headers }));
    await store.putItem({ key: keys.profile(), type: 'profile', data: profile }, 0);
    return store;
  };
  return {
    a: await storeFor(fixtures.ATHLETE_AURORA),
    b: await storeFor(fixtures.ATHLETE_BOREALIS),
    writes,
    failNextWrite: () => void (failNext = true),
  };
}

export const at = (now: string, actor: Actor = 'athlete'): ServiceContext => ({ now: new Date(now), actor });
/** Before the phase begins. */
export const BEFORE = at('2026-01-04T18:00:00.000Z', 'coach');
/** 09:00 on Monday 12 January in Chicago, when `day-4` is planned. */
export const MONDAY = '2026-01-12T15:00:00.000Z';

let operations = 0;
export const op = <P>(expectedRevision: number, payload: P): Mutation<P> => ({
  operationId: `op-${++operations}`,
  expectedRevision,
  payload,
});

export function draftOf(athlete: fixtures.SyntheticAthlete = fixtures.ATHLETE_AURORA, change: Partial<PhaseDraft> = {}): PhaseDraft {
  const { revision: _, ...draft } = structuredClone(athlete.phase);
  return { ...draft, exceptions: [], ...change };
}

export const publish = (store: TenantStore, draft: PhaseDraft = draftOf(), revision = 0, ctx = BEFORE) =>
  publishPhase(store, op(revision, draft), ctx);

export const DAY_4 = { phaseId: 'phase-1', occurrenceId: 'day-4' };

export async function start(store: TenantStore, now = MONDAY, occurrenceId = 'day-4', sessionId = 'session-1') {
  return (await startSession(store, op(0, { sessionId, phaseId: 'phase-1', occurrenceId }), at(now))).session;
}
