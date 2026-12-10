import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../src/lib/authz.ts';
import type { FlagStates } from '../src/lib/flags.ts';
import { createHandler, type InboxDeps, routes } from '../src/handlers/inbox.ts';
import { CLOSED_TTL_SECONDS, NOTIFY_INTERVAL_MS, RATE_TTL_SECONDS, resetSaltCache, SPAM_TTL_SECONDS } from '../src/lib/inbox.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { LIMITS } from '../../shared/contact.ts';

type Item = Record<string, unknown>;

const ADMIN = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const SENDER = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const REPO = 'cbreeves/observatorygrid';
const SITE = 'https://observatorygrid.test';
const NOTIFY = 'ops@observatorygrid.test';
const REPLY_TO = 'help@observatorygrid.test';
const IP = '203.0.113.7';
const EDGE = '130.176.1.1';
const START = Date.parse('2026-12-09T12:00:00.000Z');
// assertSameSite compares Origin with SITE_ORIGIN.
process.env.SITE_ORIGIN = SITE;

const FORM = {
  topic: 'bug',
  subject: 'Secret subject words',
  message: 'Private message body text',
  email: 'sender@example.test',
  name: 'Ada Sender',
};

function awsError(name: string, extra: Item = {}): Error {
  const err = new Error(name);
  err.name = name;
  Object.assign(err, extra);
  return err;
}

// ------------------------------------------------------------ fake DynamoDB and SES (no AWS)

/**
 * The inbox and authz tables, with the expressions the handler uses (a small
 * evaluator: = < <= on attributes, attribute_(not_)exists, OR; SET, ADD,
 * REMOVE), the by-status index (newest first, INCLUDE projection, filters
 * applied after Limit) and atomic TransactWrite. Every await yields, so
 * concurrent requests interleave as they would against DynamoDB.
 */
class FakeDb {
  tables: Record<string, Item[]> = { inbox: [], authz: [] };
  calls: string[] = [];
  /** Runs before each transaction (to simulate a concurrent writer). */
  beforeTransact: (() => void) | undefined;

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  find(table: string, key: Item) {
    return this.tables[table].find((i) => i.pk === key.pk && i.sk === key.sk);
  }

  async send(cmd: unknown): Promise<unknown> {
    await new Promise((r) => setImmediate(r));
    const input = (cmd as { input: Item }).input;
    this.calls.push(`${(cmd as object).constructor.name} ${String(input.TableName ?? '')}`);
    if (cmd instanceof GetCommand) {
      const item = this.find(String(input.TableName), input.Key as Item);
      return { Item: item ? structuredClone(item) : undefined };
    }
    if (cmd instanceof PutCommand) {
      this.apply([{ Put: input }]);
      return {};
    }
    if (cmd instanceof UpdateCommand) {
      const old = this.find(String(input.TableName), input.Key as Item);
      const before = old ? structuredClone(old) : undefined;
      this.apply([{ Update: input }]);
      return input.ReturnValues === 'ALL_OLD' ? { Attributes: before } : {};
    }
    if (cmd instanceof QueryCommand) return this.query(input);
    if (cmd instanceof TransactWriteCommand) {
      this.beforeTransact?.();
      this.apply(input.TransactItems as Item[], true);
      return {};
    }
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  /** Applies writes atomically: every condition is checked first. */
  apply(writes: Item[], transaction = false) {
    const codes = writes.map((w) => {
      const op = (w.Put ?? w.Update) as Item;
      const item = op.Item ? this.find(String(op.TableName), op.Item as Item) : this.find(String(op.TableName), op.Key as Item);
      return op.ConditionExpression && !evaluate(String(op.ConditionExpression), item, op) ? 'ConditionalCheckFailed' : 'None';
    });
    if (codes.includes('ConditionalCheckFailed')) {
      if (transaction) throw awsError('TransactionCanceledException', { CancellationReasons: codes.map((Code) => ({ Code })) });
      throw awsError('ConditionalCheckFailedException');
    }
    for (const w of writes) {
      if (w.Put) {
        const op = w.Put as Item;
        const item = structuredClone(op.Item as Item);
        const table = this.tables[String(op.TableName)];
        const i = table.findIndex((x) => x.pk === item.pk && x.sk === item.sk);
        if (i >= 0) table[i] = item;
        else table.push(item);
      } else {
        const op = w.Update as Item;
        let item = this.find(String(op.TableName), op.Key as Item);
        if (!item) {
          item = { ...(op.Key as Item) };
          this.tables[String(op.TableName)].push(item);
        }
        update(String(op.UpdateExpression), item, op);
      }
    }
  }

  query(input: Item) {
    const table = String(input.TableName);
    const values = input.ExpressionAttributeValues as Item;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    let rows: Item[];
    if (input.IndexName === 'by-status') {
      assert.equal(input.KeyConditionExpression, '#s = :s');
      assert.equal(names['#s'], 'status');
      rows = this.tables[table]
        .filter((i) => i.sk === 'META' && i.status === values[':s'])
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.pk).localeCompare(String(b.pk)));
      if (input.ScanIndexForward === false) rows.reverse();
      rows = rows.map((i) => Object.fromEntries(['pk', 'sk', 'status', 'createdAt', 'id', 'topic', 'subject', 'senderKind', 'priority'].filter((k) => k in i).map((k) => [k, i[k]])));
    } else {
      assert.equal(input.IndexName, undefined);
      assert.equal(input.KeyConditionExpression, 'pk = :pk');
      rows = this.tables[table].filter((i) => i.pk === values[':pk']).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
      rows = rows.map((i) => structuredClone(i));
    }
    const start = input.ExclusiveStartKey as Item | undefined;
    if (start) rows = rows.slice(rows.findIndex((i) => i.pk === start.pk && i.sk === start.sk) + 1);
    const limit = typeof input.Limit === 'number' ? input.Limit : 1000;
    const page = rows.slice(0, limit);
    const more = rows.length > limit;
    const last = page.at(-1);
    let items = page;
    if (input.FilterExpression) items = page.filter((i) => evaluate(String(input.FilterExpression), i, input));
    const out: Item = { LastEvaluatedKey: more && last ? Object.fromEntries(['pk', 'sk', 'status', 'createdAt'].map((k) => [k, last[k]])) : undefined };
    if (input.Select === 'COUNT') out.Count = items.length;
    else out.Items = items;
    return out;
  }

  dump(): string {
    return JSON.stringify(this.tables);
  }
}

