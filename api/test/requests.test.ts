// SPDX-License-Identifier: Apache-2.0
// The requests API (docs/design/science-requests.md §3.6, §9): researcher lifecycle, owner-only access, the flag,
// the active limit, re-check marking, expiry on read and in the sweep, and moderation with its audit entry.
// Against an in-memory RequestsTable and a fake audit store (no AWS).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { AuditEntry, DocClient, TransactItem } from '../src/lib/authz.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import {
  createHandler,
  isScheduledEvent,
  REQUESTS_LIMITS,
  requestsRoutes,
  sweepExpired,
  type RequestsDeps,
  type SweepResult,
} from '../src/handlers/requests.ts';

type Item = Record<string, unknown>;

const ME = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OTHER = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const ADMIN = '5e5e5e5e-eeee-4fff-8aaa-333333333333';
const OBSERVER = '7d7d7d7d-bbbb-4ccc-8ddd-444444444444';
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const DAY = 86_400_000;

function awsError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

// ------------------------------------------------------------ fake RequestsTable

const INDEX_KEYS: Record<string, [string, string]> = {
  'by-status': ['status', 'publishedAt'],
  'by-owner': ['ownerSub', 'updatedAt'],
  'by-observer': ['observerSub', 'committedAt'],
};

/**
 * Get, Put, Update, Delete and Query (the table, and the three indexes: only items carrying both index keys) with
 * the expressions requests.ts uses; anything else fails the test. Queries are paginated to exercise the loops.
 */
