// SPDX-License-Identifier: Apache-2.0
// DynamoDB: the document-client calls in api/src/lib (sessions, authz, profiles,
// researcher applications, usage), against tables whose keys and GSIs are copied
// from infrastructure/api.yaml.
import { RUN_ID, Partly, assert, check, client, sdk, summary } from './lib.mjs';

const { DynamoDBClient, CreateTableCommand, DescribeTableCommand, UpdateTimeToLiveCommand } = sdk('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } = sdk('@aws-sdk/lib-dynamodb');
const raw = client(DynamoDBClient);
const ddb = DynamoDBDocumentClient.from(raw);

const S = (name) => ({ AttributeName: name, AttributeType: 'S' });
const key = (hash, range) => [{ AttributeName: hash, KeyType: 'HASH' }, ...(range ? [{ AttributeName: range, KeyType: 'RANGE' }] : [])];
const gsi = (IndexName, hash, range, projection) => ({ IndexName, KeySchema: key(hash, range), Projection: projection });

const t = {
  auth: `og-auth-${RUN_ID}`,
  authz: `og-authz-${RUN_ID}`,
  apps: `og-applications-${RUN_ID}`,
  usage: `og-usage-${RUN_ID}`,
  profile: `og-profile-${RUN_ID}`,
};
const tables = [
  { TableName: t.profile, AttributeDefinitions: [S('sub')], KeySchema: key('sub') },
  {
    TableName: t.auth, AttributeDefinitions: [S('pk'), S('sub')], KeySchema: key('pk'),
    GlobalSecondaryIndexes: [gsi('by-sub', 'sub', undefined, { ProjectionType: 'KEYS_ONLY' })],
  },
  { TableName: t.usage, AttributeDefinitions: [S('pk'), S('sk')], KeySchema: key('pk', 'sk') },
  {
    TableName: t.authz, AttributeDefinitions: [S('pk'), S('sk'), S('actorSub'), S('targetSub')], KeySchema: key('pk', 'sk'),
    GlobalSecondaryIndexes: [
      gsi('by-perm', 'sk', 'pk', { ProjectionType: 'INCLUDE', NonKeyAttributes: ['permissions'] }),
      gsi('audit-by-actor', 'actorSub', 'sk', { ProjectionType: 'KEYS_ONLY' }),
      gsi('audit-by-target', 'targetSub', 'sk', { ProjectionType: 'KEYS_ONLY' }),
    ],
  },
  {
    TableName: t.apps, AttributeDefinitions: [S('pk'), S('sk'), S('statusKey'), S('submittedAt'), S('id')], KeySchema: key('pk', 'sk'),
    GlobalSecondaryIndexes: [
      gsi('queue', 'statusKey', 'submittedAt', { ProjectionType: 'INCLUDE', NonKeyAttributes: ['id', 'name', 'form', 'version'] }),
      gsi('by-id', 'id', undefined, { ProjectionType: 'KEYS_ONLY' }),
    ],
  },
];

await check('CreateTable', 'seed: 5 tables, PAY_PER_REQUEST, GSIs KEYS_ONLY and INCLUDE', async () => {
  for (const def of tables) await raw.send(new CreateTableCommand({ ...def, BillingMode: 'PAY_PER_REQUEST' }));
  for (const def of tables) {
    const d = await raw.send(new DescribeTableCommand({ TableName: def.TableName }));
    assert(d.Table.TableStatus === 'ACTIVE', `${def.TableName} is ${d.Table.TableStatus}`);
  }
});
await check('UpdateTimeToLive', 'seed: ttl on AuthTable (never deletes locally; code checks expiry)', async () => {
  await raw.send(new UpdateTimeToLiveCommand({ TableName: t.auth, TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true } }));
});

const now = Math.floor(Date.now() / 1000);

