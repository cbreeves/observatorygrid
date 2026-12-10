import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { AdminAddUserToGroupCommand, AdminGetUserCommand, AdminListGroupsForUserCommand, AdminRemoveUserFromGroupCommand } from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { AuthzStore, type DocClient } from '../src/lib/authz.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { createHandler, OPEN_SK, type ResearcherDeps } from '../src/handlers/researcher.ts';
import { changedFields, MAX_MESSAGE, MAX_NOTE } from '../src/lib/researcher-review.ts';

type Item = Record<string, unknown>;

const APPLICANT = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const REVIEWER = '5e5e5e5e-eeee-4eee-8eee-333333333333';
const OTHER_REVIEWER = '7c7c7c7c-cccc-4ccc-8ccc-444444444444';
const NOTICE = '2026-12-draft';
const NOW = '2026-12-09T12:00:00.000Z';
const PK = `USER#${APPLICANT}`;
const REVIEW = ['authenticated', 'researchers:review'];
const DAY = 86_400_000;

function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fake DynamoDB (no AWS)

/**
 * The applications, profile and authz tables: the reads the review routes make
 * (partition Query, the by-id and queue indexes, profile Get), the
 * tokensValidAfter Update, and TransactWrite with the conditions they use. A
 * failed condition cancels the whole transaction, as DynamoDB does.
 */
class FakeDb {
  apps: Item[] = [];
  authz: Item[] = [];
  profiles: Item[] = [{ sub: APPLICANT, givenName: 'Ada', familyName: 'Lovelace', email: 'ada@example.test' }];
  /** Every command, in order, by a short name. */
  log: string[] = [];
  /** Runs before a transaction is applied (to simulate a concurrent writer). */
  beforeTransact: (() => void) | undefined;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  table(name: unknown): Item[] {
    if (name === 'applications') return this.apps;
    if (name === 'authz') return this.authz;
    throw new Error(`unexpected table ${String(name)}`);
  }

  find(pk: unknown, sk: unknown, table = 'applications') {
    return this.table(table).find((i) => i.pk === pk && i.sk === sk);
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    if (cmd instanceof GetCommand) {
      this.log.push('get');
      if (input.TableName === 'authz') {
        // Role exclusions (ROLE#<group>/EXCL#researcher), by key.
        const key = input.Key as Item;
        assert.equal(input.ConsistentRead, true);
        return { Item: structuredClone(this.find(key.pk, key.sk, 'authz')) };
      }
      assert.equal(input.TableName, 'profile');
      return { Item: structuredClone(this.profiles.find((p) => p.sub === (input.Key as Item).sub)) };
    }
    if (cmd instanceof QueryCommand) {
      this.log.push(`query:${(input.IndexName as string) ?? 'table'}`);
      return this.query(input);
    }
    if (cmd instanceof UpdateCommand) {
      this.log.push('update');
      return this.update(input);
    }
    if (cmd instanceof TransactWriteCommand) {
      this.log.push('transact');
      return this.transact(input.TransactItems as Item[]);
    }
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  query(input: Item) {
    assert.equal(input.TableName, 'applications');
    const values = input.ExpressionAttributeValues as Item;
    const appItems = this.apps.filter((i) => /^APP#[^#]+#[^#]+$/.test(String(i.sk)));
    if (input.IndexName === 'by-id') {
      assert.equal(input.KeyConditionExpression, 'id = :id');
      return { Items: appItems.filter((i) => i.id === values[':id']).map((i) => ({ pk: i.pk, sk: i.sk, id: i.id })) };
    }
    if (input.IndexName === 'queue') {
      assert.equal(input.KeyConditionExpression, 'statusKey = :s');
      const matches = appItems
        .filter((i) => i.statusKey === values[':s'])
        .sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)) || String(a.pk).localeCompare(String(b.pk)));
      if (input.Select === 'COUNT') return { Count: matches.length };
      assert.equal(input.ScanIndexForward, true);
      const startKey = input.ExclusiveStartKey as Item | undefined;
      const start = startKey ? matches.findIndex((i) => i.pk === startKey.pk && i.sk === startKey.sk) + 1 : 0;
      const limit = (input.Limit as number | undefined) ?? matches.length;
      const page = matches.slice(start, start + limit);
      const more = start + limit < matches.length;
      const last = page[page.length - 1];
      return {
        Items: page.map((i) => ({ pk: i.pk, sk: i.sk, statusKey: i.statusKey, submittedAt: i.submittedAt, id: i.id, name: i.name, form: structuredClone(i.form), version: i.version })),
        LastEvaluatedKey: more ? { pk: last.pk, sk: last.sk, statusKey: last.statusKey, submittedAt: last.submittedAt } : undefined,
      };
    }
    assert.equal(input.KeyConditionExpression, 'pk = :pk');
    assert.equal(input.ConsistentRead, true);
    return { Items: this.apps.filter((i) => i.pk === values[':pk']).map((i) => structuredClone(i)) };
  }

  update(input: Item) {
    assert.equal(input.TableName, 'authz');
    assert.equal(input.UpdateExpression, 'SET tokensValidAfter = :t');
    const key = input.Key as Item;
    const existing = this.find(key.pk, key.sk, 'authz');
    const t = (input.ExpressionAttributeValues as Item)[':t'];
    if (existing) existing.tokensValidAfter = t;
    else this.authz.push({ ...key, tokensValidAfter: t });
    return {};
  }

  check(item: Item | undefined, input: Item) {
    const expr = input.ConditionExpression as string | undefined;
    if (!expr) return true;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (input.ExpressionAttributeValues ?? {}) as Item;
    return expr.split(' AND ').every((part) => {
      let m: RegExpExecArray | null;
      if ((m = /^attribute_not_exists\((\w+)\)$/.exec(part))) return !item || item[m[1]] === undefined;
      if ((m = /^(#\w+) = (:\w+)$/.exec(part))) return item !== undefined && item[names[m[1]]] === values[m[2]];
      throw new Error(`unexpected condition ${part}`);
    });
  }

  transact(items: Item[]) {
    this.beforeTransact?.();
    const ops = items.map((op) => {
      const [kind, input] = Object.entries(op)[0] as [string, Item];
      const key = kind === 'Put' ? (input.Item as Item) : (input.Key as Item);
      return { kind, input, key, table: this.table(input.TableName) };
    });
    const failed = ops.some(({ input, key, table }) => !this.check(table.find((i) => i.pk === key.pk && i.sk === key.sk), input));
    if (failed) throw awsError('TransactionCanceledException');
    for (const { kind, input, key, table } of ops) {
      const index = table.findIndex((i) => i.pk === key.pk && i.sk === key.sk);
      if (kind === 'Update') {
        assert.equal(input.UpdateExpression, 'ADD #v :one');
        const current = index >= 0 ? table[index] : undefined;
        const next = { ...key, version: Number(current?.version ?? 0) + 1 };
        if (index >= 0) table[index] = next;
        else table.push(next);
        continue;
      }
      if (index >= 0) table.splice(index, 1);
      if (kind === 'Put') table.push(structuredClone(input.Item as Item));
      else assert.equal(kind, 'Delete');
    }
    return {};
  }
}

// ------------------------------------------------------------ fake Cognito

class FakeCognito {
  calls: { name: string; input: Item }[] = [];
  groups = new Map<string, string[]>();
  fail: string | undefined;
  missing = false;
  /** Shared with the db log, to check the order of approval's steps. */
  readonly log: string[];
  constructor(log: string[]) {
    this.log = log;
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    const name = (cmd as object).constructor.name.replace(/Command$/, '');
    this.calls.push({ name, input });
    this.log.push(`cognito:${name}`);
    assert.equal(input.UserPoolId, 'pool');
    if (this.fail === name) throw awsError('InternalErrorException');
    if (this.missing) throw awsError('UserNotFoundException');
    const username = String(input.Username);
    if (cmd instanceof AdminAddUserToGroupCommand) {
      const groups = this.groups.get(username) ?? [];
      if (!groups.includes(String(input.GroupName))) this.groups.set(username, [...groups, String(input.GroupName)]);
      return {};
    }
    if (cmd instanceof AdminRemoveUserFromGroupCommand) {
      this.groups.set(username, (this.groups.get(username) ?? []).filter((g) => g !== input.GroupName));
      return {};
    }
    if (cmd instanceof AdminGetUserCommand) {
      return {
        Username: username,
        UserCreateDate: new Date(Date.parse(NOW) - 400 * DAY),
        UserAttributes: [
          { Name: 'sub', Value: APPLICANT },
          { Name: 'email_verified', Value: 'true' },
          { Name: 'identities', Value: JSON.stringify([{ providerName: 'Google', userId: '12345' }]) },
        ],
        UserMFASettingList: ['SOFTWARE_TOKEN_MFA'],
      };
    }
    if (cmd instanceof AdminListGroupsForUserCommand) {
      return { Groups: (this.groups.get(username) ?? []).map((GroupName) => ({ GroupName })) };
    }
    throw new Error(`unexpected Cognito command ${name}`);
  }
}

// ------------------------------------------------------------ helpers

let db: FakeDb;
let cognito: FakeCognito;
let usage: string[];
let clock: number;
let errors: unknown[][];
let sent: { input: Item }[];
let sendFails: boolean;
let waits: number[];
const originalError = console.error;

beforeEach(() => {
  db = new FakeDb();
  cognito = new FakeCognito(db.log);
  usage = [];
  errors = [];
  sent = [];
  sendFails = false;
  waits = [];
  clock = Date.parse(NOW);
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async ({ sk, n }) => {
    for (let i = 0; i < n; i++) usage.push(sk);
  });
  console.error = (...args: unknown[]) => void errors.push(args);
});

afterEach(() => {
  setUsageWriter(undefined);
  delete process.env.USAGE_TABLE;
  console.error = originalError;
});

function deps(): ResearcherDeps {
  return {
    db: db.client,
    tables: { applications: 'applications', profile: 'profile' },
    noticeVersion: NOTICE,
    clock: () => clock,
    newId: () => 'new-id',
    cognito,
    userPoolId: 'pool',
    authzTable: 'authz',
    store: new AuthzStore({ db: db.client, table: 'authz', clock: () => clock }),
    wait: async (ms) => void waits.push(ms),
    mailer: {
      client: {
        send: async (cmd: unknown) => {
          if (sendFails) throw awsError('MessageRejected');
          sent.push(cmd as { input: Item });
          return {};
        },
      },
      from: 'ObservatoryGrid <no-reply@example.test>',
      configurationSet: 'observatorygrid',
      siteOrigin: 'https://example.test',
    },
  };
}

interface CallOpts {
  features?: string;
  sub?: string;
  permissions?: string[];
  query?: Record<string, string>;
  id?: string;
}

async function call(routeKey: string, body?: unknown, opts: CallOpts = {}) {
  const event = {
    routeKey,
    headers: {},
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    pathParameters: opts.id === undefined ? undefined : { id: opts.id },
    queryStringParameters: opts.query,
    requestContext: {
      authorizer: { lambda: { sub: opts.sub ?? REVIEWER, username: 'reviewer-username', permissions: (opts.permissions ?? REVIEW).join(' '), features: opts.features ?? 'researchers' } },
    },
  } as unknown as APIGatewayProxyEventV2;
  const result = await createHandler(deps)(event);
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item, raw: String(result.body) };
}

