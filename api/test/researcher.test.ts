import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../src/lib/authz.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { createHandler, OPEN_SK, type ResearcherDeps } from '../src/handlers/researcher.ts';
import { validateApplication } from '../../shared/researcher-application.ts';

type Item = Record<string, unknown>;

const SUB = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OTHER = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const REVIEWER = '5e5e5e5e-eeee-4eee-8eee-333333333333';
const NOTICE = '2026-12-draft';
const NOW = '2026-12-09T12:00:00.000Z';
const PK = `USER#${SUB}`;

function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fake DynamoDB (no AWS)

/**
 * The applications and profile tables: Query on pk (paginated), Get on the
 * profile, and TransactWrite with the conditions researcher.ts uses. A failed
 * condition cancels the whole transaction, as DynamoDB does.
 */
class FakeDb {
  apps: Item[] = [];
  profiles: Item[] = [{ sub: SUB, givenName: 'Ada', familyName: 'Lovelace', email: 'ada@example.test' }];
  pageSize = 2;
  transactions = 0;
  /** Runs before a transaction is applied (to simulate a concurrent writer). */
  beforeTransact: (() => void) | undefined;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  find(pk: unknown, sk: unknown) {
    return this.apps.find((i) => i.pk === pk && i.sk === sk);
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    if (cmd instanceof GetCommand) {
      assert.equal(input.TableName, 'profile');
      return { Item: structuredClone(this.profiles.find((p) => p.sub === (input.Key as Item).sub)) };
    }
    if (cmd instanceof QueryCommand) return this.query(input);
    if (cmd instanceof TransactWriteCommand) return this.transact(input.TransactItems as Item[]);
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  query(input: Item) {
    assert.equal(input.TableName, 'applications');
    assert.equal(input.KeyConditionExpression, 'pk = :pk');
    assert.equal(input.ConsistentRead, true);
    const pk = (input.ExpressionAttributeValues as Item)[':pk'];
    const matches = this.apps.filter((i) => i.pk === pk).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
    const startKey = input.ExclusiveStartKey as Item | undefined;
    const start = startKey ? matches.findIndex((i) => i.sk === startKey.sk) + 1 : 0;
    const page = matches.slice(start, start + this.pageSize).map((i) => structuredClone(i));
    const more = start + this.pageSize < matches.length;
    return { Items: page, LastEvaluatedKey: more ? { pk, sk: page[page.length - 1].sk } : undefined };
  }

  check(item: Item | undefined, input: Item) {
    const expr = input.ConditionExpression as string | undefined;
    if (!expr) return true;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (input.ExpressionAttributeValues ?? {}) as Item;
    return expr.split(' AND ').every((part) => {
      let m: RegExpExecArray | null;
      if ((m = /^attribute_not_exists\((\w+)\)$/.exec(part))) return !item || item[m[1]] === undefined;
      if ((m = /^(#\w+(?:\.#\w+)*) = (:\w+)$/.exec(part))) {
        let value: unknown = item;
        for (const token of m[1].split('.')) value = (value as Item | undefined)?.[names[token]];
        return value !== undefined && value === values[m[2]];
      }
      throw new Error(`unexpected condition ${part}`);
    });
  }

  transact(items: Item[]) {
    this.beforeTransact?.();
    const ops = items.map((op) => {
      const [kind, input] = Object.entries(op)[0] as [string, Item];
      assert.equal(input.TableName, 'applications');
      const key = kind === 'Put' ? (input.Item as Item) : (input.Key as Item);
      return { kind, input, key };
    });
    const failed = ops.some(({ input, key }) => !this.check(this.find(key.pk, key.sk), input));
    if (failed) throw awsError('TransactionCanceledException');
    for (const { kind, input, key } of ops) {
      this.apps = this.apps.filter((i) => !(i.pk === key.pk && i.sk === key.sk));
      if (kind === 'Put') this.apps.push(structuredClone(input.Item as Item));
      else assert.equal(kind, 'Delete');
    }
    this.transactions++;
    return {};
  }
}

// ------------------------------------------------------------ helpers

let db: FakeDb;
let usage: string[];
let ids: number;
let clock: number;

beforeEach(() => {
  db = new FakeDb();
  usage = [];
  ids = 0;
  clock = Date.parse(NOW);
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async ({ sk, n }) => {
    for (let i = 0; i < n; i++) usage.push(sk);
  });
});

afterEach(() => {
  setUsageWriter(undefined);
  delete process.env.USAGE_TABLE;
});

function deps(): ResearcherDeps {
  return {
    db: db.client,
    tables: { applications: 'applications', profile: 'profile' },
    noticeVersion: NOTICE,
    clock: () => clock,
    newId: () => `app-${++ids}`,
    // The review routes' clients; the applicant routes never use them.
    cognito: { send: async () => assert.fail('the applicant routes do not call Cognito') },
    userPoolId: 'pool',
    authzTable: 'authz',
    store: { writeWithAudit: async () => assert.fail('the applicant routes write no audit entries') },
    wait: async () => assert.fail('the applicant routes retry nothing'),
    mailer: { client: { send: async () => assert.fail('the applicant routes send no email') }, from: 'x', configurationSet: 'x', siteOrigin: 'https://example.test' },
  };
}

async function call(routeKey: string, body?: unknown, opts: { sub?: string; permissions?: string[]; features?: string } = {}) {
  const event = {
    routeKey,
    headers: {},
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { lambda: { sub: opts.sub ?? SUB, username: 'ada-username', permissions: (opts.permissions ?? ['authenticated']).join(' '), features: opts.features ?? 'researchers' } } },
  } as unknown as APIGatewayProxyEventV2;
  const result = await createHandler(deps)(event);
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item, raw: String(result.body) };
}