// --- sessions.ts ---
await check('Put', "ConditionExpression 'attribute_not_exists(pk)' (createSession)", async () => {
  await ddb.send(new PutCommand({ TableName: t.auth, Item: { pk: 'SESSION#h1', sub: 'sub-1', username: 'u1', expiresAt: now + 60, ttl: now + 60 }, ConditionExpression: 'attribute_not_exists(pk)' }));
  try {
    await ddb.send(new PutCommand({ TableName: t.auth, Item: { pk: 'SESSION#h1', sub: 'x' }, ConditionExpression: 'attribute_not_exists(pk)' }));
  } catch (err) {
    assert(err.name === 'ConditionalCheckFailedException', err.name);
    return;
  }
  throw new Error('second put was accepted');
});
await check('Get', 'by key', async () => {
  const out = await ddb.send(new GetCommand({ TableName: t.auth, Key: { pk: 'SESSION#h1' } }));
  assert(out.Item?.sub === 'sub-1', JSON.stringify(out.Item));
});
await check('Update', "'ADD attempts :one' with condition and ReturnValues ALL_NEW (useMfaChallenge)", async () => {
  await ddb.send(new PutCommand({ TableName: t.auth, Item: { pk: 'MFA#c1', attempts: 0, expiresAt: now + 60, cognitoSession: 's', username: 'u1' } }));
  const params = (pk) => ({
    TableName: t.auth, Key: { pk },
    UpdateExpression: 'ADD attempts :one',
    ConditionExpression: 'attribute_exists(pk) AND attempts < :max AND expiresAt > :now',
    ExpressionAttributeValues: { ':one': 1, ':max': 3, ':now': now },
    ReturnValues: 'ALL_NEW',
  });
  for (let i = 1; i <= 3; i++) {
    const out = await ddb.send(new UpdateCommand(params('MFA#c1')));
    assert(out.Attributes?.attempts === i, `attempts ${out.Attributes?.attempts}`);
  }
  for (const pk of ['MFA#c1', 'MFA#missing']) {
    try {
      await ddb.send(new UpdateCommand(params(pk)));
      throw new Error(`${pk}: update accepted`);
    } catch (err) {
      assert(err.name === 'ConditionalCheckFailedException', `${pk}: ${err.name}`);
    }
  }
});
await check('Query', 'sparse GSI by-sub (KEYS_ONLY): only items with sub', async () => {
  await ddb.send(new PutCommand({ TableName: t.auth, Item: { pk: 'SESSION#h2', sub: 'sub-1' } }));
  await ddb.send(new PutCommand({ TableName: t.auth, Item: { pk: 'OAUTH#o1', verifier: 'v' } })); // no sub: not in the index
  const out = await ddb.send(new QueryCommand({
    TableName: t.auth, IndexName: 'by-sub', KeyConditionExpression: '#sub = :sub',
    ExpressionAttributeNames: { '#sub': 'sub' }, ExpressionAttributeValues: { ':sub': 'sub-1' },
  }));
  const pks = (out.Items ?? []).map((i) => i.pk).sort();
  assert(JSON.stringify(pks) === '["SESSION#h1","SESSION#h2"]', JSON.stringify(out.Items));
  assert(out.Items.every((i) => Object.keys(i).sort().join() === 'pk,sub'), `projection not KEYS_ONLY: ${JSON.stringify(out.Items)}`);
});
await check('Delete', 'by key', async () => {
  await ddb.send(new DeleteCommand({ TableName: t.auth, Key: { pk: 'SESSION#h2' } }));
  const out = await ddb.send(new GetCommand({ TableName: t.auth, Key: { pk: 'SESSION#h2' } }));
  assert(!out.Item, 'still there');
});