const queue = (query?: Record<string, string>, opts: CallOpts = {}) => call('GET /api/researcher-applications', undefined, { ...opts, query });
const detail = (id: string, opts: CallOpts = {}) => call('GET /api/researcher-applications/{id}', undefined, { ...opts, id });
const decide = (id: string, body: unknown, opts: CallOpts = {}) => call('POST /api/researcher-applications/{id}/decision', body, { ...opts, id });
const terms = (id: string, body: unknown, opts: CallOpts = {}) => call('PUT /api/researcher-applications/{id}/resubmission', body, { ...opts, id });
const preview = (id: string, body: unknown, opts: CallOpts = {}) => call('POST /api/researcher-applications/{id}/email-preview', body, { ...opts, id });

const NEAR = 'Time-series photometry of short-period eclipsing binaries to refine their ephemerides, with a 0.4 m telescope.';

function form(changes: Item = {}): Item {
  return {
    institution: 'University of Somewhere',
    institutionKind: 'university',
    country: 'GB',
    position: 'phd_student',
    links: [],
    researchAreas: ['variable_stars'],
    nearTermGoals: NEAR,
    longTermGoals: 'A thesis on binary star evolution.',
    observationKinds: [],
    supervisor: 'Prof. Example',
    notesForReviewers: 'Reviewer-only notes.',
    ...changes,
  };
}

interface Seed {
  id: string;
  createdAt: string;
  status: string;
  sub?: string;
  version?: number;
  submittedAt?: string;
  resubmission?: Item;
  username?: string | null;
  formChanges?: Item;
}

/** Seeds an application as the applicant routes (and earlier decisions) leave it. */
function seed(o: Seed): Item {
  const pk = `USER#${o.sub ?? APPLICANT}`;
  const sk = `APP#${o.createdAt}#${o.id}`;
  const app: Item = {
    pk, sk, id: o.id, sub: o.sub ?? APPLICANT, status: o.status, statusKey: o.status,
    createdAt: o.createdAt, submittedAt: o.submittedAt ?? o.createdAt, updatedAt: o.submittedAt ?? o.createdAt,
    version: o.version ?? 1, form: form(o.formChanges), noticeVersion: NOTICE, noticeAcceptedAt: o.submittedAt ?? o.createdAt,
    name: 'Ada Lovelace',
  };
  if (o.username !== null) app.username = o.username ?? 'ada-username';
  if (o.resubmission) app.resubmission = o.resubmission;
  db.apps.push(app);
  if (o.status === 'pending') db.apps.push({ pk, sk: OPEN_SK, applicationSk: sk, at: app.submittedAt });
  return app;
}

const appItem = (app: Item) => db.find(app.pk, app.sk)!;
const decisionItems = (app: Item) => db.apps.filter((i) => String(i.sk).startsWith(`${app.sk}#D#`));
const auditEntries = () => db.authz.filter((i) => String(i.pk).startsWith('AUDIT#'));
const configVersion = () => db.find('CONFIG', 'VERSION', 'authz')?.version;

function pending(o: Partial<Seed> = {}) {
  return seed({ id: 'app-1', createdAt: '2026-12-01T09:00:00.000Z', status: 'pending', ...o });
}