function resolver(op: Item) {
  const names = (op.ExpressionAttributeNames ?? {}) as Record<string, string>;
  const values = (op.ExpressionAttributeValues ?? {}) as Item;
  return { name: (t: string) => names[t] ?? t, value: (t: string) => values[t] };
}

function evaluate(expr: string, item: Item | undefined, op: Item): boolean {
  const { name, value } = resolver(op);
  return expr.split(' OR ').some((part) => {
    let m: RegExpExecArray | null;
    if ((m = /^attribute_exists\((#?\w+)\)$/.exec(part))) return item !== undefined && item[name(m[1])] !== undefined;
    if ((m = /^attribute_not_exists\((#?\w+)\)$/.exec(part))) return item === undefined || item[name(m[1])] === undefined;
    if ((m = /^(#?\w+) (=|<|<=) (:\w+)$/.exec(part))) {
      if (!item) return false;
      const a = item[name(m[1])] as number | string;
      const b = value(m[3]) as number | string;
      if (a === undefined) return false;
      return m[2] === '=' ? a === b : m[2] === '<' ? a < b : a <= b;
    }
    throw new Error(`unexpected condition ${part}`);
  });
}

function update(expr: string, item: Item, op: Item) {
  const { name, value } = resolver(op);
  for (const [, verb, body] of expr.matchAll(/(SET|ADD|REMOVE) (.*?)(?= (?:SET|ADD|REMOVE) |$)/g)) {
    for (const clause of body.split(/,\s*/)) {
      let m: RegExpExecArray | null;
      if (verb === 'SET' && (m = /^(#?\w+) = (:\w+)$/.exec(clause))) item[name(m[1])] = structuredClone(value(m[2]));
      else if (verb === 'ADD' && (m = /^(#?\w+) (:\w+)$/.exec(clause))) item[name(m[1])] = Number(item[name(m[1])] ?? 0) + Number(value(m[2]));
      else if (verb === 'REMOVE' && (m = /^(#?\w+)$/.exec(clause))) delete item[name(m[1])];
      else throw new Error(`unexpected ${verb} ${clause}`);
    }
  }
}

class FakeSes {
  sent: Item[] = [];
  failNext = 0;
  async send(cmd: unknown): Promise<unknown> {
    assert.ok(cmd instanceof SendEmailCommand);
    if (this.failNext > 0) {
      this.failNext--;
      throw awsError('MessageRejected');
    }
    const input = cmd.input as unknown as Item;
    this.sent.push(input);
    return {};
  }
  get mails() {
    return this.sent.map((s) => {
      const content = (s.Content as { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } }).Simple;
      return {
        to: (s.Destination as { ToAddresses: string[] }).ToAddresses,
        replyTo: s.ReplyToAddresses as string[] | undefined,
        from: s.FromEmailAddress,
        subject: content.Subject.Data,
        text: content.Body.Text.Data,
      };
    });
  }
}

// ------------------------------------------------------------ harness

let db: FakeDb;
let ses: FakeSes;
let now: number;
let flagState: 'everyone' | 'off';
let replyTo: string;
let notifyAddress: string;

beforeEach(() => {
  db = new FakeDb();
  ses = new FakeSes();
  now = START;
  flagState = 'everyone';
  replyTo = REPLY_TO;
  notifyAddress = NOTIFY;
  resetSaltCache();
  setUsageWriter(async () => {});
});

afterEach(() => {
  setUsageWriter(undefined);
  mock.restoreAll();
});

function deps(): InboxDeps {
  return {
    db: db.client,
    tables: { inbox: 'inbox', authz: 'authz' },
    mail: { client: ses, from: 'ObservatoryGrid <no-reply@observatorygrid.test>', configurationSet: 'cs', siteOrigin: SITE, notifyAddress, replyTo },
    repository: REPO,
    clock: () => now,
  };
}

const flags = async (): Promise<FlagStates> => new Map([['contact', { state: flagState, roles: [] }]]);
const handler = () => createHandler(deps, flags);

interface Caller {
  sub: string;
  permissions: string[];
  features?: string[];
}
const adminCaller: Caller = { sub: ADMIN, permissions: ['admin', 'authenticated', 'inbox:manage'] };
const senderCaller: Caller = { sub: SENDER, permissions: ['authenticated'] };

function event(routeKey: string, opts: { body?: unknown; caller?: Caller; id?: string; query?: Record<string, string>; ip?: string; xff?: string } = {}): APIGatewayProxyEventV2 {
  const ip = opts.ip ?? IP;
  return {
    routeKey,
    rawPath: routeKey.split(' ')[1],
    headers: { 'x-og-request': '1', origin: SITE, 'x-forwarded-for': opts.xff ?? `${ip}, ${EDGE}` },
    body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
    isBase64Encoded: false,
    pathParameters: opts.id ? { id: opts.id } : undefined,
    queryStringParameters: opts.query,
    requestContext: {
      http: { method: routeKey.split(' ')[0], path: routeKey.split(' ')[1], sourceIp: EDGE },
      ...(opts.caller
        ? {
            authorizer: {
              lambda: {
                sub: opts.caller.sub,
                username: opts.caller.sub,
                permissions: opts.caller.permissions.join(' '),
                features: (opts.caller.features ?? (flagState === 'everyone' ? ['contact'] : [])).join(' '),
                groups: '',
              },
            },
          }
        : {}),
    },
  } as unknown as APIGatewayProxyEventV2;
}

async function call(routeKey: string, opts: Parameters<typeof event>[1] = {}) {
  const res = await handler()(event(routeKey, opts));
  return { status: res.statusCode ?? 0, body: res.body ? (JSON.parse(res.body) as Item) : {} };
}

const send = (body: Item = FORM, opts: Parameters<typeof event>[1] = {}) => call('POST /api/contact', { body, ...opts });
const sendSignedIn = (body: Item = FORM, opts: Parameters<typeof event>[1] = {}) => call('POST /api/contact/me', { body, caller: senderCaller, ...opts });

const messages = () => db.tables.inbox.filter((i) => String(i.pk).startsWith('MSG#') && i.sk === 'META');
const audits = () => db.tables.authz.filter((i) => String(i.pk).startsWith('AUDIT#'));

async function newMessage(body: Item = FORM, signedIn = false): Promise<string> {
  const res = signedIn ? await sendSignedIn(body) : await send(body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return String(res.body.ref);
}

const ADMIN_ROUTES: [string, Item | undefined][] = [
  ['GET /api/admin/inbox', undefined],
  ['GET /api/admin/inbox/count', undefined],
  ['GET /api/admin/inbox/{id}', undefined],
  ['PUT /api/admin/inbox/{id}', { status: 'closed' }],
  ['POST /api/admin/inbox/{id}/replies', { body: 'Hello' }],
  ['PUT /api/admin/inbox/{id}/issue', { url: `https://github.com/${REPO}/issues/1` }],
];

// ------------------------------------------------------------ routes and flag

test('the route table: public submit, signed-in submit, admin routes behind inbox:manage, all flag contact', () => {
  assert.deepEqual(Object.keys(routes).sort(), [
    'GET /api/admin/inbox',
    'GET /api/admin/inbox/count',
    'GET /api/admin/inbox/{id}',
    'POST /api/admin/inbox/{id}/replies',
    'POST /api/contact',
    'POST /api/contact/me',
    'PUT /api/admin/inbox/{id}',
    'PUT /api/admin/inbox/{id}/issue',
  ]);
  for (const [key, route] of Object.entries(routes)) {
    assert.equal(route.flag, 'contact', key);
    if (key.includes('/admin/')) assert.equal(route.auth, 'inbox:manage', key);
  }
  assert.equal(routes['POST /api/contact'].auth, undefined);
  assert.equal(routes['POST /api/contact'].csrf, true);
  assert.equal(routes['POST /api/contact/me'].auth, 'authenticated');
});

test('flag off: every route answers 404 and nothing is read or written', async () => {
  flagState = 'off';
  assert.equal((await send()).status, 404);
  assert.equal((await sendSignedIn()).status, 404);
  for (const [route, body] of ADMIN_ROUTES) {
    const res = await call(route, { caller: adminCaller, id: 'C-AAAAAA', body });
    assert.equal(res.status, 404, route);
    assert.equal(res.body.error, 'not_found');
  }
  assert.deepEqual(db.calls, []);
  assert.deepEqual(ses.sent, []);
});

test('the public route needs the same-site header', async () => {
  const ev = event('POST /api/contact', { body: FORM });
  delete (ev.headers as Item)['x-og-request'];
  const res = await handler()(ev);
  assert.equal(res.statusCode, 403);
  assert.equal(messages().length, 0);
});

// ------------------------------------------------------------ submit

test('an anonymous message is stored privately, acknowledged and notified; the IP is never stored', async () => {
  const res = await send({ ...FORM, details: { page: '/map', browser: 'Firefox' } });
  assert.equal(res.status, 200);
  assert.match(String(res.body.ref), /^C-[0-9A-HJKMNP-TV-Z]{6}$/);
  assert.deepEqual(Object.keys(res.body), ['ref']);

  const [meta] = messages();
  assert.deepEqual(meta, {
    pk: `MSG#${res.body.ref}`,
    sk: 'META',
    id: res.body.ref,
    status: 'new',
    topic: 'bug',
    subject: FORM.subject,
    message: FORM.message,
    email: FORM.email,
    name: FORM.name,
    details: { page: '/map', browser: 'Firefox' },
    senderKind: 'anonymous',
    createdAt: '2026-12-09T12:00:00.000Z',
    updatedAt: '2026-12-09T12:00:00.000Z',
  });
  assert.ok(!db.dump().includes(IP), 'the IP address is stored nowhere');
  const rate = db.tables.inbox.filter((i) => String(i.pk).startsWith('RATE#'));
  assert.equal(rate.length, 1);
  assert.equal(rate[0].sk, 'H#2026-12-09T12');
  assert.equal(rate[0].n, 1);
  assert.equal(rate[0].ttl, START / 1000 + RATE_TTL_SECONDS);
  const salt = db.find('inbox', { pk: 'SALT', sk: '2026-12-09' });
  assert.ok(salt && typeof salt.salt === 'string' && String(salt.salt).length >= 40);
  assert.equal(salt.ttl, START / 1000 + RATE_TTL_SECONDS);

  const [ack, note] = ses.mails;
  assert.deepEqual(ack.to, [FORM.email]);
  assert.deepEqual(ack.replyTo, [REPLY_TO]);
  assert.match(ack.subject, new RegExp(String(res.body.ref)));
  assert.match(ack.text, new RegExp(String(res.body.ref)));
  for (const leaked of [FORM.subject, FORM.message, FORM.name, 'http', 'www.']) assert.ok(!ack.text.includes(leaked) && !ack.subject.includes(leaked), `ack carries ${leaked}`);
  assert.deepEqual(note.to, [NOTIFY]);
  assert.match(note.text, /Topic: Something is broken/);
  assert.match(note.text, /https:\/\/observatorygrid\.test\/admin\?tab=inbox/);
  for (const leaked of [FORM.subject, FORM.message, FORM.name, FORM.email, String(res.body.ref)]) assert.ok(!note.text.includes(leaked) && !note.subject.includes(leaked), `notification carries ${leaked}`);
});

test('a signed-in message stores the sender sub and counts against the account, not the IP', async () => {
  const res = await sendSignedIn({ ...FORM, topic: 'privacy', email: 'other-address@example.test' });
  assert.equal(res.status, 200);
  const [meta] = messages();
  assert.equal(meta.senderSub, SENDER);
  assert.equal(meta.senderKind, 'account');
  assert.equal(meta.email, 'other-address@example.test', 'a different address is allowed');
  assert.equal(meta.priority, true, 'privacy messages are tagged for priority');
  const keys = db.tables.inbox.filter((i) => !String(i.pk).startsWith('MSG#')).map((i) => `${i.pk} ${i.sk}`).sort();
  assert.deepEqual(keys, ['NOTIFY META', `USER#${SENDER} D#2026-12-09`, `USER#${SENDER} H#2026-12-09T12`]);
});

test('the honeypot: 200 with a reference, nothing stored, counted or sent', async () => {
  for (const trap of ['https://spam.test', 1, true]) {
    const res = await send({ ...FORM, website: trap });
    assert.equal(res.status, 200);
    assert.match(String(res.body.ref), /^C-[0-9A-HJKMNP-TV-Z]{6}$/);
    assert.deepEqual(Object.keys(res.body), ['ref']);
  }
  assert.equal((await sendSignedIn({ ...FORM, website: 'x' })).status, 200);
  // Even an invalid form: a bot learns nothing from the answer.
  assert.equal((await send({ website: 'x' })).status, 200);
  assert.deepEqual(db.tables, { inbox: [], authz: [] });
  assert.deepEqual(db.calls, []);
  assert.deepEqual(ses.sent, []);
  // An empty honeypot is a person.
  assert.equal((await send({ ...FORM, website: '' })).status, 200);
  assert.equal(messages().length, 1);
});

test('validation: 400 with every field problem, nothing stored or sent', async () => {
  const res = await send({ topic: 'nope', subject: 'x'.repeat(LIMITS.subject + 1), message: '', email: 'bad' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_message');
  assert.deepEqual(Object.keys(res.body.fields as Item).sort(), ['email', 'message', 'subject', 'topic']);
  for (const body of ['not json', '[1]', JSON.stringify({ ...FORM, message: 'x'.repeat(LIMITS.message + 1) })]) {
    assert.equal((await send(body as unknown as Item)).status, 400, body.slice(0, 20));
  }
  assert.equal(messages().length, 0);
  assert.equal(db.tables.inbox.filter((i) => String(i.pk).startsWith('RATE#')).length, 0);
  assert.deepEqual(ses.sent, []);
});

test('a full-length message with many escapes fits (larger body limit than the default)', async () => {
  const message = 'é\n'.repeat(LIMITS.message / 2);
  const res = await send({ ...FORM, message });
  assert.equal(res.status, 200);
  assert.equal(messages()[0].message, message.trim());
  assert.equal((await send('x'.repeat(40_000) as unknown as Item)).status, 413);
});

// ------------------------------------------------------------ rate limits

test('per source IP: 5 an hour, then 429; another IP is not affected; the next hour is allowed again', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await send()).status, 200);
  const limited = await send();
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error, 'rate_limited');
  assert.equal(messages().length, 5);
  assert.equal((await send(FORM, { ip: '198.51.100.9' })).status, 200);
  now += 3_600_000;
  assert.equal((await send()).status, 200);
});

test('the IP is the one CloudFront added: entries a client puts in X-Forwarded-For do not escape the limit', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await send(FORM, { xff: `10.0.0.${i}, ${IP}, ${EDGE}` })).status, 200);
  assert.equal((await send(FORM, { xff: `10.9.9.9, ${IP}, ${EDGE}` })).status, 429);
  // Without API Gateway's own entry the result is the same.
  assert.equal((await send(FORM, { xff: `10.8.8.8, ${IP}` })).status, 429);
});

test('per IP under concurrency: exactly 5 of 12 simultaneous submissions are stored', async () => {
  const results = await Promise.all(Array.from({ length: 12 }, () => send()));
  assert.equal(results.filter((r) => r.status === 200).length, 5);
  assert.equal(results.filter((r) => r.status === 429).length, 7);
  assert.equal(messages().length, 5);
  assert.equal(db.tables.inbox.filter((i) => i.pk === 'SALT').length, 1, 'one salt, even when created concurrently');
});

test('the IP code changes with the daily salt, and old counters expire within 48 hours', async () => {
  await send();
  const first = db.tables.inbox.find((i) => String(i.pk).startsWith('RATE#'))!;
  now += 86_400_000;
  await send();
  const codes = new Set(db.tables.inbox.filter((i) => String(i.pk).startsWith('RATE#')).map((i) => i.pk));
  assert.equal(codes.size, 2, 'a new day, a new salt, a new code');
  assert.ok(Number(first.ttl) <= START / 1000 + 48 * 3600);
  assert.equal(db.tables.inbox.filter((i) => i.pk === 'SALT').length, 2);
});

test('per account: 5 an hour and 20 a day', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await sendSignedIn(FORM, { ip: `198.51.100.${i}` })).status, 200);
  assert.equal((await sendSignedIn(FORM, { ip: '198.51.100.99' })).status, 429, 'a new IP does not help');
  for (let hour = 1; hour < 4; hour++) {
    now = START + hour * 3_600_000;
    for (let i = 0; i < 5; i++) assert.equal((await sendSignedIn()).status, 200, `hour ${hour} #${i}`);
  }
  now = START + 4 * 3_600_000;
  const res = await sendSignedIn();
  assert.equal(res.status, 429, 'the 21st message of the day');
  assert.equal(messages().length, 20);
  // Another account is not affected; the anonymous route from the same IP is not either.
  assert.equal((await sendSignedIn(FORM, { caller: { sub: 'another-sub', permissions: ['authenticated'] } })).status, 200);
  assert.equal((await send()).status, 200);
});

test('per account under concurrency: exactly 5 of 9 simultaneous submissions are stored', async () => {
  const results = await Promise.all(Array.from({ length: 9 }, () => sendSignedIn()));
  assert.equal(results.filter((r) => r.status === 200).length, 5);
  assert.equal(messages().length, 5);
  assert.equal(db.find('inbox', { pk: `USER#${SENDER}`, sk: 'H#2026-12-09T12' })?.n, 5);
  assert.equal(db.find('inbox', { pk: `USER#${SENDER}`, sk: 'D#2026-12-09' })?.n, 5);
});

test('a refused submission counts nothing', async () => {
  for (let i = 0; i < 5; i++) await send();
  await send();
  await send();
  assert.equal(db.tables.inbox.find((i) => String(i.pk).startsWith('RATE#'))?.n, 5);
});

// ------------------------------------------------------------ emails after storing

test('the notification is debounced: one per 10 minutes, then a count of the ones in between', async () => {
  await send();
  now += 60_000;
  await send(FORM, { ip: '198.51.100.1' });
  now += 60_000;
  await send(FORM, { ip: '198.51.100.2' });
  assert.equal(ses.mails.filter((m) => m.to[0] === NOTIFY).length, 1);
  now = START + NOTIFY_INTERVAL_MS;
  await send({ ...FORM, topic: 'privacy' }, { ip: '198.51.100.3' });
  const notes = ses.mails.filter((m) => m.to[0] === NOTIFY);
  assert.equal(notes.length, 2);
  assert.match(notes[1].text, /2 earlier messages arrived since the last notification/);
  assert.match(notes[1].text, /Topic: Privacy and data requests/);
  assert.equal(db.find('inbox', { pk: 'NOTIFY', sk: 'META' })?.pending, 0);
});

test('no notification address: no notification; acknowledgements still go out', async () => {
  notifyAddress = '';
  await send();
  assert.deepEqual(ses.mails.map((m) => m.to[0]), [FORM.email]);
});

test('an email failure never loses the message', async () => {
  ses.failNext = 2;
  const res = await send();
  assert.equal(res.status, 200);
  assert.equal(messages().length, 1);
});

// ------------------------------------------------------------ admin permissions

test('without inbox:manage every admin route is 403, before anything is read', async () => {
  const ref = await newMessage();
  db.calls = [];
  for (const caller of [senderCaller, { sub: ADMIN, permissions: ['admin', 'authenticated'] }]) {
    for (const [route, body] of ADMIN_ROUTES) {
      const res = await call(route, { caller, id: ref, body });
      assert.equal(res.status, 403, `${caller.permissions.join(',')} ${route}`);
      assert.equal(res.body.error, 'forbidden');
    }
  }
  assert.deepEqual(db.calls, []);
  assert.equal(audits().length, 0);
});

test('malformed and unknown references: 400 and 404', async () => {
  for (const [route, body] of ADMIN_ROUTES.filter(([r]) => r.includes('{id}'))) {
    assert.equal((await call(route, { caller: adminCaller, id: 'nope', body })).status, 400, route);
    assert.equal((await call(route, { caller: adminCaller, id: 'C-AAAAAA', body })).status, 404, route);
  }
});

// ------------------------------------------------------------ admin reading

test('viewing a new message opens it, audited in the same transaction; viewing again changes nothing', async () => {
  const ref = await newMessage(FORM, true);
  now += 5000;
  const res = await call('GET /api/admin/inbox/{id}', { caller: adminCaller, id: ref });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'open');
  assert.equal(res.body.openedAt, '2026-12-09T12:00:05.000Z');
  assert.deepEqual(res.body.sender, { kind: 'account', sub: SENDER });
  assert.equal(res.body.message, FORM.message);
  assert.equal(res.body.email, FORM.email);
  assert.deepEqual(res.body.replies, []);
  const [entry] = audits();
  assert.deepEqual(
    { actorSub: entry.actorSub, action: entry.action, target: entry.target, targetSub: entry.targetSub, before: entry.before, after: entry.after },
    { actorSub: ADMIN, action: 'inbox.open', target: `MSG#${ref}`, targetSub: SENDER, before: { status: 'new' }, after: { status: 'open' } },
  );
  await call('GET /api/admin/inbox/{id}', { caller: adminCaller, id: ref });
  assert.equal(audits().length, 1);
});

test('an anonymous message\'s audit entries carry no targetSub', async () => {
  const ref = await newMessage();
  await call('GET /api/admin/inbox/{id}', { caller: adminCaller, id: ref });
  assert.equal(audits()[0].targetSub, undefined);
});

test('list: newest first across statuses, pages with a cursor, filters by status and topic; count of new', async () => {
  const refs: string[] = [];
  for (let i = 0; i < 7; i++) {
    now = START + i * 60_000;
    refs.push(await newMessage({ ...FORM, topic: i % 2 ? 'help' : 'bug' }, false).catch(() => ''));
    // Spread over IPs: 5 per IP per hour.
    if (i === 3) db.tables.inbox = db.tables.inbox.filter((x) => !String(x.pk).startsWith('RATE#'));
  }
  assert.ok(refs.every(Boolean));
  // Two opened, one closed.
  for (const ref of [refs[1], refs[4]]) await call('GET /api/admin/inbox/{id}', { caller: adminCaller, id: ref });
  await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: refs[2], body: { status: 'closed' } });

  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const res = await call('GET /api/admin/inbox', { caller: adminCaller, query: { limit: '3', ...(cursor ? { cursor } : {}) } });
    assert.equal(res.status, 200);
    assert.equal(res.body.newCount, 4);
    pages.push((res.body.messages as Item[]).map((m) => String(m.id)));
    cursor = (res.body.cursor as string | null) ?? undefined;
  } while (cursor);
  assert.deepEqual(pages, [[refs[6], refs[5], refs[4]], [refs[3], refs[2], refs[1]], [refs[0]]]);

  const first = (await call('GET /api/admin/inbox', { caller: adminCaller, query: { limit: '1' } })).body.messages as Item[];
  assert.deepEqual(Object.keys(first[0]).sort(), ['createdAt', 'id', 'priority', 'senderKind', 'status', 'subject', 'topic']);

  const open = await call('GET /api/admin/inbox', { caller: adminCaller, query: { status: 'open' } });
  assert.deepEqual((open.body.messages as Item[]).map((m) => m.id), [refs[4], refs[1]]);
  assert.equal(open.body.cursor, null);

  const help = await call('GET /api/admin/inbox', { caller: adminCaller, query: { topic: 'help', limit: '2' } });
  assert.deepEqual((help.body.messages as Item[]).map((m) => m.id), [refs[5], refs[3]]);
  const helpNext = await call('GET /api/admin/inbox', { caller: adminCaller, query: { topic: 'help', limit: '2', cursor: String(help.body.cursor) } });
  assert.deepEqual((helpNext.body.messages as Item[]).map((m) => m.id), [refs[1]]);

  const count = await call('GET /api/admin/inbox/count', { caller: adminCaller });
  assert.deepEqual(count.body, { new: 4 });
});

test('list: invalid parameters and cursors are refused', async () => {
  const cursorFor = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const bad: Record<string, string>[] = [
    { status: 'deleted' },
    { topic: 'sales' },
    { limit: '0' },
    { limit: '101' },
    { limit: '1.5' },
    { cursor: 'not-base64-json' },
    { cursor: cursorFor({ f: 'open|', s: {} }) }, // another filter's cursor
    { cursor: cursorFor({ f: '|', s: { deleted: 'done' } }) },
    { cursor: cursorFor({ f: '|', s: { new: { pk: 'RATE#x', sk: 'META', status: 'new', createdAt: 'x' } } }) },
    { cursor: cursorFor({ f: '|', s: { new: { pk: 'MSG#C-AAAAAA', sk: 'META', status: 'open', createdAt: 'x' } } }) },
    { cursor: cursorFor({ f: '|', s: { new: { pk: 'MSG#C-AAAAAA', sk: 'META', status: 'new', createdAt: 'x', extra: 'y' } } }) },
  ];
  for (const query of bad) assert.equal((await call('GET /api/admin/inbox', { caller: adminCaller, query })).status, 400, JSON.stringify(query));
});

// ------------------------------------------------------------ admin changes

test('status changes are audited and set retention: closed a year, spam 30 days, reopening keeps it', async () => {
  const ref = await newMessage(FORM, true);
  now += 1000;
  const closed = await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { status: 'closed' } });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.status, 'closed');
  const meta = () => db.find('inbox', { pk: `MSG#${ref}`, sk: 'META' })!;
  assert.equal(meta().ttl, Math.floor(now / 1000) + CLOSED_TTL_SECONDS);
  assert.equal(closed.body.expiresAt, new Date((Math.floor(now / 1000) + CLOSED_TTL_SECONDS) * 1000).toISOString());
  assert.equal(meta().openedAt, '2026-12-09T12:00:01.000Z', 'closing a new message also opens it');

  const spam = await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { status: 'spam' } });
  assert.equal(spam.status, 200);
  assert.equal(meta().ttl, Math.floor(now / 1000) + SPAM_TTL_SECONDS);

  const reopened = await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { status: 'open' } });
  assert.equal(reopened.body.status, 'open');
  assert.equal(meta().ttl, undefined);
  assert.equal(meta().closedAt, undefined);
  assert.equal(reopened.body.expiresAt, null);

  assert.deepEqual(
    audits().map((a) => [a.action, a.target, a.targetSub, a.before, a.after]),
    [
      ['inbox.update', `MSG#${ref}`, SENDER, { status: 'new' }, { status: 'closed' }],
      ['inbox.update', `MSG#${ref}`, SENDER, { status: 'closed' }, { status: 'spam' }],
      ['inbox.update', `MSG#${ref}`, SENDER, { status: 'spam' }, { status: 'open' }],
    ],
  );
});