const get = (opts?: { sub?: string; permissions?: string[]; features?: string }) => call('GET /api/researcher/application', undefined, opts);
const post = (body: unknown, opts?: { permissions?: string[] }) => call('POST /api/researcher/application', body, opts);
const put = (body: unknown) => call('PUT /api/researcher/application', body);
const withdraw = () => call('POST /api/researcher/application/withdraw');

const NEAR = 'Time-series photometry of short-period eclipsing binaries to refine their ephemerides, with a 0.4 m telescope.';

function form(changes: Item = {}): Item {
  return {
    institution: 'University of Somewhere',
    institutionKind: 'university',
    country: 'GB',
    position: 'phd_student',
    researchAreas: ['variable_stars'],
    nearTermGoals: NEAR,
    longTermGoals: 'A thesis on binary star evolution.',
    supervisor: 'Prof. Example',
    notesForReviewers: 'Reviewer-only notes.',
    ...changes,
  };
}

const submission = (changes: Item = {}) => ({ ...form(), noticeVersion: NOTICE, confirmAccurate: true, ...changes });

/** Seeds an application as the review API (T-018) leaves it, with its decision. */
function seedApp(opts: {
  createdAt: string;
  id: string;
  status: string;
  resubmission?: Item;
  version?: number;
  message?: string;
  note?: string;
  sub?: string;
}) {
  const pk = `USER#${opts.sub ?? SUB}`;
  const sk = `APP#${opts.createdAt}#${opts.id}`;
  db.apps.push({
    pk, sk, id: opts.id, sub: opts.sub ?? SUB, status: opts.status, statusKey: opts.status,
    createdAt: opts.createdAt, submittedAt: opts.createdAt, updatedAt: opts.createdAt, version: opts.version ?? 1,
    form: form({ institution: `Institution of ${opts.id}` }), noticeVersion: '2026-01-old', noticeAcceptedAt: opts.createdAt, name: 'Ada Lovelace',
    ...(opts.resubmission ? { resubmission: opts.resubmission, decidedAt: opts.createdAt } : {}),
  });
  if (opts.status === 'pending') db.apps.push({ pk, sk: OPEN_SK, applicationSk: sk, at: opts.createdAt });
  if (opts.status === 'rejected') {
    db.apps.push({
      pk, sk: `${sk}#D#${opts.createdAt}`, at: opts.createdAt, decision: 'reject', resubmission: opts.resubmission,
      reviewerSub: REVIEWER, version: opts.version ?? 1,
      ...(opts.message ? { message: opts.message } : {}), ...(opts.note ? { note: opts.note } : {}),
    });
  }
  return sk;
}