class FakeDb {
  rows: Item[] = [];
  pageSize = 2;
  calls: { name: string; input: Item }[] = [];

  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }

  find(pk: unknown, sk: unknown) {
    return this.rows.find((r) => r.pk === pk && r.sk === sk);
  }

  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    this.calls.push({ name: (cmd as object).constructor.name, input });
    assert.equal(input.TableName, 'requests');
    if (cmd instanceof GetCommand) {
      assert.equal(input.ConsistentRead, true);
      const key = input.Key as Item;
      const row = this.find(key.pk, key.sk);
      return { Item: row && structuredClone(row) };
    }
    if (cmd instanceof QueryCommand) return this.query(input);
    if (cmd instanceof PutCommand) return this.apply({ Put: input });
    if (cmd instanceof UpdateCommand) return this.apply({ Update: input });
    if (cmd instanceof DeleteCommand) return this.apply({ Delete: input });
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }

  query(input: Item) {
    const values = input.ExpressionAttributeValues as Item;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const expr = String(input.KeyConditionExpression);
    const name = (t: string) => names[t] ?? t;
    let matches: Item[];
    let sortKey: string;
    if (input.IndexName) {
      const [hash, range] = INDEX_KEYS[String(input.IndexName)] ?? assert.fail(`unexpected index ${input.IndexName}`);
      const m = /^(#?\w+) = (:\w+)(?: AND (#?\w+) >= (:\w+))?$/.exec(expr);
      assert.ok(m && name(m[1]) === hash, `unexpected condition ${expr}`);
      if (m[3]) assert.equal(name(m[3]), range);
      matches = this.rows.filter(
        (r) => r[hash] !== undefined && r[range] !== undefined && r[hash] === values[m[2]] && (!m[3] || String(r[range]) >= String(values[m[4]])),
      );
      sortKey = range;
    } else {
      assert.equal(input.ConsistentRead, true);
      const m = /^pk = (:\w+)(?: AND begins_with\(sk, (:\w+)\))?$/.exec(expr);
      assert.ok(m, `unexpected condition ${expr}`);
      matches = this.rows.filter((r) => r.pk === values[m[1]] && (!m[2] || String(r.sk).startsWith(String(values[m[2]]))));
      sortKey = 'sk';
    }
    matches.sort((a, b) => String(a[sortKey]).localeCompare(String(b[sortKey])) || String(a.pk).localeCompare(String(b.pk)));
    if (input.ScanIndexForward === false) matches.reverse();
    if (input.ProjectionExpression) {
      const keep = String(input.ProjectionExpression).split(/,\s*/);
      matches = matches.map((r) => Object.fromEntries(keep.map((k) => [k, r[k]])));
    }
    const start = Number((input.ExclusiveStartKey as Item | undefined)?.offset ?? 0);
    const page = matches.slice(start, start + this.pageSize).map((r) => structuredClone(r));
    return { Items: page, LastEvaluatedKey: start + this.pageSize < matches.length ? { offset: start + this.pageSize } : undefined };
  }

  check(row: Item | undefined, input: Item): boolean {
    const expr = input.ConditionExpression as string | undefined;
    if (!expr) return true;
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (input.ExpressionAttributeValues ?? {}) as Item;
    return expr.split(' AND ').every((part) => {
      let m: RegExpExecArray | null;
      if ((m = /^attribute_not_exists\((#?\w+)\)$/.exec(part))) return row?.[names[m[1]] ?? m[1]] === undefined;
      if ((m = /^(#?\w+) = (:\w+)$/.exec(part))) return row !== undefined && row[names[m[1]] ?? m[1]] === values[m[2]];
      throw new Error(`unexpected condition ${part}`);
    });
  }

  /** Applies one operation; `ops` of a transaction are checked together first (see transact). */
  apply(op: Item): unknown {
    this.transact([op], 'ConditionalCheckFailedException');
    return {};
  }

  transact(ops: Item[], failure = 'TransactionCanceledException') {
    const parsed = ops.map((op) => {
      const [kind, input] = Object.entries(op)[0] as [string, Item];
      const key = kind === 'Put' ? (input.Item as Item) : (input.Key as Item);
      return { kind, input, key };
    });
    if (parsed.some(({ input, key }) => !this.check(this.find(key.pk, key.sk), input))) throw awsError(failure);
    for (const { kind, input, key } of parsed) {
      if (kind === 'Put') {
        this.rows = this.rows.filter((r) => !(r.pk === key.pk && r.sk === key.sk));
        this.rows.push(structuredClone(input.Item as Item));
      } else if (kind === 'Delete') {
        this.rows = this.rows.filter((r) => !(r.pk === key.pk && r.sk === key.sk));
      } else {
        assert.equal(kind, 'Update');
        this.update(key, input);
      }
    }
  }

  update(key: Item, input: Item) {
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = input.ExpressionAttributeValues as Item;
    const name = (t: string) => names[t] ?? t;
    let row = this.find(key.pk, key.sk);
    if (!row) this.rows.push((row = { pk: key.pk, sk: key.sk }));
    const [setPart, removePart] = String(input.UpdateExpression).split(' REMOVE ');
    assert.ok(setPart.startsWith('SET '));
    for (const assignment of setPart.slice(4).split(/,\s*/)) {
      let m: RegExpExecArray | null;
      if ((m = /^(#?\w+) = (#?\w+) \+ (:\w+)$/.exec(assignment))) {
        assert.equal(m[1], m[2]);
        row[name(m[1])] = Number(row[name(m[1])] ?? 0) + Number(values[m[3]]);
      } else if ((m = /^(#?\w+) = (:\w+)$/.exec(assignment))) {
        row[name(m[1])] = structuredClone(values[m[2]]);
      } else {
        throw new Error(`unexpected assignment ${assignment}`);
      }
    }
    for (const attr of removePart ? removePart.split(/,\s*/) : []) delete row[name(attr)];
  }
}

/** writeWithAudit: the items and the entry in one transaction (here: the items atomically, the entry recorded). */
class FakeStore {
  entries: AuditEntry[] = [];
  fail: string | undefined;
  readonly db: FakeDb;
  constructor(db: FakeDb) {
    this.db = db;
  }
  async writeWithAudit(items: readonly TransactItem[], entry: AuditEntry) {
    if (this.fail) throw awsError(this.fail);
    for (const item of items) {
      const input = Object.values(item as Item)[0] as Item;
      assert.equal(input.TableName, 'requests');
    }
    this.db.transact(items as Item[]);
    this.entries.push(structuredClone(entry));
    return { pk: 'AUDIT#2026-12', sk: 'x' };
  }
}

// ------------------------------------------------------------ helpers

let db: FakeDb;
let store: FakeStore;
let clock: number;
let ids: number;
let logs: string[];
const original = { log: console.log, error: console.error };

beforeEach(() => {
  db = new FakeDb();
  store = new FakeStore(db);
  clock = NOW;
  ids = 0;
  logs = [];
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async () => {});
  console.log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
});

afterEach(() => {
  console.log = original.log;
  console.error = original.error;
  setUsageWriter(undefined);
  delete process.env.USAGE_TABLE;
});

function deps(): RequestsDeps {
  return {
    db: db.client,
    table: 'requests',
    store,
    clock: () => clock,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  };
}

interface CallOpts {
  sub?: string;
  permissions?: string[];
  features?: string;
  noPrincipal?: boolean;
}

const RESEARCHER_PERMS = ['authenticated', 'observer', 'researcher', 'requests:create'];
const ADMIN_PERMS = ['authenticated', 'admin', 'requests:moderate'];

async function call(routeKey: string, id?: string, body?: unknown, opts: CallOpts = {}) {
  const event = {
    routeKey,
    headers: {},
    pathParameters: id === undefined ? undefined : { id },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: opts.noPrincipal
      ? {}
      : {
          authorizer: {
            lambda: {
              sub: opts.sub ?? ME,
              username: 'ada',
              permissions: (opts.permissions ?? RESEARCHER_PERMS).join(' '),
              features: opts.features ?? 'requests',
            },
          },
        },
  } as unknown as APIGatewayProxyEventV2;
  const result = (await createHandler(deps)(event)) as { statusCode?: number; body?: string };
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item };
}

const asAdmin: CallOpts = { sub: ADMIN, permissions: ADMIN_PERMS };

/** A valid exoplanet-transit request with one window in the future (after NOW). */
function request(over: Item = {}): Item {
  return {
    title: 'WASP-12 b transit',
    scienceCase: 'exoplanet-transit',
    summary: 'Timing the transit of a hot Jupiter.',
    credit: { kind: 'acknowledgement' },
    delivery: {},
    observersWanted: 3,
    targets: [{ name: 'WASP-12', raDeg: 97.6366, decDeg: 29.6723, magMin: 11.5, magMax: 11.6, band: 'V' }],
    time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-21T01:00:00Z' }] },
    constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
    requirements: [{ key: 'timing', value: { minClass: 'pc-ntp', maxMs: 1000 }, strength: 'hard' }],
    ...over,
  };
}

async function created(body: Item = request(), opts?: CallOpts): Promise<string> {
  const r = await call('POST /api/requests', undefined, body, opts);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return String((r.body.request as Item).id);
}

async function published(body?: Item, opts?: CallOpts): Promise<string> {
  const id = await created(body, opts);
  assert.equal((await call('POST /api/requests/{id}/publish', id, undefined, opts)).status, 200);
  return id;
}

const meta = (id: string) => db.find(`REQ#${id}`, 'META')!;

function commit(id: string, observer: string, status = 'committed') {
  db.rows.push({ pk: `REQ#${id}`, sk: `COMMIT#${observer}`, observerSub: observer, committedAt: new Date(NOW).toISOString(), status });
}

const ALL_ROUTES = Object.keys(requestsRoutes(deps));
const ADMIN_ROUTES = ALL_ROUTES.filter((r) => r.includes('/api/admin/'));
const RESEARCHER_ROUTES = ALL_ROUTES.filter((r) => !r.includes('/api/admin/'));
const SOME_ID = '00000000-0000-4000-8000-000000000001';

// ------------------------------------------------------------ the gate

test('the routes are the ticket\'s, all behind the requests flag', () => {
  assert.deepEqual(ALL_ROUTES.sort(), [
    'DELETE /api/requests/{id}',
    'GET /api/admin/requests',
    'GET /api/requests/mine',
    'GET /api/requests/{id}',
    'POST /api/admin/requests/{id}/unpublish',
    'POST /api/requests',
    'POST /api/requests/{id}/cancel',
    'POST /api/requests/{id}/close',
    'POST /api/requests/{id}/publish',
    'PUT /api/requests/{id}',
  ]);
  const routes = requestsRoutes(deps);
  for (const key of ALL_ROUTES) assert.equal(routes[key].flag, 'requests', key);
  for (const key of RESEARCHER_ROUTES) assert.equal(routes[key].auth, 'requests:create', key);
  for (const key of ADMIN_ROUTES) {
    assert.equal(routes[key].auth, 'requests:moderate', key);
    assert.equal(routes[key].require, 'admin', key);
  }
});

test('with the flag off every route is 404, before any permission check or table access', async () => {
  await created();
  const before = db.calls.length;
  for (const key of ALL_ROUTES) {
    const r = await call(key, SOME_ID, request(), { features: 'observers', permissions: [...RESEARCHER_PERMS, ...ADMIN_PERMS] });
    assert.equal(r.status, 404, key);
    assert.equal(r.body.error, 'not_found', key);
  }
  assert.equal(db.calls.length, before);
});

test('without requests:create the researcher routes are 403; without requests:moderate (or admin) the admin routes are', async () => {
  for (const key of RESEARCHER_ROUTES) {
    assert.equal((await call(key, SOME_ID, request(), { permissions: ['authenticated', 'observer'] })).status, 403, key);
  }
  for (const key of ADMIN_ROUTES) {
    assert.equal((await call(key, SOME_ID, { reason: 'x' }, { permissions: RESEARCHER_PERMS })).status, 403, key);
    assert.equal((await call(key, SOME_ID, { reason: 'x' }, { permissions: ['authenticated', 'admin'] })).status, 403, key);
    assert.equal((await call(key, SOME_ID, { reason: 'x' }, { permissions: ['authenticated', 'requests:moderate'] })).status, 403, key);
  }
  assert.equal(db.calls.length, 0);
});

test('without an authorizer context every route is 500 and nothing is read', async () => {
  for (const key of ALL_ROUTES) assert.equal((await call(key, SOME_ID, request(), { noPrincipal: true })).status, 500, key);
  assert.equal(db.calls.length, 0);
});

// ------------------------------------------------------------ create, read, list

test('creating stores a validated draft owned by the caller', async () => {
  const r = await call('POST /api/requests', undefined, { ...request({ title: '  Spaced  ' }), id: 'mine', ownerSub: OTHER, status: 'published' });
  assert.equal(r.status, 201);
  const view = r.body.request as Item;
  assert.equal(view.status, 'draft');
  assert.equal(view.title, 'Spaced');
  assert.equal(view.priority, 'normal');
  assert.equal(view.version, 1);
  assert.match(String(view.id), /^[0-9a-f-]{36}$/);
  assert.equal(view.ownerSub, undefined, 'the owner view does not echo a sub');
  const row = meta(String(view.id));
  assert.equal(row.ownerSub, ME, 'the owner comes from the principal, never the body');
  assert.equal(row.status, 'draft');
  assert.equal(row.publishedAt, undefined, 'a draft is not in the by-status index');
  assert.equal((row.data as Item).title, 'Spaced');
  assert.equal((row.data as Item).id, undefined, 'server fields in the body are ignored');
  assert.equal(row.createdAt, new Date(NOW).toISOString());
});

test('an invalid request is 400 with every field error, and nothing is stored', async () => {
  const r = await call('POST /api/requests', undefined, request({ title: '', targets: [], observersWanted: 0 }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'invalid');
  assert.deepEqual(Object.keys(r.body.fields as Item).sort(), ['observersWanted', 'targets', 'title']);
  assert.equal(db.rows.length, 0);
});

test('a full-size request (above the default 8 KiB body) is accepted; one above the route limit is 413', async () => {
  const targets = Array.from({ length: 50 }, (_, i) => ({ name: `Star ${i}`, raDeg: i, decDeg: 10, notes: 'n'.repeat(300) }));
  const big = request({ targets });
  assert.ok(JSON.stringify(big).length > 8192);
  assert.equal((await call('POST /api/requests', undefined, big)).status, 201);
  const huge = request({ summary: 'x'.repeat(REQUESTS_LIMITS.bodyChars) });
  const r = await call('POST /api/requests', undefined, huge);
  assert.equal(r.status, 413);
});

test('GET /api/requests/mine lists only the caller\'s requests, newest change first, with the active count', async () => {
  const a = await created(request({ title: 'First' }));
  clock += 1000;
  const b = await published(request({ title: 'Second' }));
  clock += 1000;
  await created(request({ title: 'Theirs' }), { sub: OTHER });
  const r = await call('GET /api/requests/mine');
  assert.equal(r.status, 200);
  const list = r.body.requests as Item[];
  assert.deepEqual(list.map((x) => x.id), [b, a]);
  assert.deepEqual(list.map((x) => x.status), ['published', 'draft']);
  assert.equal(r.body.active, 2);
  assert.deepEqual(r.body.limits, { active: REQUESTS_LIMITS.active });
});

test('another researcher gets 404 for every per-request route, and nothing changes', async () => {
  const id = await published();
  const before = JSON.stringify(db.rows);
  for (const key of RESEARCHER_ROUTES.filter((k) => k.includes('{id}'))) {
    const r = await call(key, id, request({ title: 'Hijacked' }), { sub: OTHER });
    assert.equal(r.status, 404, key);
    assert.equal(r.body.error, 'not_found', key);
  }
  assert.equal(JSON.stringify(db.rows), before);
  // Exactly as for a request that does not exist, or a malformed id (which is never looked up).
  assert.equal((await call('GET /api/requests/{id}', SOME_ID.replace('1', '9'))).status, 404);
  const reads = db.calls.length;
  assert.equal((await call('GET /api/requests/{id}', 'REQ#x')).status, 404);
  assert.equal(db.calls.length, reads);
});

test('the owner reads their request', async () => {
  const id = await created();
  const r = await call('GET /api/requests/{id}', id);
  assert.equal(r.status, 200);
  assert.equal((r.body.request as Item).id, id);
  assert.equal((r.body.request as Item).title, 'WASP-12 b transit');
});

// ------------------------------------------------------------ lifecycle

test('draft → published → closed, each stamped and versioned', async () => {
  const id = await created();
  clock += 60_000;
  const pub = await call('POST /api/requests/{id}/publish', id);
  assert.equal(pub.status, 200);
  assert.equal((pub.body.request as Item).status, 'published');
  assert.equal(meta(id).publishedAt, new Date(clock).toISOString());
  assert.equal(meta(id).version, 2);
  clock += 60_000;
  const closed = await call('POST /api/requests/{id}/close', id);
  assert.equal(closed.status, 200);
  assert.equal(meta(id).status, 'closed');
  assert.equal(meta(id).closedAt, new Date(clock).toISOString());
  assert.equal(meta(id).version, 3);
});

test('drafts and published requests can be cancelled', async () => {
  const draft = await created();
  const pub = await published();
  for (const id of [draft, pub]) {
    const r = await call('POST /api/requests/{id}/cancel', id);
    assert.equal(r.status, 200);
    assert.equal(meta(id).status, 'cancelled');
    assert.ok(meta(id).cancelledAt);
  }
});

test('transitions that the lifecycle does not allow are 409 wrong_status, and nothing changes', async () => {
  const draft = await created();
  const pub = await published();
  const closed = await published();
  await call('POST /api/requests/{id}/close', closed);
  const cancelled = await created();
  await call('POST /api/requests/{id}/cancel', cancelled);
  const before = JSON.stringify(db.rows);
  const refused: [string, string][] = [
    ['POST /api/requests/{id}/close', draft],
    ['POST /api/requests/{id}/publish', pub],
    ['DELETE /api/requests/{id}', pub],
    ['POST /api/requests/{id}/publish', closed],
    ['POST /api/requests/{id}/cancel', closed],
    ['PUT /api/requests/{id}', closed],
    ['DELETE /api/requests/{id}', closed],
    ['POST /api/requests/{id}/publish', cancelled],
    ['POST /api/requests/{id}/close', cancelled],
    ['PUT /api/requests/{id}', cancelled],
  ];
  for (const [key, id] of refused) {
    const r = await call(key, id, request());
    assert.equal(r.status, 409, `${key} on ${meta(id).status}`);
    assert.equal(r.body.error, 'wrong_status');
    assert.equal(r.body.status, meta(id).status);
  }
  assert.equal(JSON.stringify(db.rows), before);
});

test('deleting a draft removes it and any commitments under it; other requests stay', async () => {
  const id = await created();
  const keep = await created();
  commit(id, OBSERVER);
  commit(keep, OBSERVER);
  const r = await call('DELETE /api/requests/{id}', id);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { deleted: true });
  assert.equal(db.rows.filter((x) => x.pk === `REQ#${id}`).length, 0);
  assert.equal(db.rows.filter((x) => x.pk === `REQ#${keep}`).length, 2);
});

test('publishing a request whose time has passed is refused', async () => {
  const id = await created(request({ time: { mode: 'windows', windows: [{ startUtc: '2026-12-01T21:00:00Z', endUtc: '2026-12-02T01:00:00Z' }] } }));
  const r = await call('POST /api/requests/{id}/publish', id);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'past');
  assert.equal(meta(id).status, 'draft');
});

test('a concurrent change (stale version) is 409 conflict', async () => {
  const id = await created();
  const stale = await call('PUT /api/requests/{id}', id, { ...request({ title: 'New' }), version: 7 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'conflict');
  const ok = await call('PUT /api/requests/{id}', id, { ...request({ title: 'New' }), version: 1 });
  assert.equal(ok.status, 200);
  assert.equal(meta(id).version, 2);
});

// ------------------------------------------------------------ edits and re-checks

test('drafts are edited freely, without confirmation or re-checks', async () => {
  const id = await created();
  commit(id, OBSERVER);
  const r = await call('PUT /api/requests/{id}', id, request({ targets: [{ name: 'Other star', raDeg: 10, decDeg: 20 }] }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.changed, []);
  assert.equal(r.body.recheck, 0);
  assert.equal((meta(id).data as Item as { targets: Item[] }).targets[0].name, 'Other star');
  assert.equal(db.find(`REQ#${id}`, `COMMIT#${OBSERVER}`)!.status, 'committed');
});

test('changing a published request\'s targets, time or requirements needs confirm: true', async () => {
  const id = await published();
  commit(id, OBSERVER);
  const changes: [string, Item][] = [
    ['targets', { targets: [{ name: 'Other star', raDeg: 10, decDeg: 20 }] }],
    ['time', { time: { mode: 'windows', windows: [{ startUtc: '2026-12-22T21:00:00Z', endUtc: '2026-12-23T01:00:00Z' }] } }],
    ['requirements', { requirements: [{ key: 'timing', value: { minClass: 'pc-gps-pps', maxMs: 10 }, strength: 'hard' }] }],
    ['constraints', { constraints: { minAltitudeDeg: 40, darkness: 'astronomical' } }],
  ];
  const before = JSON.stringify(db.rows);
  for (const [field, over] of changes) {
    const r = await call('PUT /api/requests/{id}', id, request(over));
    assert.equal(r.status, 409, field);
    assert.equal(r.body.error, 'confirm_required');
    assert.deepEqual(r.body.changed, [field]);
    // confirm must be exactly true.
    assert.equal((await call('PUT /api/requests/{id}', id, { ...request(over), confirm: 'yes' })).status, 409);
  }
  assert.equal(JSON.stringify(db.rows), before, 'nothing written without confirmation');
});

test('a confirmed change marks committed commitments needs-recheck, and leaves withdrawn ones alone', async () => {
  const id = await published();
  commit(id, OBSERVER);
  commit(id, OTHER, 'withdrawn');
  clock += 60_000;
  const r = await call('PUT /api/requests/{id}', id, { ...request({ targets: [{ name: 'Other star', raDeg: 10, decDeg: 20 }] }), confirm: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.changed, ['targets']);
  assert.equal(r.body.recheck, 1);
  assert.equal(meta(id).status, 'published', 'still published');
  assert.equal(meta(id).changedAt, new Date(clock).toISOString());
  assert.equal((r.body.request as Item).changedAt, new Date(clock).toISOString());
  const mine = db.find(`REQ#${id}`, `COMMIT#${OBSERVER}`)!;
  assert.equal(mine.status, 'needs-recheck');
  assert.equal(mine.recheckSince, new Date(clock).toISOString());
  assert.equal(db.find(`REQ#${id}`, `COMMIT#${OTHER}`)!.status, 'withdrawn');
});

test('changing only a published request\'s text needs no confirmation and marks nothing', async () => {
  const id = await published();
  commit(id, OBSERVER);
  const r = await call('PUT /api/requests/{id}', id, request({ title: 'Better title', summary: 'Clearer.' }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.changed, []);
  assert.equal(r.body.recheck, 0);
  assert.equal(meta(id).changedAt, undefined);
  assert.equal(db.find(`REQ#${id}`, `COMMIT#${OBSERVER}`)!.status, 'committed');
});

// ------------------------------------------------------------ the limit

test('at most 20 active (draft and published) requests per researcher', async () => {
  for (let i = 0; i < REQUESTS_LIMITS.active; i++) await (i % 2 ? published() : created());
  const r = await call('POST /api/requests', undefined, request());
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'limit');
  // Others are not affected.
  await created(request(), { sub: OTHER });
  // Closing, cancelling or deleting one frees a place.
  const mine = (await call('GET /api/requests/mine')).body.requests as Item[];
  const pub = mine.find((x) => x.status === 'published')!;
  await call('POST /api/requests/{id}/close', String(pub.id));
  await created();
  assert.equal((await call('POST /api/requests', undefined, request())).status, 409);
});

test('expired requests do not count toward the limit', async () => {
  for (let i = 0; i < REQUESTS_LIMITS.active; i++) await published();
  assert.equal((await call('POST /api/requests', undefined, request())).status, 409);
  clock = Date.parse('2026-12-22T00:00:00Z'); // every window has passed
  assert.equal((await call('POST /api/requests', undefined, request({ time: { mode: 'asap', withinHours: 24, untilUtc: '2026-12-30T00:00:00Z' } }))).status, 201);
});

// ------------------------------------------------------------ expiry

test('a published request whose time has passed reads as expired, and is stored so', async () => {
  const id = await published();
  clock = Date.parse('2026-12-21T01:00:00Z'); // the window's end
  const r = await call('GET /api/requests/{id}', id);
  assert.equal(r.status, 200);
  assert.equal((r.body.request as Item).status, 'expired');
  assert.equal(meta(id).status, 'expired');
  assert.equal(meta(id).expiredAt, new Date(clock).toISOString());
  // Terminal: it can't be closed, published or edited any more.
  assert.equal((await call('POST /api/requests/{id}/close', id)).body.error, 'wrong_status');
  assert.equal((await call('PUT /api/requests/{id}', id, request())).body.error, 'wrong_status');
});

test('drafts never expire; the list marks expired published requests', async () => {
  const draft = await created();
  const pub = await published();
  const campaign = await published(
    request({ time: { mode: 'campaign', startDate: '2026-12-10', endDate: '2026-12-30', cadence: { kind: 'nightly' }, minNights: 2 } }),
  );
  clock = Date.parse('2026-12-22T00:00:00Z');
  const list = (await call('GET /api/requests/mine')).body.requests as Item[];
  const status = Object.fromEntries(list.map((x) => [x.id, x.status]));
  assert.deepEqual(status, { [draft]: 'draft', [pub]: 'expired', [campaign]: 'published' });
  assert.equal(meta(pub).status, 'expired');
  // The campaign's last night starts on its end date.
  clock = Date.parse('2026-12-30T23:00:00Z');
  assert.equal(((await call('GET /api/requests/{id}', campaign)).body.request as Item).status, 'published');
  clock = Date.parse('2026-12-31T00:00:00Z');
  assert.equal(((await call('GET /api/requests/{id}', campaign)).body.request as Item).status, 'expired');
});

test('an asap request expires at its deadline', async () => {
  const id = await published(request({ time: { mode: 'asap', withinHours: 24, untilUtc: '2026-12-12T00:00:00Z' } }));
  clock = Date.parse('2026-12-11T23:59:00Z');
  assert.equal(((await call('GET /api/requests/{id}', id)).body.request as Item).status, 'published');
  clock = Date.parse('2026-12-12T00:00:00Z');
  assert.equal(((await call('GET /api/requests/{id}', id)).body.request as Item).status, 'expired');
});

test('the daily sweep expires exactly the published requests whose time has passed', async () => {
  const soon = await published();
  const later = await published(request({ time: { mode: 'windows', windows: [{ startUtc: '2027-01-20T21:00:00Z', endUtc: '2027-01-21T01:00:00Z' }] } }));
  const draft = await created();
  const theirs = await published(request(), { sub: OTHER });
  clock = Date.parse('2026-12-22T00:00:00Z');
  const result = await sweepExpired(deps());
  assert.deepEqual(result, { checked: 3, expired: 2 });
  assert.equal(meta(soon).status, 'expired');
  assert.equal(meta(theirs).status, 'expired');
  assert.equal(meta(later).status, 'published');
  assert.equal(meta(draft).status, 'draft');
  // A second run finds nothing more to do.
  assert.deepEqual(await sweepExpired(deps()), { checked: 1, expired: 0 });
  assert.ok(logs.some((l) => l.includes('"requests-expiry-sweep"')));
});

test('the scheduled event runs the sweep; an HTTP event never does', async () => {
  const id = await published();
  clock = Date.parse('2026-12-22T00:00:00Z');
  const scheduled = { source: 'aws.events', 'detail-type': 'Scheduled Event', detail: {}, resources: ['arn:aws:events:x:000000000000:rule/r'] };
  assert.equal(isScheduledEvent(scheduled), true);
  assert.equal(isScheduledEvent({ ...scheduled, routeKey: 'GET /api/requests/mine' }), false);
  assert.equal(isScheduledEvent({ source: 'aws.events', 'detail-type': 'Something' }), false);
  assert.equal(isScheduledEvent(null), false);
  const out = (await createHandler(deps)(scheduled)) as SweepResult;
  assert.deepEqual(out, { checked: 1, expired: 1 });
  assert.equal(meta(id).status, 'expired');
});

test('a request changed meanwhile is not expired over the change', async () => {
  const id = await published();
  clock = Date.parse('2026-12-22T00:00:00Z');
  // Closed between the index read and the expiry write.
  const original = db.send.bind(db);
  let once = true;
  db.send = async (cmd: unknown) => {
    if (once && cmd instanceof UpdateCommand) {
      once = false;
      const row = meta(id);
      row.status = 'closed';
    }
    return original(cmd);
  };
  assert.deepEqual(await sweepExpired(deps()), { checked: 1, expired: 0 });
  assert.equal(meta(id).status, 'closed');
});

// ------------------------------------------------------------ moderation

test('the admin list shows published requests and those published in the last 30 days, with their owner', async () => {
  clock = NOW - 40 * DAY;
  const old = await published(request({ time: { mode: 'asap', withinHours: 24, untilUtc: '2026-11-20T00:00:00Z' } }));
  await call('POST /api/requests/{id}/close', old);
  clock = NOW - 5 * DAY;
  const recentClosed = await published();
  await call('POST /api/requests/{id}/close', recentClosed);
  clock = NOW;
  const live = await published(request(), { sub: OTHER });
  const draft = await created();
  const r = await call('GET /api/admin/requests', undefined, undefined, asAdmin);
  assert.equal(r.status, 200);
  const list = r.body.requests as Item[];
  assert.deepEqual(list.map((x) => x.id), [live, recentClosed]);
  assert.deepEqual(list.map((x) => x.ownerSub), [OTHER, ME]);
  assert.ok(!list.some((x) => x.id === draft || x.id === old));
  assert.equal(r.body.recentDays, 30);
});

test('unpublishing needs a reason', async () => {
  const id = await published();
  for (const body of [{}, { reason: '   ' }, { reason: 'x'.repeat(REQUESTS_LIMITS.reason + 1) }, { reason: 'bad\u0001' }, { reason: 7 }]) {
    const r = await call('POST /api/admin/requests/{id}/unpublish', id, body, asAdmin);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok((r.body.fields as Item).reason);
  }
  assert.equal(meta(id).status, 'published');
  assert.equal(store.entries.length, 0);
});

test('unpublishing returns the request to draft with the reason the researcher sees, audited in the same write', async () => {
  const id = await published();
  clock += 60_000;
  const r = await call('POST /api/admin/requests/{id}/unpublish', id, { reason: '  Not a science request.  ' }, asAdmin);
  assert.equal(r.status, 200);
  assert.equal(meta(id).status, 'draft');
  assert.deepEqual(meta(id).moderation, { reason: 'Not a science request.', at: new Date(clock).toISOString() });
  assert.ok(!JSON.stringify(meta(id)).includes(ADMIN), "the admin's sub is only in the audit entry");
  assert.deepEqual(store.entries, [
    {
      actorSub: ADMIN,
      action: 'request.unpublish',
      target: `REQ#${id}`,
      targetSub: ME,
      before: { status: 'published' },
      after: { status: 'draft', reason: 'Not a science request.' },
    },
  ]);
  // The researcher sees the reason, and publishing again settles it.
  const view = (await call('GET /api/requests/{id}', id)).body.request as Item;
  assert.equal(view.status, 'draft');
  assert.deepEqual(view.moderation, { reason: 'Not a science request.', at: new Date(clock).toISOString() });
  assert.equal((await call('POST /api/requests/{id}/publish', id)).status, 200);
  assert.equal(meta(id).moderation, undefined);
});

test('only published requests can be unpublished; an unknown or malformed id is 404', async () => {
  const draft = await created();
  const r = await call('POST /api/admin/requests/{id}/unpublish', draft, { reason: 'x' }, asAdmin);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'wrong_status');
  assert.equal((await call('POST /api/admin/requests/{id}/unpublish', SOME_ID.replace('1', '9'), { reason: 'x' }, asAdmin)).status, 404);
  assert.equal((await call('POST /api/admin/requests/{id}/unpublish', 'nope', { reason: 'x' }, asAdmin)).status, 404);
  assert.equal(store.entries.length, 0);
});

test('if the audited write fails, nothing changes', async () => {
  const id = await published();
  store.fail = 'TransactionCanceledException';
  const r = await call('POST /api/admin/requests/{id}/unpublish', id, { reason: 'Spam' }, asAdmin);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'conflict');
  assert.equal(meta(id).status, 'published');
  store.fail = 'ServiceUnavailable';
  assert.equal((await call('POST /api/admin/requests/{id}/unpublish', id, { reason: 'Spam' }, asAdmin)).status, 500);
  assert.equal(meta(id).status, 'published');
  assert.equal(store.entries.length, 0);
});

test('a request changed between the read and the audited write is not unpublished', async () => {
  const id = await published();
  const original = store.writeWithAudit.bind(store);
  store.writeWithAudit = async (items, entry) => {
    meta(id).version = 99; // someone else's write landed first
    return original(items, entry);
  };
  const r = await call('POST /api/admin/requests/{id}/unpublish', id, { reason: 'Spam' }, asAdmin);
  assert.equal(r.status, 409);
  assert.equal(meta(id).status, 'published');
});