// ------------------------------------------------------------ the permission, in code

test('every review route requires researchers:review in code, even for an admin', async () => {
  const app = pending();
  const without = { permissions: ['authenticated', 'admin', 'researcher'] };
  const responses = [
    await queue(undefined, without),
    await detail('app-1', without),
    await decide('app-1', { decision: 'approve', version: 1 }, without),
    await terms('app-1', { resubmission: 'edit' }, without),
    await preview('app-1', { decision: 'approve' }, without),
  ];
  for (const res of responses) {
    assert.equal(res.status, 403, res.raw);
    assert.equal(res.body.error, 'forbidden');
  }
  assert.deepEqual(db.log, [], 'nothing is read or written');
  assert.equal(appItem(app).status, 'pending');
});

test('the review routes need an authorizer principal', async () => {
  const event = { routeKey: 'GET /api/researcher-applications', headers: {}, requestContext: {} } as unknown as APIGatewayProxyEventV2;
  assert.equal((await createHandler(deps)(event)).statusCode, 500);
});

// ------------------------------------------------------------ queue

function seedQueue() {
  seed({ id: 'p-new', createdAt: '2026-12-05T00:00:00.000Z', status: 'pending', sub: 'u-1' });
  seed({ id: 'p-old', createdAt: '2026-12-01T00:00:00.000Z', status: 'pending', sub: 'u-2', formChanges: { institution: 'Old Institute', position: 'postdoc' } });
  seed({ id: 'p-mine', createdAt: '2026-12-03T00:00:00.000Z', status: 'pending', sub: REVIEWER });
  seed({ id: 'r-1', createdAt: '2026-11-01T00:00:00.000Z', status: 'rejected', sub: 'u-3', resubmission: { option: 'edit' } });
  seed({ id: 'a-1', createdAt: '2026-10-01T00:00:00.000Z', status: 'approved', sub: 'u-4' });
  seed({ id: 'w-1', createdAt: '2026-09-01T00:00:00.000Z', status: 'withdrawn', sub: 'u-5' });
}

test('the queue lists pending first, oldest first, then the other statuses, with the pending count', async () => {
  seedQueue();
  const res = await queue();
  assert.equal(res.status, 200, res.raw);
  const apps = res.body.applications as Item[];
  assert.deepEqual(apps.map((a) => a.id), ['p-old', 'p-mine', 'p-new', 'r-1', 'a-1', 'w-1']);
  assert.equal(res.body.pendingCount, 3);
  assert.equal(res.body.cursor, null);
  assert.deepEqual(apps[0], {
    id: 'p-old', status: 'pending', name: 'Ada Lovelace', institution: 'Old Institute', institutionKind: 'university',
    position: 'postdoc', submittedAt: '2026-12-01T00:00:00.000Z', version: 1, mine: false,
  });
  assert.equal(apps[1].mine, true, 'the reviewer\'s own application is marked');
});

test('the queue filters by status', async () => {
  seedQueue();
  const res = await queue({ status: 'rejected' });
  assert.deepEqual((res.body.applications as Item[]).map((a) => a.id), ['r-1']);
  assert.equal(res.body.pendingCount, 3);
});

test('the queue pages with a cursor, across statuses', async () => {
  seedQueue();
  const seen: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const res = await queue({ limit: '2', ...(cursor ? { cursor } : {}) });
    assert.equal(res.status, 200, res.raw);
    const apps = res.body.applications as Item[];
    assert.ok(apps.length <= 2);
    seen.push(...apps.map((a) => a.id));
    cursor = (res.body.cursor as string | null) ?? undefined;
    pages++;
  } while (cursor && pages < 10);
  assert.deepEqual(seen, ['p-old', 'p-mine', 'p-new', 'r-1', 'a-1', 'w-1']);

  // One status, paged.
  const first = await queue({ status: 'pending', limit: '2' });
  assert.deepEqual((first.body.applications as Item[]).map((a) => a.id), ['p-old', 'p-mine']);
  const second = await queue({ status: 'pending', limit: '2', cursor: first.body.cursor as string });
  assert.deepEqual((second.body.applications as Item[]).map((a) => a.id), ['p-new']);
  assert.equal(second.body.cursor, null);
});

test('the queue refuses a bad status, limit or cursor', async () => {
  seedQueue();
  assert.equal((await queue({ status: 'open' })).body.error, 'invalid_status');
  assert.equal((await queue({ limit: '0' })).body.error, 'invalid_limit');
  assert.equal((await queue({ limit: '101' })).body.error, 'invalid_limit');
  assert.equal((await queue({ limit: '2x' })).body.error, 'invalid_limit');
  assert.equal((await queue({ cursor: 'not-a-cursor' })).body.error, 'invalid_cursor');
  // A cursor from another filter, or naming another status's key, is refused.
  const pendingCursor = (await queue({ status: 'pending', limit: '1' })).body.cursor as string;
  assert.equal((await queue({ status: 'rejected', cursor: pendingCursor })).body.error, 'invalid_cursor');
  const forged = Buffer.from(JSON.stringify({ f: '', s: 1, k: { pk: 'USER#x', sk: 'APP#a#b', statusKey: 'pending', submittedAt: 'x' } })).toString('base64url');
  assert.equal((await queue({ cursor: forged })).body.error, 'invalid_cursor');
  const extra = Buffer.from(JSON.stringify({ f: '', s: 0, k: { pk: 'USER#x', sk: 'APP#a#b', statusKey: 'pending', submittedAt: 'x', id: 'y' } })).toString('base64url');
  assert.equal((await queue({ cursor: extra })).status, 400);
});

// ------------------------------------------------------------ detail