const mainItems = () => db.apps.filter((i) => /^APP#[^#]+#[^#]+$/.test(String(i.sk)));

// ------------------------------------------------------------ GET

test('GET with no application: nothing current, may submit, the applicant and the notice version', async () => {
  const res = await get();
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    applicant: { name: 'Ada Lovelace', email: 'ada@example.test' },
    noticeVersion: NOTICE,
    current: null,
    next: { canSubmitNew: true, canEdit: false, canWithdraw: false, canSubmitAfter: null, banned: false, isResearcher: false },
    history: [],
  });
});

test('GET without a profile is a 404', async () => {
  db.profiles = [];
  assert.equal((await get()).status, 404);
});

test('routes need an authorizer principal', async () => {
  const event = { routeKey: 'GET /api/researcher/application', headers: {}, requestContext: {} } as unknown as APIGatewayProxyEventV2;
  assert.equal((await createHandler(deps)(event)).statusCode, 500);
});

// ------------------------------------------------------------ submit

test('POST submits a pending application with the notice version, its acceptance time and version 1', async () => {
  const res = await post(submission());
  assert.equal(res.status, 201, res.raw);
  const current = res.body.current as Item;
  assert.equal(current.status, 'pending');
  assert.equal(current.version, 1);
  assert.equal(current.noticeVersion, NOTICE);
  assert.equal(current.noticeAcceptedAt, NOW);
  assert.equal(current.submittedAt, NOW);
  assert.equal((current.form as Item).institution, 'University of Somewhere');
  assert.deepEqual(res.body.next, { canSubmitNew: false, canEdit: false, canWithdraw: true, canSubmitAfter: null, banned: false, isResearcher: false });

  const [item] = mainItems();
  assert.equal(item.pk, PK);
  assert.equal(item.sk, `APP#${NOW}#app-1`);
  assert.equal(item.id, 'app-1');
  assert.equal(item.statusKey, 'pending');
  assert.equal(item.name, 'Ada Lovelace');
  // The Cognito username, for the review routes' Cognito calls (T-018).
  assert.equal(item.username, 'ada-username');
  assert.equal(item.noticeVersion, NOTICE);
  assert.equal(item.noticeAcceptedAt, NOW);
  assert.ok(!('confirmAccurate' in (item.form as Item)) && !('noticeVersion' in (item.form as Item)));
  assert.deepEqual(db.find(PK, OPEN_SK), { pk: PK, sk: OPEN_SK, applicationSk: item.sk, at: NOW });
  assert.ok(usage.includes('event#researcher.applied'));
});

test('one pending application at most', async () => {
  assert.equal((await post(submission())).status, 201);
  const second = await post(submission());
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'already_pending');
  assert.equal(mainItems().length, 1);
});

test('two submissions at once: the pending marker lets only one through', async () => {
  db.beforeTransact = () => {
    db.beforeTransact = undefined;
    // Another request's submission lands between this one's read and its write.
    db.apps.push({ pk: PK, sk: OPEN_SK, applicationSk: 'APP#other#x' });
  };
  const res = await post(submission());
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'already_pending');
  assert.equal(mainItems().length, 0);
});

test('a notice version that is not current is refused with 409, and nothing is written', async () => {
  const res = await post(submission({ noticeVersion: '2026-01-old' }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'notice_changed');
  assert.equal(db.transactions, 0);
  const missing = await post(submission({ noticeVersion: undefined }));
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, 'invalid_noticeVersion');
  assert.equal(db.transactions, 0);
});

test('the accuracy confirmation is required', async () => {
  for (const confirmAccurate of [undefined, false, 'true']) {
    const res = await post(submission({ confirmAccurate }));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'invalid_confirmAccurate');
  }
  assert.equal(db.transactions, 0);
});

test('an invalid form is refused with every field\'s error', async () => {
  const res = await post(submission({ orcid: '0000-0002-1825-0098', links: ['http://a.example'], nearTermGoals: 'short' }));
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_application');
  assert.deepEqual(res.body.fields, { orcid: 'invalid', links: 'invalid', nearTermGoals: 'too_short' });
  assert.equal(db.transactions, 0);
});