// --- authz.ts ---
await check('TransactWrite', 'Put + conditional audit Put + ADD on CONFIG/VERSION (authz write)', async () => {
  const write = (auditSk) => ddb.send(new TransactWriteCommand({
    TransactItems: [
      { Put: { TableName: t.authz, Item: { pk: 'ROLE#reviewer', sk: 'META', permissions: ['researchers:review'] } } },
      { Put: { TableName: t.authz, Item: { pk: 'AUDIT#2026-12', sk: auditSk, actorSub: 'sub-admin', targetSub: 'sub-1', action: 'role.update' }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Update: { TableName: t.authz, Key: { pk: 'CONFIG', sk: 'VERSION' }, UpdateExpression: 'ADD #v :one', ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':one': 1 } } },
    ],
  }));
  await write('AT#1');
  await write('AT#2');
  const v = await ddb.send(new GetCommand({ TableName: t.authz, Key: { pk: 'CONFIG', sk: 'VERSION' } }));
  assert(v.Item?.version === 2, `version ${v.Item?.version}`);
});
await check('TransactWrite', 'a failed condition cancels all items (TransactionCanceledException, CancellationReasons)', async () => {
  try {
    await ddb.send(new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: t.authz, Item: { pk: 'AUDIT#2026-12', sk: 'AT#1', actorSub: 'x' }, ConditionExpression: 'attribute_not_exists(pk)' } },
        { Update: { TableName: t.authz, Key: { pk: 'CONFIG', sk: 'VERSION' }, UpdateExpression: 'ADD #v :one', ExpressionAttributeNames: { '#v': 'version' }, ExpressionAttributeValues: { ':one': 1 } } },
      ],
    }));
    throw new Error('transaction accepted');
  } catch (err) {
    assert(err.name === 'TransactionCanceledException', `${err.name}: ${err.message}`);
    const codes = (err.CancellationReasons ?? []).map((r) => r.Code);
    const v = await ddb.send(new GetCommand({ TableName: t.authz, Key: { pk: 'CONFIG', sk: 'VERSION' } }));
    assert(v.Item?.version === 2, `version changed to ${v.Item?.version}: not atomic`);
    if (codes[0] !== 'ConditionalCheckFailed') throw new Partly(`CancellationReasons: ${JSON.stringify(codes)}`);
  }
});
await check('Query', "GSI by-perm (INCLUDE permissions): 'sk = :meta AND begins_with(pk, :prefix)'", async () => {
  await ddb.send(new PutCommand({ TableName: t.authz, Item: { pk: 'ROLE#admin', sk: 'META', permissions: ['*'], description: 'not projected' } }));
  await ddb.send(new PutCommand({ TableName: t.authz, Item: { pk: 'USER#sub-1', sk: 'META', permissions: [] } }));
  const out = await ddb.send(new QueryCommand({
    TableName: t.authz, IndexName: 'by-perm', KeyConditionExpression: 'sk = :meta AND begins_with(pk, :prefix)',
    ExpressionAttributeValues: { ':meta': 'META', ':prefix': 'ROLE#' },
  }));
  const pks = (out.Items ?? []).map((i) => i.pk);
  assert(JSON.stringify(pks) === '["ROLE#admin","ROLE#reviewer"]', JSON.stringify(pks));
  const admin = out.Items.find((i) => i.pk === 'ROLE#admin');
  if ('description' in admin) throw new Partly('INCLUDE projection not applied: non-projected attribute returned');
});
await check('Query', 'sparse GSI audit-by-target (KEYS_ONLY)', async () => {
  const out = await ddb.send(new QueryCommand({
    TableName: t.authz, IndexName: 'audit-by-target', KeyConditionExpression: '#a = :sub',
    ExpressionAttributeNames: { '#a': 'targetSub' }, ExpressionAttributeValues: { ':sub': 'sub-1' },
  }));
  assert((out.Items ?? []).length === 2, JSON.stringify(out.Items));
});