test('notes are stored on the message; the audit entry says only that they changed', async () => {
  const ref = await newMessage();
  const notes = 'Called them; private details here';
  const res = await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { notes } });
  assert.equal(res.status, 200);
  assert.equal(res.body.notes, notes);
  assert.equal(res.body.status, 'new', 'notes alone do not change the status');
  const cleared = await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { notes: '' } });
  assert.equal(cleared.body.notes, null);
  assert.deepEqual(audits().map((a) => [a.before, a.after]), [[{ notes: 'none' }, { notes: 'set' }], [{ notes: 'set' }, { notes: 'none' }]]);
  assert.ok(!JSON.stringify(audits()).includes('private details'));
  // Unchanged: no write, no audit.
  await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { notes: null } });
  assert.equal(audits().length, 2);
});

test('invalid changes are refused and change nothing', async () => {
  const ref = await newMessage();
  for (const body of [{}, { status: 'new' }, { status: 'deleted' }, { notes: 5 }, { notes: 'x'.repeat(LIMITS.notes + 1) }, { notes: 'bell\u0007' }]) {
    const res = await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal(audits().length, 0);
  assert.equal(messages()[0].status, 'new');
});

test('a change that lost a race with another admin is 409 and writes nothing', async () => {
  const ref = await newMessage();
  db.beforeTransact = () => {
    db.find('inbox', { pk: `MSG#${ref}`, sk: 'META' })!.updatedAt = 'changed by someone else';
    db.beforeTransact = undefined;
  };
  const res = await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { status: 'closed' } });
  assert.equal(res.status, 409);
  assert.equal(audits().length, 0);
  assert.equal(messages()[0].status, 'new');
});