test('the API refuses and normalizes forms with the shared rules (shared/researcher-application.ts)', async () => {
  // The same input through the handler and through the shared validator gives the same answer.
  const bad = submission({ institutionKind: 'club', country: 'XX', links: ['https://a.example', 'https://a.example'] });
  const expected = validateApplication(bad);
  assert.equal(expected.ok, false);
  const refused = await post(bad);
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.body.fields, expected.ok ? undefined : expected.errors);

  const good = submission({ orcid: ' 0000-0002-1694-233x ', department: '  ' });
  const normalized = validateApplication(good);
  assert.equal(normalized.ok, true);
  const accepted = await post(good);
  assert.equal(accepted.status, 201);
  assert.deepEqual((accepted.body.current as Item).form, normalized.ok ? normalized.form : undefined);
});

test('a user already in researcher cannot apply', async () => {
  const res = await post(submission(), { permissions: ['authenticated', 'researcher'] });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'already_researcher');
  assert.equal(db.transactions, 0);
  const view = await get({ permissions: ['authenticated', 'researcher'] });
  assert.equal((view.body.next as Item).canSubmitNew, false);
  assert.equal((view.body.next as Item).isResearcher, true);
});

test('a banned user cannot apply', async () => {
  seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'banned' } });
  const res = await post(submission());
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'banned');
  assert.equal(((await get()).body.next as Item).banned, true);
});

test('a ban survives withdrawal: it comes from the latest rejection, not the latest application', async () => {
  // Rejected with a wait that has passed; a new application; then the terms are changed to a ban.
  seedApp({ createdAt: '2026-10-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'after', after: '2026-11-01T00:00:00.000Z' } });
  assert.equal((await post(submission())).status, 201);
  const rejected = db.find(PK, 'APP#2026-10-01T00:00:00.000Z#a')!;
  rejected.resubmission = { option: 'banned' };

  clock += 1000;
  assert.equal((await withdraw()).status, 200);
  const res = await post(submission());
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'banned');
});

test('a waiting period blocks a new application until its date', async () => {
  seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'after', after: '2026-12-31T00:00:00.000Z' } });
  const res = await post(submission());
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'waiting_period');
  assert.match(String(res.body.message), /2026-12-31/);
  assert.equal(((await get()).body.next as Item).canSubmitAfter, '2026-12-31T00:00:00.000Z');

  clock = Date.parse('2026-12-31T00:00:00.000Z');
  assert.equal((await post(submission())).status, 201);
  // The new application is a new item; the rejected one stays as history.
  assert.equal(mainItems().length, 2);
  const view = await get();
  assert.equal((view.body.current as Item).id, 'app-1');
  assert.deepEqual((view.body.history as Item[]).map((h) => h.id), ['a']);
});

test('a rejection that allows editing asks for an edit, not a new application', async () => {
  seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' } });
  const res = await post(submission());
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'edit_instead');
});

// ------------------------------------------------------------ edit and resubmit

test('PUT resubmits an editable application as a new version and keeps the old one', async () => {
  const sk = seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' }, message: 'Please add an ORCID.' });
  const before = structuredClone(db.find(PK, sk)!);
  const res = await put(submission({ orcid: '0000-0002-1825-0097' }));
  assert.equal(res.status, 200, res.raw);

  const item = db.find(PK, sk)!;
  assert.equal(item.status, 'pending');
  assert.equal(item.statusKey, 'pending');
  assert.equal(item.version, 2);
  assert.equal(item.noticeVersion, NOTICE);
  assert.equal(item.noticeAcceptedAt, NOW);
  assert.equal(item.submittedAt, NOW);
  assert.equal(item.createdAt, before.createdAt);
  assert.equal((item.form as Item).orcid, '0000-0002-1825-0097');
  assert.equal(item.username, 'ada-username');
  assert.ok(!('resubmission' in item) && !('decidedAt' in item));

  // The old version, with its own notice version and acceptance time.
  assert.deepEqual(db.find(PK, `${sk}#V#1`), {
    pk: PK, sk: `${sk}#V#1`, version: 1, form: before.form,
    noticeVersion: '2026-01-old', noticeAcceptedAt: before.noticeAcceptedAt, submittedAt: before.submittedAt,
  });
  // The decision stays, and the application is pending again.
  assert.ok(db.find(PK, `${sk}#D#2026-11-01T00:00:00.000Z`));
  assert.equal(db.find(PK, OPEN_SK)?.applicationSk, sk);
  assert.ok(usage.includes('event#researcher.resubmitted'));

  const current = res.body.current as Item;
  assert.equal(current.version, 2);
  assert.deepEqual(current.earlierVersions, [
    { version: 1, submittedAt: before.submittedAt, noticeVersion: '2026-01-old', noticeAcceptedAt: before.noticeAcceptedAt },
  ]);
  assert.equal(current.message, null, 'a pending application shows no rejection message');
});