test('detail: the application with reviewer-only answers, versions and the diff since the last rejection, decisions with notes, other applications and account facts', async () => {
  cognito.groups.set('ada-username', ['observers']);
  // An earlier application, withdrawn.
  seed({ id: 'old', createdAt: '2026-06-01T00:00:00.000Z', status: 'withdrawn' });
  // Version 1 rejected with "edit", then resubmitted as version 2.
  const app = seed({
    id: 'app-1', createdAt: '2026-11-01T00:00:00.000Z', submittedAt: '2026-12-01T00:00:00.000Z', status: 'pending', version: 2,
    formChanges: { orcid: '0000-0002-1825-0097', longTermGoals: 'A thesis, then a postdoc.' },
  });
  db.apps.push({
    pk: PK, sk: `${app.sk}#V#1`, version: 1, form: form(), noticeVersion: '2026-01-old',
    noticeAcceptedAt: '2026-11-01T00:00:00.000Z', submittedAt: '2026-11-01T00:00:00.000Z',
  });
  db.apps.push({
    pk: PK, sk: `${app.sk}#D#2026-11-10T00:00:00.000Z`, at: '2026-11-10T00:00:00.000Z', decision: 'reject', version: 1,
    reviewerSub: OTHER_REVIEWER, resubmission: { option: 'edit' }, message: 'Please add your ORCID iD.', note: 'Looks genuine.',
  });

  const res = await detail('app-1');
  assert.equal(res.status, 200, res.raw);
  const application = res.body.application as Item;
  assert.equal(application.id, 'app-1');
  assert.equal(application.status, 'pending');
  assert.equal(application.version, 2);
  assert.equal(application.noticeVersion, NOTICE);
  assert.equal(application.noticeAcceptedAt, '2026-12-01T00:00:00.000Z');
  assert.equal(application.mine, false);
  assert.equal((application.form as Item).supervisor, 'Prof. Example', 'reviewers see reviewer-only fields');
  assert.equal((application.form as Item).notesForReviewers, 'Reviewer-only notes.');
  assert.deepEqual(application.decisions, [{
    at: '2026-11-10T00:00:00.000Z', decision: 'reject', version: 1, reviewerSub: OTHER_REVIEWER, mine: false,
    resubmission: { option: 'edit' }, days: null, message: 'Please add your ORCID iD.', note: 'Looks genuine.',
  }]);

  const versions = res.body.versions as Item[];
  assert.deepEqual(versions.map((v) => [v.version, v.noticeVersion, v.current]), [[1, '2026-01-old', false], [2, NOTICE, true]]);
  assert.equal((versions[0].form as Item).longTermGoals, 'A thesis on binary star evolution.');
  assert.deepEqual(res.body.changedSinceLastRejection, { rejectedVersion: 1, fields: ['orcid', 'longTermGoals'] });

  assert.deepEqual(res.body.applicant, { sub: APPLICANT, name: 'Ada Lovelace', email: 'ada@example.test' });
  assert.deepEqual((res.body.otherApplications as Item[]).map((a) => [a.id, a.status]), [['old', 'withdrawn']]);
  assert.deepEqual(res.body.account, {
    createdAt: new Date(Date.parse(NOW) - 400 * DAY).toISOString(), ageDays: 400, emailVerified: true, mfaEnabled: true,
    signInMethod: 'Google', isResearcher: false, researcherExcludedBy: [],
  });
  // Cognito is asked by the applicant's username.
  for (const c of cognito.calls) assert.equal(c.input.Username, 'ada-username');
  assert.ok(!res.raw.includes('12345'), 'the provider\'s user id is not shown');
});

test('detail of a never-rejected application has no diff; an application without a stored username uses the sub', async () => {
  pending({ username: null });
  const res = await detail('app-1');
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.changedSinceLastRejection, null);
  assert.deepEqual(cognito.calls.map((c) => c.input.Username), [APPLICANT, APPLICANT]);
});

test('detail shows the reviewer\'s own application, marked as theirs', async () => {
  seed({ id: 'mine', createdAt: '2026-12-01T00:00:00.000Z', status: 'pending', sub: REVIEWER });
  const res = await detail('mine');
  assert.equal(res.status, 200, res.raw);
  assert.equal((res.body.application as Item).mine, true);
});

test('detail: an unknown id is 404, a malformed one 400, and a deleted Cognito user has no account facts', async () => {
  assert.equal((await detail('nope')).status, 404);
  assert.equal((await detail('bad id!')).body.error, 'invalid_id');
  pending();
  cognito.missing = true;
  const res = await detail('app-1');
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.account, null);
});

test('changedFields compares every form field', () => {
  assert.deepEqual(changedFields(form(), form()), []);
  assert.deepEqual(changedFields(form(), form({ links: ['https://example.org'], title: 'Dr' })), ['title', 'links']);
});

// ------------------------------------------------------------ approve

test('approve: Cognito group, then tokensValidAfter, then the decision with its audit entry', async () => {
  const app = pending();
  const res = await decide('app-1', { decision: 'approve', version: 1, note: 'ORCID checked.' });
  assert.equal(res.status, 200, res.raw);

  // The order of the steps.
  const steps = db.log.filter((s) => ['cognito:AdminAddUserToGroup', 'update', 'transact'].includes(s));
  assert.deepEqual(steps, ['cognito:AdminAddUserToGroup', 'update', 'transact']);
  assert.deepEqual(cognito.calls.find((c) => c.name === 'AdminAddUserToGroup'), { name: 'AdminAddUserToGroup', input: { UserPoolId: 'pool', Username: 'ada-username', GroupName: 'researcher' } });
  assert.deepEqual(db.find(PK, 'META', 'authz'), { pk: PK, sk: 'META', tokensValidAfter: Math.floor(Date.parse(NOW) / 1000) });

  const item = appItem(app);
  assert.equal(item.status, 'approved');
  assert.equal(item.statusKey, 'approved');
  assert.equal(item.decidedAt, NOW);
  assert.equal(item.version, 1);
  assert.equal(db.find(PK, OPEN_SK), undefined, 'no longer pending');
  assert.deepEqual(decisionItems(app), [{
    pk: PK, sk: `${app.sk}#D#${NOW}`, at: NOW, version: 1, decision: 'approve', reviewerSub: REVIEWER, note: 'ORCID checked.',
  }]);

  const [audit] = auditEntries();
  assert.equal(auditEntries().length, 1);
  assert.equal(audit.actorSub, REVIEWER);
  assert.equal(audit.action, 'researcher.approve');
  assert.equal(audit.target, 'APPLICATION#app-1');
  assert.equal(audit.targetSub, APPLICANT);
  assert.deepEqual(audit.before, { status: 'pending', version: 1 });
  assert.deepEqual(audit.after, { status: 'approved', version: 1, message: false, note: true });
  assert.ok(!JSON.stringify(audit).includes('ORCID checked'), 'the note itself is not in the audit log');
  assert.equal(configVersion(), 1);

  assert.ok(usage.includes('event#researcher.approved'));
  assert.equal((res.body.application as Item).status, 'approved');
  assert.equal((res.body.account as Item).isResearcher, true);
});

test('approve: if Cognito fails, nothing is recorded and the reviewer sees the error', async () => {
  const app = pending();
  cognito.fail = 'AdminAddUserToGroup';
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 502, res.raw);
  assert.equal(res.body.error, 'role_change_failed');
  assert.equal(appItem(app).status, 'pending');
  assert.ok(db.find(PK, OPEN_SK));
  assert.deepEqual(decisionItems(app), []);
  assert.deepEqual(db.authz, [], 'no tokensValidAfter, audit entry or version bump');
  assert.ok(!db.log.includes('update') && !db.log.includes('transact'));
  assert.ok(!usage.some((u) => u.startsWith('event#researcher.')));
  assert.ok(!JSON.stringify(errors).includes('ada-username'), 'the username is not logged');
});

test('approve takes no resubmission, days or message', async () => {
  pending();
  for (const extra of [{ resubmission: 'edit' }, { days: 3 }, { message: 'Welcome' }]) {
    const res = await decide('app-1', { decision: 'approve', version: 1, ...extra });
    assert.equal(res.status, 400, JSON.stringify(extra));
  }
  assert.deepEqual(cognito.calls, []);
});

// ------------------------------------------------------------ reject

