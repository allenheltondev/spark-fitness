import { setTimeout as sleep } from 'node:timers/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { StoreBusyError } from '../errors';
import { ConditionFailedError, type Table, type TableItem, type TableQuery, type TableWrite } from './table';

const ATTEMPTS = 4;

/** Everything goes through TransactWrite, so one and many writes share the same failure handling. */
export function createDynamoTable(options: {
  tableName: string;
  indexName?: string;
  client?: Pick<DynamoDBDocumentClient, 'send'>;
  delay?: (ms: number) => Promise<unknown>;
}): Table {
  const { tableName, indexName = 'gsi1', delay = sleep } = options;
  const client =
    options.client ??
    DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

  return {
    async get({ pk, sk }) {
      const { Item } = await client.send(new GetCommand({ TableName: tableName, Key: { pk, sk }, ConsistentRead: true }));
      return Item as TableItem | undefined;
    },

    async write(writes) {
      const command = { TransactItems: writes.map((write) => toTransactItem(tableName, write)) };
      for (let attempt = 1; ; attempt++) {
        try {
          await client.send(new TransactWriteCommand(command));
          return;
        } catch (error) {
          const reasons = cancellationReasons(error);
          const failed = reasons.flatMap((reason, i) => (reason === 'ConditionalCheckFailed' ? [i] : []));
          if (failed.length > 0) throw new ConditionFailedError(failed);
          // Another transaction held an item. Nothing was written, so trying again is safe.
          if (!reasons.includes('TransactionConflict')) throw error;
          if (attempt === ATTEMPTS) throw new StoreBusyError();
          await delay(25 * 2 ** attempt * (0.5 + Math.random()));
        }
      }
    },

    async query(query) {
      const { Items = [], LastEvaluatedKey } = await client.send(new QueryCommand(toQuery(tableName, indexName, query)));
      return { items: Items as TableItem[], more: LastEvaluatedKey !== undefined };
    },
  };
}

function toTransactItem(
  TableName: string,
  write: TableWrite,
): NonNullable<TransactWriteCommandInput['TransactItems']>[number] {
  const condition =
    write.condition.state === 'absent'
      ? { ConditionExpression: 'attribute_not_exists(pk)' }
      : {
          ConditionExpression: '#revision = :expected',
          ExpressionAttributeNames: { '#revision': 'revision' },
          ExpressionAttributeValues: { ':expected': write.condition.revision },
        };
  return write.type === 'put'
    ? { Put: { TableName, Item: { ...write.item }, ...condition } }
    : { Delete: { TableName, Key: { pk: write.key.pk, sk: write.key.sk }, ...condition } };
}

function toQuery(tableName: string, indexName: string, query: TableQuery) {
  const { index, pk, from, to, limit, descending = false, after } = query;
  return {
    TableName: tableName,
    ...(index ? { IndexName: indexName } : { ConsistentRead: true }),
    KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to',
    ExpressionAttributeNames: { '#pk': index ? 'gsi1pk' : 'pk', '#sk': index ? 'gsi1sk' : 'sk' },
    ExpressionAttributeValues: { ':pk': pk, ':from': from, ':to': to },
    ScanIndexForward: !descending,
    Limit: limit,
    ...(after && {
      ExclusiveStartKey: index
        ? { pk: tablePartition(pk), sk: after.sk, gsi1pk: pk, gsi1sk: after.gsi1sk }
        : { pk, sk: after.sk },
    }),
  };
}

/** Index partitions are `USER#<sub>#EX#<variant>`; the table partition is the first part. */
const tablePartition = (indexPartition: string) => indexPartition.split('#').slice(0, 2).join('#');

function cancellationReasons(error: unknown): (string | undefined)[] {
  if (!(error instanceof Error) || error.name !== 'TransactionCanceledException') return [];
  const { CancellationReasons = [] } = error as { CancellationReasons?: { Code?: string }[] };
  return CancellationReasons.map(({ Code }) => Code);
}