test('a reply sends exactly the text shown, Reply-To the operations address, and is stored and audited', async () => {
  const ref = await newMessage(FORM, true);
  ses.sent = [];
  now += 60_000;
  const text = 'Hello,\r\n\r\nThanks — fixed in the next release.\r\n';
  const res = await call('POST /api/admin/inbox/{id}/replies', { caller: adminCaller, id: ref, body: { body: text } });
  assert.equal(res.status, 201);
  const shown = res.body.email as Item;
  assert.equal(shown.text, 'Hello,\n\nThanks — fixed in the next release.');
  const [mail] = ses.mails;
  assert.equal(mail.text, shown.text, 'the email is exactly what is shown');
  assert.equal(mail.subject, shown.subject);
  assert.equal(mail.subject, `Re: ${FORM.subject} [${ref}]`);
  assert.deepEqual(mail.to, [FORM.email]);
  assert.deepEqual(mail.replyTo, [REPLY_TO]);

  const reply = db.tables.inbox.find((i) => String(i.sk).startsWith('REPLY#'))!;
  assert.equal(reply.body, shown.text);
  assert.equal(reply.authorSub, ADMIN);
  assert.equal(reply.state, 'sent');
  assert.equal(reply.at, '2026-12-09T12:01:00.000Z');
  const [entry] = audits();
  assert.equal(entry.action, 'inbox.reply');
  assert.equal(entry.targetSub, SENDER);
  assert.deepEqual(entry.after, { reply: reply.sk });
  assert.ok(!JSON.stringify(audits()).includes('fixed in the next release'), 'no reply text in the audit log');

  const view = await call('GET /api/admin/inbox/{id}', { caller: adminCaller, id: ref });
  assert.deepEqual((view.body.replies as Item[]).map((r) => [r.body, r.state, r.mine]), [[shown.text, 'sent', true]]);
});