test('a second edit keeps every version', async () => {
  const sk = seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' } });
  assert.equal((await put(submission({ title: 'v2' }))).status, 200);
  // Rejected again, editable.
  Object.assign(db.find(PK, sk)!, { status: 'rejected', statusKey: 'rejected', resubmission: { option: 'edit' } });
  db.apps = db.apps.filter((i) => i.sk !== OPEN_SK);
  clock += 60_000;
  assert.equal((await put(submission({ title: 'v3' }))).status, 200);
  assert.equal(db.find(PK, sk)?.version, 3);
  assert.equal((db.find(PK, `${sk}#V#2`)?.form as Item).title, 'v2');
  assert.ok(db.find(PK, `${sk}#V#1`));
});

for (const [label, seed] of [
  ['no application', undefined],
  ['a pending application', { status: 'pending' }],
  ['a rejection with a waiting period', { status: 'rejected', resubmission: { option: 'after', after: '2027-01-01T00:00:00.000Z' } }],
  ['a ban', { status: 'rejected', resubmission: { option: 'banned' } }],
  ['a withdrawn application', { status: 'withdrawn' }],
] as const) {
  test(`PUT is refused with ${label}`, async () => {
    if (seed) seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', ...seed });
    const res = await put(submission());
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'cannot_edit');
    assert.equal(db.transactions, 0);
  });
}

test('PUT is refused when the notice version is not current', async () => {
  seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' } });
  const res = await put(submission({ noticeVersion: 'old' }));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'notice_changed');
  assert.equal(db.transactions, 0);
});

test('PUT is refused for a researcher', async () => {
  seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' } });
  const res = await call('PUT /api/researcher/application', submission(), { permissions: ['authenticated', 'researcher'] });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'already_researcher');
});

test('PUT fails cleanly if a reviewer changes the terms meanwhile', async () => {
  const sk = seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' } });
  db.beforeTransact = () => {
    db.find(PK, sk)!.resubmission = { option: 'banned' };
  };
  const res = await put(submission());
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'conflict');
  assert.equal(db.find(PK, sk)?.version, 1);
  assert.equal(db.find(PK, `${sk}#V#1`), undefined);
  assert.equal(db.find(PK, OPEN_SK), undefined);
});

// ------------------------------------------------------------ withdraw

test('withdraw ends a pending application, and a new one may follow', async () => {
  assert.equal((await post(submission())).status, 201);
  clock += 1000;
  const res = await withdraw();
  assert.equal(res.status, 200, res.raw);
  assert.equal((res.body.current as Item).status, 'withdrawn');
  assert.equal(db.find(PK, OPEN_SK), undefined);
  assert.equal(mainItems()[0].statusKey, 'withdrawn');
  assert.equal((res.body.next as Item).canSubmitNew, true);

  clock += 1000;
  assert.equal((await post(submission())).status, 201);
  assert.equal(mainItems().length, 2);
});

test('withdraw with nothing pending is refused', async () => {
  assert.equal((await withdraw()).body.error, 'nothing_pending');
  seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' } });
  const res = await withdraw();
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'nothing_pending');
});

test('withdraw fails cleanly if a reviewer decided meanwhile', async () => {
  const sk = seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'pending' });
  db.beforeTransact = () => {
    Object.assign(db.find(PK, sk)!, { status: 'approved', statusKey: 'approved' });
  };
  const res = await withdraw();
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'conflict');
  assert.equal(db.find(PK, sk)?.status, 'approved');
});

