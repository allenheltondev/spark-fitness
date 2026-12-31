import type { fixtures } from '@spark/domain';
import type { GetCommand, QueryCommand, TransactWriteCommand, TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { createDynamoTable } from './dynamoTable';
import { createMemoryTable } from './memoryTable';
import { keys } from './keys';
import type { TenantStore } from './tenantStore';
import { ConditionFailedError, type Table, type TableItem, type TableQuery, type TableWrite } from './table';

type Put = NonNullable<NonNullable<TransactWriteCommandInput['TransactItems']>[number]['Put']>;
type Command = GetCommand | QueryCommand | TransactWriteCommand;

/**
 * Runs the real DynamoTable against a stub that understands exactly the expressions it generates and
 * throws on anything else. This checks our requests and error handling, not DynamoDB itself.
 */
export function createStubbedDynamoTable(): Table {
  const memory = createMemoryTable();

  const condition = (part: Pick<Put, 'ConditionExpression' | 'ExpressionAttributeValues'>) => {
    if (part.ConditionExpression === 'attribute_not_exists(pk)') return { state: 'absent' } as const;
    if (part.ConditionExpression === '#revision = :expected') {
      return { state: 'revision', revision: part.ExpressionAttributeValues?.[':expected'] as number } as const;
    }
    throw new Error(`Unsupported condition ${part.ConditionExpression}`);
  };

  async function send({ input }: Command): Promise<unknown> {
    if ('TransactItems' in input) {
      const writes = input.TransactItems!.map((item): TableWrite => {
        if (item.Put) return { type: 'put', item: item.Put.Item as TableItem, condition: condition(item.Put) };
        if (item.Delete) {
          return { type: 'delete', key: item.Delete.Key as TableItem, condition: condition(item.Delete) };
        }
        throw new Error('Unsupported transaction item');
      });
      return memory.write(writes).catch((error: unknown) => {
        if (!(error instanceof ConditionFailedError)) throw error;
        throw Object.assign(new Error('cancelled'), {
          name: 'TransactionCanceledException',
          CancellationReasons: writes.map((_, i) => ({ Code: error.failed.includes(i) ? 'ConditionalCheckFailed' : 'None' })),
        });
      });
    }
    if ('KeyConditionExpression' in input) {
      if (input.KeyConditionExpression !== '#pk = :pk AND #sk BETWEEN :from AND :to') throw new Error('Unsupported query');
      const values = input.ExpressionAttributeValues as { ':pk': string; ':from': string; ':to': string };
      const query: TableQuery = {
        ...(input.IndexName && { index: 'gsi1' as const }),
        pk: values[':pk'],
        from: values[':from'],
        to: values[':to'],
        limit: input.Limit!,
        descending: input.ScanIndexForward === false,
        ...(input.ExclusiveStartKey && { after: input.ExclusiveStartKey as { sk: string; gsi1sk?: string } }),
      };
      const { items, more } = await memory.query(query);
      const last = items.at(-1);
      return { Items: items, ...(more && last && { LastEvaluatedKey: { pk: last.pk, sk: last.sk } }) };
    }
    if ('Key' in input) return { Item: await memory.get(input.Key as TableItem) };
    throw new Error('Unsupported command');
  }

  return createDynamoTable({ tableName: 'synthetic-table', client: { send: send as never } });
}

/** Generic records for store tests. The services store phases and sets in their own shape. */
export async function seedRaw(
  store: TenantStore,
  { profile, phase, record }: Pick<fixtures.SyntheticAthlete, 'profile' | 'phase' | 'record'>,
): Promise<void> {
  await store.withIdempotency('seed', { action: 'seed', phase: phase.name }, (tx) => {
    tx.put({ key: keys.profile(), type: 'profile', data: profile }, 0);
    tx.append({ key: keys.phase(phase.id), type: 'phase', data: phase });
    tx.append({ key: keys.session(record.session.id), type: 'session', data: record.session });
    for (const result of record.results) {
      tx.append({
        key: keys.setResult(result.sessionId, result.id, result.revision),
        type: 'set',
        data: result,
        history: {
          exercise: result.exercise,
          at: result.completedAt ?? result.recordedAt,
          sessionId: result.sessionId,
          resultId: result.id,
          revision: result.revision,
        },
      });
    }
    return null;
  });
}