test('a reply whose email fails is kept as failed, audited, and reported as 502', async () => {
  const ref = await newMessage();
  ses.failNext = 1;
  const res = await call('POST /api/admin/inbox/{id}/replies', { caller: adminCaller, id: ref, body: { body: 'Hi' } });
  assert.equal(res.status, 502);
  assert.equal(res.body.error, 'not_sent');
  assert.equal(db.tables.inbox.find((i) => String(i.sk).startsWith('REPLY#'))?.state, 'failed');
  assert.equal(audits().length, 1);
});

test('replies are refused without a Reply-To address, to spam, and when empty or too long', async () => {
  const ref = await newMessage();
  ses.sent = [];
  for (const body of [{}, { body: '  ' }, { body: 'x'.repeat(LIMITS.reply + 1) }]) {
    assert.equal((await call('POST /api/admin/inbox/{id}/replies', { caller: adminCaller, id: ref, body })).status, 400);
  }
  replyTo = '';
  const unconfigured = await call('POST /api/admin/inbox/{id}/replies', { caller: adminCaller, id: ref, body: { body: 'Hi' } });
  assert.equal(unconfigured.status, 503);
  replyTo = REPLY_TO;
  await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { status: 'spam' } });
  assert.equal((await call('POST /api/admin/inbox/{id}/replies', { caller: adminCaller, id: ref, body: { body: 'Hi' } })).status, 409);
  assert.deepEqual(ses.sent, []);
  assert.equal(db.tables.inbox.filter((i) => String(i.sk).startsWith('REPLY#')).length, 0);
  assert.deepEqual(audits().map((a) => a.action), ['inbox.update']);
});