// --- researcher.ts / researcher-review.ts ---
await check('TransactWrite', "two conditional Puts (OPEN marker + application), then 'attribute_not_exists' refusal", async () => {
  const pk = 'USER#sub-2';
  const app = { pk, sk: 'APP#2026-12-09#a1', id: 'a1', statusKey: 'pending', submittedAt: '2026-12-09T10:00:00Z', name: 'N', form: { x: 1 }, version: 1, status: 'pending', secret: 'not projected' };
  const tx = () => ddb.send(new TransactWriteCommand({
    TransactItems: [
      { Put: { TableName: t.apps, Item: { pk, sk: 'OPEN', applicationSk: app.sk, at: 'now' }, ConditionExpression: 'attribute_not_exists(pk)' } },
      { Put: { TableName: t.apps, Item: app, ConditionExpression: 'attribute_not_exists(pk)' } },
    ],
  }));
  await tx();
  try {
    await tx();
  } catch (err) {
    assert(err.name === 'TransactionCanceledException', err.name);
    return;
  }
  throw new Error('second submission accepted');
});
await check('TransactWrite', 'Update with nested-path condition (#resubmission.#option) + Put', async () => {
  const pk = 'USER#sub-3';
  await ddb.send(new PutCommand({ TableName: t.apps, Item: { pk, sk: 'APP#1', status: 'rejected', version: 1, resubmission: { option: 'edit' } } }));
  await ddb.send(new TransactWriteCommand({
    TransactItems: [
      {
        Update: {
          TableName: t.apps, Key: { pk, sk: 'APP#1' },
          UpdateExpression: 'SET #status = :pending, #version = :next',
          ConditionExpression: '#status = :rejected AND #version = :version AND #resubmission.#option = :edit',
          ExpressionAttributeNames: { '#status': 'status', '#version': 'version', '#resubmission': 'resubmission', '#option': 'option' },
          ExpressionAttributeValues: { ':pending': 'pending', ':next': 2, ':rejected': 'rejected', ':version': 1, ':edit': 'edit' },
        },
      },
      { Put: { TableName: t.apps, Item: { pk, sk: 'APP#1#V#1', status: 'rejected' }, ConditionExpression: 'attribute_not_exists(pk)' } },
    ],
  }));
  const out = await ddb.send(new GetCommand({ TableName: t.apps, Key: { pk, sk: 'APP#1' } }));
  assert(out.Item.status === 'pending' && out.Item.version === 2, JSON.stringify(out.Item));
});
await check('Query', 'GSI queue (INCLUDE id,name,form,version) and GSI by-id (KEYS_ONLY)', async () => {
  const q = await ddb.send(new QueryCommand({ TableName: t.apps, IndexName: 'queue', KeyConditionExpression: 'statusKey = :s', ExpressionAttributeValues: { ':s': 'pending' } }));
  assert(q.Items?.length === 1 && q.Items[0].id === 'a1' && q.Items[0].form?.x === 1, JSON.stringify(q.Items));
  const b = await ddb.send(new QueryCommand({ TableName: t.apps, IndexName: 'by-id', KeyConditionExpression: 'id = :id', ExpressionAttributeValues: { ':id': 'a1' } }));
  assert(b.Items?.length === 1 && b.Items[0].sk === 'APP#2026-12-09#a1', JSON.stringify(b.Items));
  if ('secret' in q.Items[0]) throw new Partly('INCLUDE projection not applied on queue');
});

// --- usage.ts / usage-read.ts ---
await check('Update', "counter 'ADD n :one' creating the item", async () => {
  for (let i = 0; i < 3; i++) {
    await ddb.send(new UpdateCommand({ TableName: t.usage, Key: { pk: 'DAY#2026-12-09', sk: 'page#/blog/:slug' }, UpdateExpression: 'ADD #n :one', ExpressionAttributeNames: { '#n': 'n' }, ExpressionAttributeValues: { ':one': 1 } }));
  }
  const out = await ddb.send(new GetCommand({ TableName: t.usage, Key: { pk: 'DAY#2026-12-09', sk: 'page#/blog/:slug' } }));
  assert(out.Item?.n === 3, JSON.stringify(out.Item));
});
await check('Query', 'pagination with ExclusiveStartKey / LastEvaluatedKey', async () => {
  for (let i = 0; i < 5; i++) await ddb.send(new PutCommand({ TableName: t.usage, Item: { pk: 'DAY#2026-12-08', sk: `api#r${i}`, n: i } }));
  const seen = [];
  let start;
  let pages = 0;
  do {
    const out = await ddb.send(new QueryCommand({ TableName: t.usage, KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': 'DAY#2026-12-08' }, ExclusiveStartKey: start, Limit: 2 }));
    seen.push(...(out.Items ?? []));
    start = out.LastEvaluatedKey;
    pages++;
  } while (start && pages < 10);
  assert(seen.length === 5 && pages >= 3, `${seen.length} items in ${pages} pages`);
});

// --- profiles.ts ---
await check('Update', "'attribute_exists(#sub)' condition on a missing profile", async () => {
  try {
    await ddb.send(new UpdateCommand({ TableName: t.profile, Key: { sub: 'nobody' }, UpdateExpression: 'SET givenName = :g', ConditionExpression: 'attribute_exists(#sub)', ExpressionAttributeNames: { '#sub': 'sub' }, ExpressionAttributeValues: { ':g': 'x' } }));
  } catch (err) {
    assert(err.name === 'ConditionalCheckFailedException', err.name);
    return;
  }
  throw new Error('update of a missing item accepted');
});
summary();
