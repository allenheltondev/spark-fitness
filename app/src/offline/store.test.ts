import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccounts, RETENTION_MS } from './accounts';
import { createIdbStore } from './store';
import type { Entry } from './types';

const entry = (operationId: string, order: number): Entry => ({
  operationId,
  order,
  sessionId: 's-1',
  at: '2030-03-13T15:00:00.000Z',
  change: { kind: 'undo', targetId: 'squat-1' },
  attempts: 0,
  status: 'pending',
  label: 'x',
});
const read = (key: string, minute: number) => ({ key, fetchedAt: new Date(Date.UTC(2030, 0, 1, 0, minute)).toISOString(), data: key });

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  localStorage.clear();
});

it('returns the queue in order and forgets the oldest reads', async () => {
  const store = createIdbStore('aurora');
  await store.commit({ add: [entry('b', 2), entry('a', 1), entry('c', 3)] });
  await store.commit({ remove: ['c'] });
  for (let i = 0; i < 45; i += 1) await store.commit({ read: read(`r-${i}`, i) });
  expect((await store.load()).queue.map(({ operationId }) => operationId)).toEqual(['a', 'b']);
  expect(await store.read('r-44')).toMatchObject({ data: 'r-44' });
  expect(await store.read('r-0')).toBeUndefined();
  await store.destroy();
});

it('tells work from a mere position', async () => {
  const store = createIdbStore('aurora');
  expect(await store.hasWork()).toBe(false);
  await store.commit({ add: [{ ...entry('a', 1), change: { kind: 'execution', milestone: false } as Entry['change'] }] });
  expect(await store.hasWork()).toBe(false);
  await store.commit({ add: [entry('b', 2)] });
  expect(await store.hasWork()).toBe(true);
  await store.destroy();
});

it('gives every athlete a database of their own', async () => {
  const [aurora, borealis] = [createIdbStore('aurora'), createIdbStore('borealis')];
  await aurora.commit({ add: [entry('a', 1)], read: read('today', 1) });
  expect((await borealis.load()).queue).toEqual([]);
  expect(await borealis.read('today')).toBeUndefined();
  await borealis.destroy();
  expect((await aurora.load()).queue).toHaveLength(1);
  expect((await indexedDB.databases()).map(({ name }) => name)).toEqual(['spark:aurora']);
});

describe('accounts', () => {
  const setup = () => {
    let time = 1_000;
    const remove = vi.fn(() => Promise.resolve());
    return { accounts: createAccounts({ now: () => time, remove }), remove, wait: (ms: number) => (time += ms) };
  };

  it('deletes what another athlete left, unless it was never sent', async () => {
    const { accounts, remove } = setup();
    accounts.use('aurora', true);
    accounts.use('celeste', false);
    localStorage.setItem('spark.celebrated.celeste', '[]');
    localStorage.setItem('spark.training.celeste/s-1', '{}');
    await accounts.sweep('borealis');
    expect(remove.mock.calls).toEqual([['celeste']]);
    expect(Object.keys(localStorage)).toEqual(['spark.accounts']);
    expect(accounts.wasInterrupted('aurora')).toBe(true);
    expect(accounts.wasInterrupted('borealis')).toBe(false);
    accounts.use('aurora', false);
    expect(accounts.wasInterrupted('aurora')).toBe(false);
  });

  it('keeps what could not be read as long as unsent work', async () => {
    const { accounts, remove, wait } = setup();
    accounts.use('aurora', false);
    accounts.use('aurora', undefined);
    accounts.use('celeste', undefined);
    await accounts.sweep(null);
    expect(remove).not.toHaveBeenCalled();
    // One good look is enough to settle it.
    accounts.use('celeste', false);
    await accounts.sweep(null);
    expect(remove.mock.calls).toEqual([['celeste']]);
    wait(RETENTION_MS + 1);
    await accounts.sweep(null);
    expect(remove.mock.calls).toEqual([['celeste'], ['aurora']]);
  });

  it('remembers unsent work and an interrupted session through a failed read', async () => {
    const { accounts } = setup();
    accounts.use('aurora', true);
    await accounts.sweep(null);
    accounts.use('aurora', undefined);
    expect(JSON.parse(localStorage.getItem('spark.accounts')!)).toEqual({ aurora: { usedAt: 1_000, unsent: true, interrupted: true, unread: true } });
    expect(accounts.wasInterrupted('aurora')).toBe(true);
  });

  it('keeps unsent work for thirty days and never deletes the current athlete', async () => {
    const { accounts, remove, wait } = setup();
    accounts.use('aurora', true);
    wait(RETENTION_MS);
    await accounts.sweep(null);
    expect(remove).not.toHaveBeenCalled();
    wait(1);
    await accounts.sweep('aurora');
    expect(remove).not.toHaveBeenCalled();
    await accounts.sweep(null);
    expect(remove.mock.calls).toEqual([['aurora']]);
  });
});
