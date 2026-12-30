import { AthleteProfileSchema, fixtures, PhaseSchema, SetResultSchema } from '@spark/domain';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLocalIssuer } from '../auth/localIssuer';
import { OperationConflictError, RevisionConflictError } from '../errors';
import { keys, ranges } from './keys';
import { createMemoryTable } from './memoryTable';
import type { Table } from './table';
import { createTenantStore, MAX_PAGE_SIZE, type Page, type PageOptions, type TenantStore } from './tenantStore';
import { createStubbedDynamoTable, seedRaw } from './testing';

const { ATHLETE_AURORA: A, ATHLETE_BOREALIS: B } = fixtures;
const issuer = createLocalIssuer();
const authenticate = issuer.authenticator();
const principalFor = (subject: string) =>
  authenticate({ headers: { authorization: `Bearer ${issuer.mintAppToken({ subject })}` } });

async function allPages<T>(query: (options: PageOptions) => Promise<Page<T>>, limit: number) {
  const pages: Page<T>[] = [];
  let cursor: string | undefined;
  do {
    const page = await query({ limit, ...(cursor && { cursor }) });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor);
  return pages;
}

describe.each([
  ['memory', createMemoryTable],
  ['DynamoDB (stubbed client)', createStubbedDynamoTable],
] as [string, () => Table][])('tenant store on %s', (_name, createTable) => {
  let table: Table;
  let a: TenantStore;
  let b: TenantStore;

  beforeEach(async () => {
    table = createTable();
    a = createTenantStore(table, await principalFor(A.subject));
    b = createTenantStore(table, await principalFor(B.subject));
    await seedRaw(a, A);
    await seedRaw(b, B);
  });

  it('reads only the caller’s record when IDs overlap', async () => {
    expect((await a.getItem(keys.phase('phase-1'), PhaseSchema))?.data.name).toBe(A.phase.name);
    expect((await b.getItem(keys.phase('phase-1'), PhaseSchema))?.data.name).toBe(B.phase.name);
    expect((await a.getItem(keys.profile(), AthleteProfileSchema))?.data).toEqual(A.profile);
    expect(await a.getItem(keys.phase('missing'), PhaseSchema)).toBeUndefined();
  });

  it('writes and deletes only in the caller’s partition', async () => {
    await a.putItem({ key: keys.profile(), type: 'profile', data: { ...A.profile, revision: 2, preferredUnit: 'kg' } }, 1);
    expect((await b.getItem(keys.profile(), AthleteProfileSchema))?.data).toEqual(B.profile);
    await a.withIdempotency('delete-1', 'delete', (tx) => tx.delete(keys.phase('phase-1'), 1) ?? null);
    expect(await a.getItem(keys.phase('phase-1'), PhaseSchema)).toBeUndefined();
    expect(await b.getItem(keys.phase('phase-1'), PhaseSchema)).toBeDefined();
  });

  it('rejects stale and duplicate writes with the current revision and changes nothing', async () => {
    const put = (revision: number, expected: number) =>
      a.putItem({ key: keys.profile(), type: 'profile', data: { ...A.profile, revision, preferredUnit: 'kg' } }, expected);
    await put(2, 1);
    const before = await a.getItem(keys.profile(), AthleteProfileSchema);
    for (const [revision, expected] of [[2, 1], [1, 0], [5, 4]] as const) {
      const error: unknown = await put(revision, expected).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RevisionConflictError);
      expect(error).toHaveProperty('currentRevision', 2);
    }
    expect(await a.getItem(keys.profile(), AthleteProfileSchema)).toEqual(before);
    await expect(
      a.putItem({ key: keys.phase('new'), type: 'phase', data: {} }, 3),
    ).rejects.toHaveProperty('currentRevision', 0);
  });

  it('commits an operation’s writes together or not at all', async () => {
    await expect(
      a.withIdempotency('batch', 'batch', (tx) => {
        tx.append({ key: keys.metric('sleep', '2026-01-05T08:00:00.000Z'), type: 'metric', data: { hours: 7 } });
        tx.put({ key: keys.profile(), type: 'profile', data: { ...A.profile, revision: 9 } }, 8);
        return null;
      }),
    ).rejects.toBeInstanceOf(RevisionConflictError);
    expect((await a.queryByPrefix(ranges.metrics(), z.unknown())).items).toEqual([]);
  });

  it('replays a retried operation, and keeps operation IDs separate per athlete', async () => {
    let runs = 0;
    const log = (store: TenantStore, hours: number) =>
      store.withIdempotency('op-1', { action: 'log', hours }, (tx) => {
        runs++;
        tx.append({ key: keys.metric('sleep', '2026-01-05T08:00:00.000Z'), type: 'metric', data: { hours } });
        return { hours, run: runs };
      });
    const first = await log(a, 7);
    expect(await log(a, 7)).toEqual(first);
    expect(runs).toBe(1);
    await expect(log(a, 8)).rejects.toBeInstanceOf(OperationConflictError);
    expect(await log(b, 5)).toEqual({ hours: 5, run: 2 });
    expect((await a.queryByPrefix(ranges.metricsOf('sleep'), z.unknown())).items).toMatchObject([{ data: { hours: 7 } }]);
  });

  it('gives simultaneous deliveries of one operation the same result', async () => {
    let runs = 0;
    const deliver = () =>
      a.withIdempotency('op-race', 'race', async (tx) => {
        const run = ++runs;
        await Promise.resolve();
        tx.append({ key: keys.metric('sleep', '2026-01-06T08:00:00.000Z'), type: 'metric', data: { run } });
        return run;
      });
    const results = await Promise.all([deliver(), deliver(), deliver()]);
    expect(new Set(results).size).toBe(1);
    const { items } = await a.queryByPrefix(ranges.metrics(), z.unknown());
    expect(items.map(({ data }) => data)).toEqual([{ run: results[0] }]);
  });

  it('forgets a failed attempt, so the same operation can succeed later', async () => {
    const attempt = (fail: boolean) =>
      a.withIdempotency('op-2', 'same', () => {
        if (fail) throw new Error('interrupted');
        return 'done';
      });
    await expect(attempt(true)).rejects.toThrow('interrupted');
    expect(await attempt(false)).toBe('done');
  });

  it('pages through a range without gaps, repeats or another athlete’s records', async () => {
    const all = [...A.record.results].map((r) => keys.setResult(r.sessionId, r.id, r.revision)).sort();
    for (const limit of [1, 4, all.length, MAX_PAGE_SIZE]) {
      const pages = await allPages((o) => a.queryByPrefix(ranges.sessionSets('session-1'), SetResultSchema, o), limit);
      expect(pages.every((page) => page.items.length > 0 && page.items.length <= limit)).toBe(true);
      expect(pages.flatMap((page) => page.items.map(({ key }) => key))).toEqual(all);
    }
    const reversed = await a.queryByPrefix(ranges.sets(), SetResultSchema, { limit: 100, descending: true });
    expect(reversed.items.map(({ key }) => key)).toEqual(all.toReversed());
    const loads = (items: { data: { load?: { unit: string } | undefined } }[]) =>
      new Set(items.flatMap(({ data }) => (data.load ? [data.load.unit] : [])));
    expect(loads(reversed.items)).toEqual(new Set(['lb']));
    expect(loads((await b.queryByPrefix(ranges.sets(), SetResultSchema)).items)).toEqual(new Set(['kg']));
  });

  it('rejects cursors from another athlete, another query or no one', async () => {
    const { nextCursor } = await a.queryByPrefix(ranges.sets(), SetResultSchema, { limit: 2 });
    const cursor = nextCursor!;
    const rejected = { code: 'validation_failed', issues: [{ path: 'cursor' }] };
    await expect(b.queryByPrefix(ranges.sets(), SetResultSchema, { cursor })).rejects.toMatchObject(rejected);
    await expect(a.queryByPrefix(ranges.phases(), z.unknown(), { cursor })).rejects.toMatchObject(rejected);
    await expect(a.queryByPrefix(ranges.sets(), SetResultSchema, { cursor, descending: true })).rejects.toMatchObject(rejected);
    await expect(a.queryByPrefix(ranges.sets(), SetResultSchema, { cursor: 'junk' })).rejects.toMatchObject(rejected);
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as object;
    const moved = Buffer.from(JSON.stringify({ ...decoded, sk: 'OP#seed' })).toString('base64url');
    await expect(a.queryByPrefix(ranges.sets(), SetResultSchema, { cursor: moved })).rejects.toMatchObject(rejected);
  });

  it('bounds page sizes', async () => {
    for (const limit of [0, -1, 1.5, NaN, MAX_PAGE_SIZE + 1]) {
      await expect(a.queryByPrefix(ranges.sets(), z.unknown(), { limit })).rejects.toMatchObject({ issues: [{ path: 'limit' }] });
    }
  });

  it('lists one athlete’s exercise history in time order with every revision', async () => {
    const query = (store: TenantStore) => (o: PageOptions) => store.queryHistory('bench.flat.barbell', SetResultSchema, o);
    const items = (await allPages(query(a), 1)).flatMap((page) => page.items);
    expect(items.map(({ data }) => [data.id, data.revision, data.reps])).toEqual([
      ['bench-1', 1, 5],
      ['bench-1', 2, 4],
      ['bench-2', 1, 5],
      ['bench-3', 1, 5],
    ]);
    const other = await query(b)({});
    expect(other.items).toHaveLength(4);
    expect(other.items.every(({ data }) => data.load?.unit === 'kg')).toBe(true);
    const { nextCursor } = await query(a)({ limit: 1 });
    await expect(query(b)({ cursor: nextCursor! })).rejects.toMatchObject({ issues: [{ path: 'cursor' }] });
    const newest = await a.queryHistory('bench.flat.barbell', SetResultSchema, { descending: true, limit: 1 });
    expect(newest.items[0]?.data.id).toBe('bench-3');
    const later = await a.queryHistory('bench.flat.barbell', SetResultSchema, { from: items[2]!.data.completedAt! });
    expect(later.items.map(({ data }) => data.id)).toEqual(['bench-2', 'bench-3']);
  });

  it('exports every record of one athlete, and no bookkeeping', async () => {
    // More than one page, plus a type no list of known types mentions.
    for (let i = 0; i < MAX_PAGE_SIZE + 5; i++) {
      const at = new Date(Date.UTC(2026, 0, 5, 0, i)).toISOString();
      await a.putItem({ key: keys.metric('steps', at), type: 'metric', data: { i } }, 0);
    }
    await a.putItem({ key: 'ZONE#future' as never, type: 'future', data: { ok: true } }, 0);
    const { records } = await a.exportAll();
    const count = A.record.results.length;
    expect(records).toHaveLength(MAX_PAGE_SIZE + 5 + 1 + 3 + count);
    expect(new Set(records.map(({ key }) => key)).size).toBe(records.length);
    expect(records.some(({ type }) => type === 'operation')).toBe(false);
    expect(records.map(({ data }) => data)).toEqual(expect.arrayContaining([A.profile, A.phase, A.record.session]));

    const other = await b.exportAll();
    expect(other.records).toHaveLength(3 + count);
    expect(JSON.stringify(other)).not.toContain(A.subject);
    expect(JSON.stringify(other)).not.toContain('"lb"');
  });
});

describe('keys', () => {
  it('refuses IDs that could reach another key', () => {
    expect(() => keys.phase('a#b')).toThrow();
    expect(() => keys.setResult('s', '', 1)).toThrow();
    expect(() => keys.day('2026-13-01', 'phase-1', 'day-1')).toThrow();
  });

  it('sorts revisions numerically and keeps days inside inclusive bounds', () => {
    expect(keys.setResult('s', 'a', 10) > keys.setResult('s', 'a', 9)).toBe(true);
    const { from, to } = ranges.daysBetween('2026-01-05', '2026-01-07');
    const inside = (key: string) => key >= from && key <= to;
    expect([keys.day('2026-01-05', 'x', 'day-1'), keys.day('2026-01-07', 'zz', 'day-1')].every(inside)).toBe(true);
    expect([keys.day('2026-01-04', 'x', 'day-1'), keys.day('2026-01-08', 'a', 'day-1')].some(inside)).toBe(false);
    // One session ID being the start of another must not mix their sets.
    const sets = ranges.sessionSets('session-1');
    expect(keys.setResult('session-10', 'a', 1) <= sets.to && keys.setResult('session-10', 'a', 1) >= sets.from).toBe(false);
  });
});