test('the issue link: only an issue of the configured repository is recorded, canonical, and audited', async () => {
  const ref = await newMessage();
  for (const url of [
    'https://github.com/someone-else/observatorygrid/issues/3',
    'https://github.com/cbreeves/observatorygrid/pull/3',
    'http://github.com/cbreeves/observatorygrid/issues/3',
    'https://github.com/cbreeves/observatorygrid/issues/3?ref=x',
    'https://evil.test/cbreeves/observatorygrid/issues/3',
    'javascript:alert(1)',
    undefined,
  ]) {
    const res = await call('PUT /api/admin/inbox/{id}/issue', { caller: adminCaller, id: ref, body: { url } });
    assert.equal(res.status, 400, String(url));
    assert.equal(res.body.error, 'invalid_url');
  }
  assert.equal(audits().length, 0);
  const res = await call('PUT /api/admin/inbox/{id}/issue', { caller: adminCaller, id: ref, body: { url: 'https://github.com/CBreeves/ObservatoryGrid/issues/42' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.issueUrl, 'https://github.com/cbreeves/observatorygrid/issues/42');
  assert.deepEqual(audits().map((a) => [a.action, a.before, a.after]), [
    ['inbox.issue', { issueUrl: null }, { issueUrl: 'https://github.com/cbreeves/observatorygrid/issues/42' }],
  ]);
  // The same URL again: no change, no audit.
  await call('PUT /api/admin/inbox/{id}/issue', { caller: adminCaller, id: ref, body: { url: 'https://github.com/cbreeves/observatorygrid/issues/42' } });
  assert.equal(audits().length, 1);
});

// ------------------------------------------------------------ logs

test('no message text, email, name, IP or IP code ever reaches the logs', async () => {
  const lines: string[] = [];
  for (const level of ['log', 'error', 'warn', 'info', 'debug'] as const) {
    mock.method(console, level, (...args: unknown[]) => lines.push(args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 10 }))).join(' ')));
  }
  // Every path that logs: success, emails failing, rate limits, validation, and the admin routes.
  const ref = await newMessage(FORM, true);
  ses.failNext = 2;
  await newMessage();
  for (let i = 0; i < 6; i++) await send();
  await send({ ...FORM, email: 'not-an-email-address' });
  await call('GET /api/admin/inbox', { caller: adminCaller });
  await call('GET /api/admin/inbox/{id}', { caller: adminCaller, id: ref });
  await call('PUT /api/admin/inbox/{id}', { caller: adminCaller, id: ref, body: { notes: 'secret note words' } });
  ses.failNext = 1;
  await call('POST /api/admin/inbox/{id}/replies', { caller: adminCaller, id: ref, body: { body: 'secret reply words' } });
  await call('PUT /api/admin/inbox/{id}/issue', { caller: adminCaller, id: ref, body: { url: 'https://github.com/x/y/issues/1' } });
  mock.restoreAll();

  assert.ok(lines.length > 10, 'the requests were logged');
  assert.ok(lines.some((l) => l.includes('inbox: acknowledgement not sent')), 'failures are logged (without details)');
  const salt = String(db.find('inbox', { pk: 'SALT', sk: '2026-12-09' })?.salt);
  const codes = db.tables.inbox.filter((i) => String(i.pk).startsWith('RATE#')).map((i) => String(i.pk).slice(5));
  const all = lines.join('\n');
  for (const secret of [FORM.subject, FORM.message, FORM.email, FORM.name, IP, salt, ...codes, 'secret note words', 'secret reply words', 'not-an-email-address']) {
    assert.ok(!all.includes(secret), `logs contain ${secret}`);
  }
});