test('reject with "edit": the applicant may edit and resubmit; message and note are kept apart', async () => {
  const app = pending();
  const res = await decide('app-1', { decision: 'reject', version: 1, resubmission: 'edit', message: 'Please add your ORCID iD.', note: 'Probably fine.' });
  assert.equal(res.status, 200, res.raw);
  const item = appItem(app);
  assert.equal(item.status, 'rejected');
  assert.equal(item.statusKey, 'rejected');
  assert.deepEqual(item.resubmission, { option: 'edit' });
  assert.equal(item.decidedAt, NOW);
  assert.equal(db.find(PK, OPEN_SK), undefined);
  assert.deepEqual(decisionItems(app), [{
    pk: PK, sk: `${app.sk}#D#${NOW}`, at: NOW, version: 1, decision: 'reject', reviewerSub: REVIEWER,
    resubmission: { option: 'edit' }, message: 'Please add your ORCID iD.', note: 'Probably fine.',
  }]);
  assert.deepEqual(cognito.calls.filter((c) => c.name === 'AdminAddUserToGroup'), [], 'no role change');
  assert.equal(db.find(PK, 'META', 'authz'), undefined, 'no tokensValidAfter');

  const [audit] = auditEntries();
  assert.equal(audit.action, 'researcher.reject');
  assert.equal(audit.targetSub, APPLICANT);
  assert.deepEqual(audit.after, { status: 'rejected', version: 1, resubmission: { option: 'edit' }, message: true, note: true });
  assert.ok(!JSON.stringify(audit).includes('ORCID') && !JSON.stringify(audit).includes('Probably'));
  assert.ok(usage.includes('event#researcher.rejected'));

  // The applicant sees the message and may edit; never the note or who decided.
  const mine = await call('GET /api/researcher/application', undefined, { sub: APPLICANT, permissions: ['authenticated'] });
  assert.equal(mine.status, 200, mine.raw);
  assert.equal((mine.body.current as Item).message, 'Please add your ORCID iD.');
  assert.equal((mine.body.next as Item).canEdit, true);
  assert.ok(!mine.raw.includes('Probably fine.') && !mine.raw.includes(REVIEWER));
});

test('reject with "after_days": default 30 days, or the days chosen', async () => {
  const app = pending();
  let res = await decide('app-1', { decision: 'reject', version: 1, resubmission: 'after_days' });
  assert.equal(res.status, 200, res.raw);
  const after = new Date(Date.parse(NOW) + 30 * DAY).toISOString();
  assert.deepEqual(appItem(app).resubmission, { option: 'after', after });
  assert.equal(decisionItems(app)[0].days, 30);
  assert.equal(decisionItems(app)[0].message, undefined, 'no message when none is given');

  const other = seed({ id: 'app-2', createdAt: '2026-12-02T00:00:00.000Z', status: 'pending', sub: 'u-2' });
  res = await decide('app-2', { decision: 'reject', version: 1, resubmission: 'after_days', days: 7, message: '   ' });
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(appItem(other).resubmission, { option: 'after', after: new Date(Date.parse(NOW) + 7 * DAY).toISOString() });
  assert.equal(decisionItems(other)[0].message, undefined, 'a blank message is no message');
});

test('reject with "banned": no further applications', async () => {
  const app = pending();
  const res = await decide('app-1', { decision: 'reject', version: 1, resubmission: 'banned' });
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(appItem(app).resubmission, { option: 'banned' });
  const mine = await call('GET /api/researcher/application', undefined, { sub: APPLICANT, permissions: ['authenticated'] });
  assert.equal((mine.body.next as Item).banned, true);
  assert.equal((mine.body.next as Item).canSubmitNew, false);
});

test('reject validation: the resubmission option is required, days 1–365 only with after_days, message and note at most 2,000', async () => {
  const app = pending();
  const cases: [Item, string][] = [
    [{}, 'invalid_resubmission'],
    [{ resubmission: 'later' }, 'invalid_resubmission'],
    [{ resubmission: 'after_days', days: 0 }, 'invalid_days'],
    [{ resubmission: 'after_days', days: 366 }, 'invalid_days'],
    [{ resubmission: 'after_days', days: 1.5 }, 'invalid_days'],
    [{ resubmission: 'after_days', days: '30' }, 'invalid_days'],
    [{ resubmission: 'edit', days: 30 }, 'invalid_days'],
    [{ resubmission: 'banned', days: 30 }, 'invalid_days'],
    [{ resubmission: 'edit', message: 'x'.repeat(MAX_MESSAGE + 1) }, 'invalid_message'],
    [{ resubmission: 'edit', note: 'x'.repeat(MAX_NOTE + 1) }, 'invalid_note'],
    [{ resubmission: 'edit', message: 42 }, 'invalid_message'],
    [{ resubmission: 'edit', message: 'bell \u0007' }, 'invalid_message'],
  ];
  for (const [extra, error] of cases) {
    const res = await decide('app-1', { decision: 'reject', version: 1, ...extra });
    assert.equal(res.status, 400, JSON.stringify(extra));
    assert.equal(res.body.error, error, JSON.stringify(extra));
  }
  assert.equal((await decide('app-1', { decision: 'maybe', version: 1 })).body.error, 'invalid_decision');
  assert.equal((await decide('app-1', { decision: 'reject', resubmission: 'edit' })).body.error, 'invalid_version');
  assert.equal(appItem(app).status, 'pending');
  assert.deepEqual(db.authz, []);

  // The limits themselves are allowed, as are the range's ends, and line breaks.
  const res = await decide('app-1', {
    decision: 'reject', version: 1, resubmission: 'after_days', days: 365,
    message: `${'m'.repeat(MAX_MESSAGE - 2)}\r\nx`, note: 'n'.repeat(MAX_NOTE),
  });
  assert.equal(res.status, 200, res.raw);
  assert.equal(decisionItems(app)[0].message, `${'m'.repeat(MAX_MESSAGE - 2)}\nx`);
});

// ------------------------------------------------------------ concurrency and versions

test('a decision on a version the reviewer did not see is refused', async () => {
  const app = pending({ version: 2 });
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'stale_version');
  assert.deepEqual(cognito.calls, [], 'no role change');
  assert.equal(appItem(app).status, 'pending');
  assert.deepEqual(db.authz, []);
});

test('a decided application cannot be decided again', async () => {
  seed({ id: 'app-1', createdAt: '2026-12-01T00:00:00.000Z', status: 'rejected', resubmission: { option: 'edit' } });
  for (const body of [{ decision: 'approve', version: 1 }, { decision: 'reject', version: 1, resubmission: 'banned' }]) {
    const res = await decide('app-1', body);
    assert.equal(res.status, 409, res.raw);
    assert.equal(res.body.error, 'not_pending');
  }
  assert.deepEqual(cognito.calls, []);
});

test('two reviewers at once: the second decision is refused and records nothing', async () => {
  const app = pending();
  // Another reviewer rejects between this reviewer's read and write.
  db.beforeTransact = () => {
    db.beforeTransact = undefined;
    Object.assign(appItem(app), { status: 'rejected', statusKey: 'rejected', resubmission: { option: 'banned' } });
    db.apps = db.apps.filter((i) => i.sk !== OPEN_SK);
  };
  const res = await decide('app-1', { decision: 'reject', version: 1, resubmission: 'edit', message: 'Mine' });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'conflict');
  assert.deepEqual(appItem(app).resubmission, { option: 'banned' });
  assert.deepEqual(decisionItems(app), []);
  assert.deepEqual(auditEntries(), []);
  assert.ok(!usage.includes('event#researcher.rejected'));
});

test('the applicant resubmitting while the reviewer decides: the decision is refused', async () => {
  const app = pending();
  db.beforeTransact = () => {
    db.beforeTransact = undefined;
    appItem(app).version = 2;
  };
  const res = await decide('app-1', { decision: 'reject', version: 1, resubmission: 'edit' });
  assert.equal(res.status, 409, res.raw);
  assert.deepEqual(decisionItems(app), []);
});

