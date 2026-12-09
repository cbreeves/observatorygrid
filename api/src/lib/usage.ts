// Usage counters (docs/design/usage-counting.md): daily totals only, never anything that
// identifies a person. count() buffers within an invocation; flush() writes one
// `ADD n` per distinct counter. Write errors are logged and never fail a request.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';

export type UsageWrite = (input: { table: string; pk: string; sk: string; n: number }) => Promise<unknown>;

let buffer = new Map<string, number>();
let writer: UsageWrite | undefined;
let client: DynamoDBDocumentClient | undefined;

/** Replaces the DynamoDB writer; for tests. Pass undefined to restore the default. */
export function setUsageWriter(fn: UsageWrite | undefined): void {
  writer = fn;
}

function defaultWrite({ table, pk, sk, n }: { table: string; pk: string; sk: string; n: number }) {
  client ??= DynamoDBDocumentClient.from(new DynamoDBClient({}));
  return client.send(
    new UpdateCommand({
      TableName: table,
      Key: { pk, sk },
      UpdateExpression: 'ADD n :n',
      ExpressionAttributeValues: { ':n': n },
    }),
  );
}

/** `2xx`, `4xx`, ... for a status code. */
export const statusClass = (status: number) => `${Math.floor(status / 100)}xx`;

/** Adds 1 to the counter `<kind>#<parts joined by #>` for today (UTC). */
export function count(kind: string, ...parts: string[]): void {
  if (!process.env.USAGE_TABLE) return;
  const sk = [kind, ...parts].join('#');
  buffer.set(sk, (buffer.get(sk) ?? 0) + 1);
}

/** Writes the buffered counters in parallel. Never throws. */
export async function flush(): Promise<void> {
  const table = process.env.USAGE_TABLE;
  const pending = buffer;
  buffer = new Map();
  if (!table || pending.size === 0) return;
  const pk = `DAY#${new Date().toISOString().slice(0, 10)}`;
  const write = writer ?? defaultWrite;
  await Promise.all(
    [...pending].map(async ([sk, n]) => {
      try {
        await write({ table, pk, sk, n });
      } catch (err) {
        // The error name only: nothing from the request may reach the logs.
        console.error('Usage counter write failed', err instanceof Error ? err.name : 'error');
      }
    }),
  );
}