// ------------------------------------------------------------ what the applicant sees

test('GET shows the message to the applicant and history, never internal notes or reviewer identities', async () => {
  seedApp({ createdAt: '2026-09-01T00:00:00.000Z', id: 'old', status: 'rejected', resubmission: { option: 'after', after: '2026-10-01T00:00:00.000Z' }, message: 'Old message.', note: 'SECRET-NOTE-OLD' });
  seedApp({ createdAt: '2026-11-01T00:00:00.000Z', id: 'a', status: 'rejected', resubmission: { option: 'edit' }, message: 'Please add your ORCID iD.', note: 'SECRET-NOTE-A' });
  // A later change of terms by a reviewer, with its own internal note.
  db.apps.push({
    pk: PK, sk: 'APP#2026-11-01T00:00:00.000Z#a#D#2026-11-05T00:00:00.000Z', at: '2026-11-05T00:00:00.000Z',
    decision: 'resubmission', resubmission: { option: 'edit' }, reviewerSub: REVIEWER, note: 'SECRET-NOTE-TERMS',
  });
  // Someone else's application never shows.
  seedApp({ createdAt: '2026-11-02T00:00:00.000Z', id: 'theirs', status: 'pending', sub: OTHER });

  const res = await get();
  assert.equal(res.status, 200);
  assert.ok(!res.raw.includes('SECRET-NOTE'), 'no internal note');
  assert.ok(!res.raw.includes(REVIEWER), 'no reviewer identity');
  assert.ok(!res.raw.includes(OTHER) && !res.raw.includes('theirs'), 'no other user\'s data');

  const current = res.body.current as Item;
  assert.equal(current.id, 'a');
  assert.equal(current.status, 'rejected');
  assert.equal(current.message, 'Please add your ORCID iD.');
  assert.deepEqual(current.resubmission, { option: 'edit' });
  assert.deepEqual(current.decisions, [
    { at: '2026-11-01T00:00:00.000Z', decision: 'reject', resubmission: { option: 'edit' }, message: 'Please add your ORCID iD.' },
    { at: '2026-11-05T00:00:00.000Z', decision: 'resubmission', resubmission: { option: 'edit' } },
  ]);
  assert.deepEqual(res.body.next, { canSubmitNew: false, canEdit: true, canWithdraw: false, canSubmitAfter: null, banned: false, isResearcher: false });

  const history = res.body.history as Item[];
  assert.deepEqual(history.map((h) => h.id), ['old']);
  assert.equal(history[0].message, 'Old message.');
  // The applicant's own answers, including the reviewers-only ones, are theirs to see.
  assert.equal((current.form as Item).notesForReviewers, 'Reviewer-only notes.');
});

test('GET reads every page of a long history', async () => {
  for (let i = 1; i <= 5; i++) {
    seedApp({ createdAt: `2026-0${i}-01T00:00:00.000Z`, id: `w${i}`, status: 'withdrawn' });
  }
  const res = await get();
  assert.equal((res.body.current as Item).id, 'w5');
  assert.deepEqual((res.body.history as Item[]).map((h) => h.id), ['w4', 'w3', 'w2', 'w1']);
});

// ------------------------------------------------------------ feature flag (docs/design/feature-flags.md §7)

test('with the researchers flag off, every applicant and review route is 404 not_found, even for a reviewer admin', async () => {
  const { researcherRoutes } = await import('../src/handlers/researcher.ts');
  const routeKeys = Object.keys(researcherRoutes(deps));
  assert.ok(routeKeys.length >= 8, `found only ${routeKeys.length}`);
  for (const routeKey of routeKeys) {
    const res = await call(routeKey, undefined, { features: '', permissions: ['authenticated', 'admin', 'researchers:review'] });
    assert.equal(res.status, 404, routeKey);
    assert.deepEqual(res.body, { error: 'not_found' }, routeKey);
  }
  // Another flag being on does not open them.
  assert.equal((await get({ features: 'usage-counting' })).status, 404);
});

test('with the researchers flag on, the applicant route works', async () => {
  assert.equal((await get({ features: 'researchers' })).status, 200);
  assert.equal((await get({ features: 'usage-counting researchers' })).status, 200);
});