test('an approval that loses to a rejection after the role was added removes the role again', async () => {
  const app = pending();
  db.beforeTransact = () => {
    db.beforeTransact = undefined;
    Object.assign(appItem(app), { status: 'rejected', statusKey: 'rejected', resubmission: { option: 'edit' } });
    db.apps = db.apps.filter((i) => i.sk !== OPEN_SK);
  };
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'conflict');
  assert.deepEqual(cognito.groups.get('ada-username'), []);
  assert.equal(appItem(app).status, 'rejected');
  assert.deepEqual(auditEntries(), []);
  assert.deepEqual(waits, [], 'a lost race is not retried');
  assert.ok(!usage.includes('event#researcher.approved'));
});

test('an approval that loses to a rejection, and whose role cannot be removed again, says so and is logged', async () => {
  const app = pending();
  cognito.fail = 'AdminRemoveUserFromGroup';
  db.beforeTransact = () => {
    db.beforeTransact = undefined;
    Object.assign(appItem(app), { status: 'rejected', statusKey: 'rejected', resubmission: { option: 'edit' } });
    db.apps = db.apps.filter((i) => i.sk !== OPEN_SK);
  };
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'conflict_role_added');
  assert.match(String(res.body.message), /Users tab/);
  assert.equal(appItem(app).status, 'rejected');
  assert.deepEqual(auditEntries(), []);
  assert.ok(errors.some((e) => String(e[0]).includes('approval not recorded')));
  assert.ok(!usage.includes('event#researcher.approved'));
});

test('two approvals at once: the second is refused plainly (the applicant is approved)', async () => {
  const app = pending();
  db.beforeTransact = () => {
    db.beforeTransact = undefined;
    Object.assign(appItem(app), { status: 'approved', statusKey: 'approved' });
    db.apps = db.apps.filter((i) => i.sk !== OPEN_SK);
  };
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'conflict');
});

// ------------------------------------------------------------ self-review

test('nobody decides or changes the terms of their own application, even an admin', async () => {
  const own = seed({ id: 'own', createdAt: '2026-12-01T00:00:00.000Z', status: 'pending', sub: REVIEWER });
  const asAdmin = { permissions: [...REVIEW, 'admin'] };
  for (const body of [{ decision: 'approve', version: 1 }, { decision: 'reject', version: 1, resubmission: 'banned' }]) {
    const res = await decide('own', body, asAdmin);
    assert.equal(res.status, 403, res.raw);
    assert.equal(res.body.error, 'own_application');
  }
  Object.assign(appItem(own), { status: 'rejected', statusKey: 'rejected', resubmission: { option: 'banned' } });
  const res = await terms('own', { resubmission: 'edit' }, asAdmin);
  assert.equal(res.status, 403, res.raw);
  assert.equal(res.body.error, 'own_application');
  assert.deepEqual(cognito.calls, []);
  assert.deepEqual(db.authz, []);
  assert.deepEqual(appItem(own).resubmission, { option: 'banned' });
});

// ------------------------------------------------------------ changing resubmission terms

test('lifting a ban: the terms change, the change is a recorded decision, and it is audited', async () => {
  const app = seed({ id: 'app-1', createdAt: '2026-11-01T00:00:00.000Z', status: 'rejected', resubmission: { option: 'banned' } });
  let mine = await call('GET /api/researcher/application', undefined, { sub: APPLICANT, permissions: ['authenticated'] });
  assert.equal((mine.body.next as Item).banned, true);

  const res = await terms('app-1', { resubmission: 'edit', note: 'Appeal accepted.' });
  assert.equal(res.status, 200, res.raw);
  const item = appItem(app);
  assert.equal(item.status, 'rejected');
  assert.deepEqual(item.resubmission, { option: 'edit' });
  assert.equal(item.updatedAt, NOW);
  assert.deepEqual(decisionItems(app), [{
    pk: PK, sk: `${app.sk}#D#${NOW}`, at: NOW, version: 1, decision: 'resubmission', reviewerSub: REVIEWER,
    resubmission: { option: 'edit' }, note: 'Appeal accepted.',
  }]);
  const [audit] = auditEntries();
  assert.equal(audit.action, 'researcher.resubmission.set');
  assert.equal(audit.target, 'APPLICATION#app-1');
  assert.equal(audit.targetSub, APPLICANT);
  assert.deepEqual(audit.before, { resubmission: { option: 'banned' } });
  assert.deepEqual(audit.after, { resubmission: { option: 'edit' }, note: true });
  assert.equal(configVersion(), 1);

  mine = await call('GET /api/researcher/application', undefined, { sub: APPLICANT, permissions: ['authenticated'] });
  assert.equal((mine.body.next as Item).banned, false);
  assert.equal((mine.body.next as Item).canEdit, true);
  assert.ok(!mine.raw.includes('Appeal accepted.'), 'the note stays internal');
  assert.ok(!usage.some((u) => u.startsWith('event#researcher.')), 'no usage event for a terms change');
});

test('shortening the wait: after_days counts from the change', async () => {
  const app = seed({
    id: 'app-1', createdAt: '2026-11-01T00:00:00.000Z', status: 'rejected',
    resubmission: { option: 'after', after: '2027-06-01T00:00:00.000Z' },
  });
  const res = await terms('app-1', { resubmission: 'after_days', days: 3 });
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual(appItem(app).resubmission, { option: 'after', after: new Date(Date.parse(NOW) + 3 * DAY).toISOString() });
  assert.equal(decisionItems(app)[0].days, 3);
});

test('terms change only on a rejected application, validated, without a message, and not over a concurrent change', async () => {
  pending();
  let res = await terms('app-1', { resubmission: 'edit' });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'not_rejected');

  const app = seed({ id: 'app-2', createdAt: '2026-11-01T00:00:00.000Z', status: 'rejected', resubmission: { option: 'banned' }, sub: 'u-2' });
  assert.equal((await terms('app-2', {})).body.error, 'invalid_resubmission');
  assert.equal((await terms('app-2', { resubmission: 'after_days', days: 400 })).body.error, 'invalid_days');
  assert.equal((await terms('app-2', { resubmission: 'edit', message: 'Hi' })).body.error, 'invalid_message');
  assert.equal((await terms('app-2', { resubmission: 'edit', note: 'x'.repeat(MAX_NOTE + 1) })).body.error, 'invalid_note');
  assert.equal((await terms('nope', { resubmission: 'edit' })).status, 404);

  // The applicant resubmits (an earlier "edit") meanwhile: refused.
  db.beforeTransact = () => {
    db.beforeTransact = undefined;
    Object.assign(appItem(app), { status: 'pending', statusKey: 'pending', version: 2 });
  };
  res = await terms('app-2', { resubmission: 'edit' });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'conflict');
  assert.deepEqual(auditEntries(), []);
  assert.deepEqual(decisionItems(app), []);
});


// ------------------------------------------------------------ decision emails

function mail(i = 0) {
  const input = sent[i].input as {
    FromEmailAddress: string;
    ConfigurationSetName: string;
    Destination: { ToAddresses: string[] };
    Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } };
  };
  return { input, subject: input.Content.Simple.Subject.Data, text: input.Content.Simple.Body.Text.Data };
}

