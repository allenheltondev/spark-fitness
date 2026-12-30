import { describe, expect, it, vi } from 'vitest';
import { StoreBusyError } from '../errors';
import { createDynamoTable } from './dynamoTable';
import { ConditionFailedError, type TableItem } from './table';

const item: TableItem = { pk: 'USER#synthetic', sk: 'PROFILE', type: 'profile', revision: 2, data: { a: 1 } };
const cancelled = (...codes: string[]) =>
  Object.assign(new Error('cancelled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: codes.map((Code) => ({ Code })),
  });

function setup(send: (command: { input: unknown }) => Promise<unknown>) {
  const spy = vi.fn(send);
  const table = createDynamoTable({ tableName: 't', client: { send: spy as never }, delay: () => Promise.resolve() });
  return { table, spy, input: () => spy.mock.calls.at(-1)?.[0].input };
}

describe('generated requests', () => {
  it('writes with a condition on every item', async () => {
    const { table, input } = setup(() => Promise.resolve({}));
    await table.write([
      { type: 'put', item, condition: { state: 'revision', revision: 1 } },
      { type: 'put', item: { ...item, sk: 'OP#1' }, condition: { state: 'absent' } },
      { type: 'delete', key: { pk: item.pk, sk: 'DAY#x' }, condition: { state: 'revision', revision: 4 } },
    ]);
    const revision = (expected: number) => ({
      ConditionExpression: '#revision = :expected',
      ExpressionAttributeNames: { '#revision': 'revision' },
      ExpressionAttributeValues: { ':expected': expected },
    });
    expect(input()).toEqual({
      TransactItems: [
        { Put: { TableName: 't', Item: item, ...revision(1) } },
        { Put: { TableName: 't', Item: { ...item, sk: 'OP#1' }, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Delete: { TableName: 't', Key: { pk: item.pk, sk: 'DAY#x' }, ...revision(4) } },
      ],
    });
  });

  it('pins every query to one partition', async () => {
    const { table, input } = setup(() => Promise.resolve({ Items: [item], LastEvaluatedKey: {} }));
    const page = await table.query({ pk: item.pk, from: 'SET#', to: 'SET#~', limit: 5, after: { sk: 'SET#a' } });
    expect(page).toEqual({ items: [item], more: true });
    expect(input()).toEqual({
      TableName: 't',
      ConsistentRead: true,
      KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to',
      ExpressionAttributeNames: { '#pk': 'pk', '#sk': 'sk' },
      ExpressionAttributeValues: { ':pk': item.pk, ':from': 'SET#', ':to': 'SET#~' },
      ScanIndexForward: true,
      Limit: 5,
      ExclusiveStartKey: { pk: item.pk, sk: 'SET#a' },
    });
  });

  it('resumes an index query with both keys', async () => {
    const { table, input } = setup(() => Promise.resolve({}));
    const pk = 'USER#synthetic#EX#bench.flat.barbell';
    await table.query({ index: 'gsi1', pk, from: ' ', to: '~', limit: 5, descending: true, after: { sk: 'SET#a', gsi1sk: 'T' } });
    expect(input()).toMatchObject({
      IndexName: 'gsi1',
      ScanIndexForward: false,
      ExpressionAttributeNames: { '#pk': 'gsi1pk', '#sk': 'gsi1sk' },
      ExclusiveStartKey: { pk: 'USER#synthetic', sk: 'SET#a', gsi1pk: pk, gsi1sk: 'T' },
    });
    expect(input()).not.toHaveProperty('ConsistentRead');
  });
});

describe('failed transactions', () => {
  const write = [{ type: 'put', item, condition: { state: 'absent' } }] as const;

  it('reports which conditions failed', async () => {
    const { table } = setup(() => Promise.reject(cancelled('None', 'ConditionalCheckFailed', 'TransactionConflict')));
    await expect(table.write(write)).rejects.toEqual(new ConditionFailedError([1]));
  });

  it('retries contention, then gives up as busy', async () => {
    let calls = 0;
    const recovering = setup(() => (++calls < 3 ? Promise.reject(cancelled('TransactionConflict')) : Promise.resolve({})));
    await recovering.table.write(write);
    expect(calls).toBe(3);
    const stuck = setup(() => Promise.reject(cancelled('TransactionConflict')));
    await expect(stuck.table.write(write)).rejects.toBeInstanceOf(StoreBusyError);
    expect(stuck.spy).toHaveBeenCalledTimes(4);
  });

  it('does not retry or disguise other failures', async () => {
    const { table, spy } = setup(() => Promise.reject(new Error('denied')));
    await expect(table.write(write)).rejects.toThrow('denied');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