test('email: approval goes to the applicant with the configuration set and a link to /researcher', async () => {
  pending();
  const res = await decide('app-1', { decision: 'approve', version: 1, note: 'SECRET-NOTE' });
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.emailSent, true);
  assert.equal(sent.length, 1);
  const m = mail();
  assert.deepEqual(m.input.Destination.ToAddresses, ['ada@example.test']);
  assert.equal(m.input.ConfigurationSetName, 'observatorygrid');
  assert.equal(m.input.FromEmailAddress, 'ObservatoryGrid <no-reply@example.test>');
  assert.equal(m.subject, 'Your researcher application was approved');
  assert.equal(
    m.text,
    [
      'Hello Ada Lovelace,',
      '',
      'Your researcher application on ObservatoryGrid has been approved.',
      'You now have the researcher role. Visit the link below to get started:',
      '',
      'https://example.test/researcher',
      '',
      'You receive this email because of an action on your ObservatoryGrid account.',
      '',
    ].join('\n'),
  );
  assert.ok(!m.text.includes('SECRET-NOTE'));
});

test('email: rejection with "edit" includes the reviewer message and never the note', async () => {
  pending();
  const res = await decide('app-1', { decision: 'reject', version: 1, resubmission: 'edit', message: 'Please add your ORCID iD.', note: 'SECRET-NOTE' });
  assert.equal(res.body.emailSent, true);
  const m = mail();
  assert.equal(m.subject, 'Your researcher application was not approved');
  assert.ok(m.text.includes('The reviewer wrote:\n\nPlease add your ORCID iD.\n'));
  assert.ok(m.text.includes('You can edit your application and resubmit it:\n\nhttps://example.test/researcher'));
  assert.ok(!m.text.includes('SECRET-NOTE'));
});

test('email: rejection without a message has no reviewer section', async () => {
  pending();
  await decide('app-1', { decision: 'reject', version: 1, resubmission: 'edit' });
  assert.ok(!mail().text.includes('reviewer wrote'));
});

test('email: rejection "after_days" names the date; "banned" says no further applications', async () => {
  pending();
  await decide('app-1', { decision: 'reject', version: 1, resubmission: 'after_days', days: 10 });
  assert.ok(mail(0).text.includes('You can apply again from 2026-12-19:\n\nhttps://example.test/researcher'));

  db.apps = [];
  pending();
  await decide('app-1', { decision: 'reject', version: 1, resubmission: 'banned' });
  const text = mail(1).text;
  assert.ok(text.includes("You can't submit further applications."));
  assert.ok(text.includes('https://example.test/researcher'));
});

test('email: a send failure does not undo the decision; the reviewer is told', async () => {
  const app = pending();
  sendFails = true;
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.emailSent, false);
  assert.equal(appItem(app).status, 'approved');
  assert.equal(errors.length, 1);
  const logged = JSON.stringify(errors);
  assert.ok(logged.includes('email not sent') && logged.includes('MessageRejected'));
  assert.ok(!logged.includes('ada@example.test') && !logged.includes('Ada'));
});

test('email: an applicant with no address on file leaves the decision in place', async () => {
  const app = pending();
  db.profiles = [{ sub: APPLICANT, givenName: 'Ada' }];
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 200, res.raw);
  assert.equal(res.body.emailSent, false);
  assert.equal(appItem(app).status, 'approved');
  assert.equal(sent.length, 0);
});

test('email: no email is sent when the decision fails', async () => {
  pending();
  cognito.fail = 'AdminAddUserToGroup';
  await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(sent.length, 0);
});

// ------------------------------------------------------------ email preview (T-051)

/** Commands that read; the preview must issue nothing else. */
const READS = /^(get|query:.*|cognito:AdminGetUser|cognito:AdminListGroupsForUser)$/;

test('email preview: each decision type renders the email that decision sends, word for word', async () => {
  const drafts: Item[] = [
    { decision: 'approve' },
    { decision: 'reject', resubmission: 'edit', message: '  Please add your ORCID iD.\r\nThanks.  ' },
    { decision: 'reject', resubmission: 'edit' },
    { decision: 'reject', resubmission: 'after_days', days: 10 },
    { decision: 'reject', resubmission: 'after_days' },
    { decision: 'reject', resubmission: 'banned', message: 'Not a research use.' },
  ];
  for (const [i, draft] of drafts.entries()) {
    db.apps = [];
    pending();
    const res = await preview('app-1', draft);
    assert.equal(res.status, 200, res.raw);
    assert.deepEqual(Object.keys(res.body).sort(), ['subject', 'text']);
    const decided = await decide('app-1', { ...draft, version: 1 });
    assert.equal(decided.body.emailSent, true, decided.raw);
    assert.deepEqual(res.body, { subject: mail(i).subject, text: mail(i).text }, JSON.stringify(draft));
  }
  assert.ok(String((await preview('app-1', { decision: 'reject', resubmission: 'after_days', days: 10 })).body.text).includes('You can apply again from 2026-12-19:'));
});

test('email preview: no side effects (nothing written, sent, counted, audited or logged)', async () => {
  const app = pending();
  const before = structuredClone(db.apps);
  for (const draft of [{ decision: 'approve', note: 'SECRET-NOTE', version: 1 }, { decision: 'reject', resubmission: 'banned', message: 'M' }]) {
    const res = await preview('app-1', draft);
    assert.equal(res.status, 200, res.raw);
    assert.ok(!res.raw.includes('SECRET-NOTE'));
  }
  assert.deepEqual(db.apps, before);
  assert.equal(appItem(app).status, 'pending');
  assert.deepEqual(db.authz, []);
  assert.deepEqual(sent, []);
  // The middleware counts every request (api#<route>#2xx); no researcher event is counted.
  assert.deepEqual(usage.filter((u) => !u.startsWith('api#')), []);
  assert.deepEqual(errors, []);
  assert.deepEqual(cognito.calls.filter((c) => !/^Admin(Get|ListGroupsFor)User$/.test(c.name)), []);
  assert.ok(db.log.every((c) => READS.test(c)), db.log.join());
});

test('email preview: the applicant\'s name from their profile, else as stored, else none', async () => {
  pending();
  assert.ok(String((await preview('app-1', { decision: 'approve' })).body.text).startsWith('Hello Ada Lovelace,\n'));
  db.profiles = [{ sub: APPLICANT, givenName: 'Augusta', email: 'ada@example.test' }];
  assert.ok(String((await preview('app-1', { decision: 'approve' })).body.text).startsWith('Hello Augusta,\n'));
  db.profiles = [{ sub: APPLICANT, email: 'ada@example.test' }];
  assert.ok(String((await preview('app-1', { decision: 'approve' })).body.text).startsWith('Hello,\n'));
  db.profiles = [];
  assert.ok(String((await preview('app-1', { decision: 'approve' })).body.text).startsWith('Hello Ada Lovelace,\n'));
});

test('email preview: the researchers flag off is 404; without researchers:review it is 403', async () => {
  pending();
  const off = await preview('app-1', { decision: 'approve' }, { features: '' });
  assert.equal(off.status, 404, off.raw);
  assert.equal(off.body.error, 'not_found');
  const forbidden = await preview('app-1', { decision: 'approve' }, { permissions: ['authenticated', 'admin'] });
  assert.equal(forbidden.status, 403, forbidden.raw);
  assert.deepEqual(db.log, []);
});

test('email preview: an unknown id is 404, a malformed one 400', async () => {
  pending();
  const unknown = await preview('no-such-app', { decision: 'approve' });
  assert.equal(unknown.status, 404, unknown.raw);
  assert.equal(unknown.body.error, 'not_found');
  const malformed = await preview('../app-1', { decision: 'approve' });
  assert.equal(malformed.status, 400, malformed.raw);
  assert.equal(malformed.body.error, 'invalid_id');
});

test('email preview: the draft is validated as a decision is', async () => {
  pending();
  const cases: [Item, string][] = [
    [{}, 'invalid_decision'],
    [{ decision: 'maybe' }, 'invalid_decision'],
    [{ decision: 'reject' }, 'invalid_resubmission'],
    [{ decision: 'reject', resubmission: 'after_days', days: 0 }, 'invalid_days'],
    [{ decision: 'reject', resubmission: 'edit', days: 3 }, 'invalid_days'],
    [{ decision: 'reject', resubmission: 'edit', message: 'x'.repeat(MAX_MESSAGE + 1) }, 'invalid_message'],
    [{ decision: 'approve', message: 'Welcome' }, 'invalid_message'],
  ];
  for (const [body, error] of cases) {
    const res = await preview('app-1', body);
    assert.equal(res.status, 400, `${JSON.stringify(body)}: ${res.raw}`);
    assert.equal(res.body.error, error, JSON.stringify(body));
  }
});

// ------------------------------------------------------------ audited or undone (authorization.md §12)

/** Makes the next `times` decision transactions fail with a non-conflict error. */
function failTransactions(times: number) {
  let left = times;
  db.beforeTransact = () => {
    if (left-- > 0) throw awsError('ProvisionedThroughputExceededException');
  };
}

const RETRIES = [500, 1500];

test('approve: a decision write that fails once is retried, and recorded once', async () => {
  const app = pending();
  failTransactions(1);
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 200, res.raw);
  assert.equal(appItem(app).status, 'approved');
  assert.equal(auditEntries().length, 1);
  assert.deepEqual(waits, [500]);
  assert.deepEqual(cognito.groups.get('ada-username'), ['researcher']);
});

test('approve: a decision write that keeps failing removes the role again (not_applied)', async () => {
  const app = pending();
  failTransactions(3);
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 500, res.raw);
  assert.equal(res.body.error, 'not_applied');
  assert.match(String(res.body.message), /Nothing changed/);
  assert.deepEqual(cognito.groups.get('ada-username'), []);
  assert.equal(appItem(app).status, 'pending');
  assert.deepEqual(auditEntries(), []);
  assert.deepEqual(waits, RETRIES);
  assert.ok(!usage.includes('event#researcher.approved'));
  assert.deepEqual(sent, [], 'no decision email');
});

test('approve: a tokensValidAfter write that keeps failing removes the role again (not_applied)', async () => {
  const app = pending();
  const real = db.send.bind(db);
  db.send = async (cmd: unknown) => {
    if (cmd instanceof UpdateCommand) throw awsError('ProvisionedThroughputExceededException');
    return real(cmd);
  };
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 500, res.raw);
  assert.equal(res.body.error, 'not_applied');
  assert.deepEqual(cognito.groups.get('ada-username'), []);
  assert.equal(appItem(app).status, 'pending');
  assert.ok(!db.log.includes('transact'), 'no decision without tokensValidAfter');
  assert.deepEqual(waits, RETRIES);
});

test('approve: if removing the role again fails, it is logged and reported (partially_applied)', async () => {
  const app = pending();
  failTransactions(3);
  cognito.fail = 'AdminRemoveUserFromGroup';
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 500, res.raw);
  assert.equal(res.body.error, 'partially_applied');
  assert.match(String(res.body.message), /Users tab/);
  assert.deepEqual(cognito.groups.get('ada-username'), ['researcher']);
  assert.equal(appItem(app).status, 'pending');
  assert.deepEqual(auditEntries(), []);
  const logged = JSON.stringify(errors);
  assert.ok(logged.includes('not undone') && logged.includes(APPLICANT), 'logged with the sub');
  assert.ok(!logged.includes('ada-username') && !logged.includes('ada@example.test'), 'no username or email logged');
});

test('approve: an applicant who already held the role keeps it when the decision cannot be recorded', async () => {
  const app = pending();
  cognito.groups.set('ada-username', ['researcher']);
  failTransactions(3);
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 500, res.raw);
  assert.equal(res.body.error, 'not_applied');
  assert.deepEqual(cognito.groups.get('ada-username'), ['researcher']);
  assert.ok(!cognito.calls.some((c) => c.name === 'AdminAddUserToGroup' || c.name === 'AdminRemoveUserFromGroup'));
  assert.equal(appItem(app).status, 'pending');
});

// ------------------------------------------------------------ role exclusions (T-055)

test('approve is refused (409 excluded) for an applicant in a role that excludes researcher; nothing changes', async () => {
  const app = pending();
  cognito.groups.set('ada-username', ['admin', 'observers']);
  db.authz.push({ pk: 'ROLE#admin', sk: 'EXCL#researcher' }, { pk: 'ROLE#admin', sk: 'EXCL#observer' });

  const shown = await detail('app-1');
  assert.deepEqual((shown.body.account as Item).researcherExcludedBy, ['admin']);

  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 409, res.raw);
  assert.equal(res.body.error, 'excluded');
  assert.deepEqual(res.body.excludedBy, ['admin']);
  assert.match(String(res.body.message), /"admin", which excludes the researcher permission/);
  assert.ok(!cognito.calls.some((c) => c.name === 'AdminAddUserToGroup'), 'not added to the role');
  assert.equal(appItem(app).status, 'pending');
  assert.ok(db.find(PK, OPEN_SK));
  assert.deepEqual(decisionItems(app), []);
  assert.deepEqual(auditEntries(), []);
  assert.equal(sent.length, 0);

  // A rejection is still possible.
  const reject = await decide('app-1', { decision: 'reject', version: 1, resubmission: 'edit' });
  assert.equal(reject.status, 200, reject.raw);
});

test('approve goes ahead when the applicant\'s roles exclude something else, or the exclusion is gone', async () => {
  pending();
  cognito.groups.set('ada-username', ['observers']);
  db.authz.push({ pk: 'ROLE#observers', sk: 'EXCL#telescopes:manage' }, { pk: 'ROLE#admin', sk: 'EXCL#researcher' });
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 200, res.raw);
  assert.deepEqual((res.body.account as Item).researcherExcludedBy, []);
});

test('approve: if the applicant\'s roles cannot be read, nothing is recorded', async () => {
  const app = pending();
  cognito.fail = 'AdminListGroupsForUser';
  const res = await decide('app-1', { decision: 'approve', version: 1 });
  assert.equal(res.status, 502, res.raw);
  assert.equal(appItem(app).status, 'pending');
  assert.ok(!cognito.calls.some((c) => c.name === 'AdminAddUserToGroup'));
  assert.ok(!JSON.stringify(errors).includes('ada-username'), 'the username is not logged');
});
