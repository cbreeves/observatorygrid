// SPDX-License-Identifier: Apache-2.0
// The requests API (docs/design/science-requests.md §3.6, §9): researcher lifecycle, owner-only access, the flag,
// the active limit, re-check marking, expiry on read and in the sweep, and moderation with its audit entry.
// Against an in-memory RequestsTable and a fake audit store (no AWS).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DATA_KEY, FakeDb, FakeKms, FakeStore, type Item } from './requests-fakes.ts';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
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

const ME = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OTHER = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const ADMIN = '5e5e5e5e-eeee-4fff-8aaa-333333333333';
const OBSERVER = '7d7d7d7d-bbbb-4ccc-8ddd-444444444444';
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const DAY = 86_400_000;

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
    equipmentTable: 'equipment',
    profileTable: 'profiles',
    applicationsTable: 'applications',
    kms: new FakeKms(),
    dataKeyId: DATA_KEY,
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
const ROUTE_TABLE = requestsRoutes(deps);
/** The researcher routes (T-063, and the owner's commitments view of T-064): requests:create. */
const RESEARCHER_ROUTES = ALL_ROUTES.filter((r) => ROUTE_TABLE[r].auth === 'requests:create');
/** Search, commitments and researcher details (T-064, request-observers.test.ts): observer. */
const OBSERVER_ROUTES = ALL_ROUTES.filter((r) => ROUTE_TABLE[r].auth === 'observer');
/** GET /api/requests/{id} serves the owner and observers alike; getOne decides. */
const SHARED_ROUTE = 'GET /api/requests/{id}';
const SOME_ID = '00000000-0000-4000-8000-000000000001';

// ------------------------------------------------------------ the gate

test('the routes are the ticket\'s, all behind the requests flag', () => {
  assert.deepEqual(ALL_ROUTES.sort(), [
    'DELETE /api/requests/{id}',
    'GET /api/admin/requests',
    'GET /api/requests/committed',
    'GET /api/requests/mine',
    'GET /api/requests/search',
    'GET /api/requests/{id}',
    'GET /api/requests/{id}/commitments',
    'GET /api/requests/{id}/researcher',
    'POST /api/admin/requests/{id}/unpublish',
    'POST /api/requests',
    'POST /api/requests/{id}/cancel',
    'POST /api/requests/{id}/close',
    'POST /api/requests/{id}/commitments',
    'POST /api/requests/{id}/commitments/withdraw',
    'POST /api/requests/{id}/publish',
    'PUT /api/requests/{id}',
    'PUT /api/requests/{id}/commitments',
  ]);
  const routes = requestsRoutes(deps);
  for (const key of ALL_ROUTES) assert.equal(routes[key].flag, 'requests', key);
  assert.deepEqual(RESEARCHER_ROUTES.sort(), [
    'DELETE /api/requests/{id}', 'GET /api/requests/mine', 'GET /api/requests/{id}/commitments', 'POST /api/requests',
    'POST /api/requests/{id}/cancel', 'POST /api/requests/{id}/close', 'POST /api/requests/{id}/publish', 'PUT /api/requests/{id}',
  ]);
  assert.deepEqual(OBSERVER_ROUTES.sort(), [
    'GET /api/requests/committed', 'GET /api/requests/search', 'GET /api/requests/{id}/researcher', 'POST /api/requests/{id}/commitments',
    'POST /api/requests/{id}/commitments/withdraw', 'PUT /api/requests/{id}/commitments',
  ]);
  assert.equal(routes[SHARED_ROUTE].auth, 'authenticated');
  assert.equal(RESEARCHER_ROUTES.length + OBSERVER_ROUTES.length + ADMIN_ROUTES.length + 1, ALL_ROUTES.length);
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
  // The shared route: neither the owner's permission nor observer (an admin, excluded from observer) is 403.
  assert.equal((await call(SHARED_ROUTE, SOME_ID, undefined, { sub: ADMIN, permissions: ADMIN_PERMS })).status, 403);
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
  // GET /api/requests/{id}: a researcher who isn't an observer gets 404 too. One who is (observer is a default grant)
  // gets the observer view instead (request-observers.test.ts), never the owner's.
  assert.equal((await call(SHARED_ROUTE, id, undefined, { sub: OTHER, permissions: ['authenticated', 'researcher', 'requests:create'] })).status, 404);
  const seen = await call(SHARED_ROUTE, id, undefined, { sub: OTHER });
  assert.equal(seen.status, 200);
  assert.equal((seen.body.request as Item).version, undefined, 'not the owner view');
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
  // A commitment waiting for a re-check (T-132) goes too, with what changed.
  Object.assign(db.find(`REQ#${id}`, `COMMIT#${OBSERVER}`)!, { status: 'needs-recheck', recheckSince: new Date(NOW).toISOString(), recheckChanges: [{ field: 'time', change: 'changed' }] });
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

test('a re-check keeps what changed on the commitment, with the old and new values (T-132)', async () => {
  const id = await published();
  commit(id, OBSERVER);
  commit(id, OTHER, 'withdrawn');
  const edit = request({
    constraints: { minAltitudeDeg: 40, darkness: 'nautical' },
    requirements: [
      { key: 'timing', value: { minClass: 'pc-gps-pps', maxMs: 10 }, strength: 'hard' },
      { key: 'apertureMin', value: { mm: 150 }, strength: 'preferred' },
    ],
  });
  const r = await call('PUT /api/requests/{id}', id, { ...edit, confirm: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.changed, ['constraints', 'requirements']);
  assert.deepEqual(db.find(`REQ#${id}`, `COMMIT#${OBSERVER}`)!.recheckChanges, [
    { field: 'constraints', key: 'minAltitudeDeg', change: 'changed', before: 30, after: 40 },
    {
      field: 'requirements', key: 'timing', change: 'changed',
      before: { value: { minClass: 'pc-ntp', maxMs: 1000 }, strength: 'hard' }, after: { value: { minClass: 'pc-gps-pps', maxMs: 10 }, strength: 'hard' },
    },
    { field: 'requirements', key: 'apertureMin', change: 'added', after: { value: { mm: 150 }, strength: 'preferred' } },
  ]);
  assert.equal(db.find(`REQ#${id}`, `COMMIT#${OTHER}`)!.recheckChanges, undefined, 'a withdrawn commitment gets none');
});

test('a second change before the re-check is merged into the list, keeping recheckSince (T-132)', async () => {
  const id = await published();
  commit(id, OBSERVER);
  const first = new Date(clock).toISOString();
  await call('PUT /api/requests/{id}', id, { ...request({ constraints: { minAltitudeDeg: 40, darkness: 'nautical' } }), confirm: true });
  clock += 60_000;
  const r = await call('PUT /api/requests/{id}', id, {
    ...request({ constraints: { minAltitudeDeg: 30, darkness: 'astronomical' }, targets: [{ name: 'Other star', raDeg: 10, decDeg: 20 }] }),
    confirm: true,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.recheck, 0, 'already asked to re-check');
  const mine = db.find(`REQ#${id}`, `COMMIT#${OBSERVER}`)!;
  assert.equal(mine.status, 'needs-recheck');
  assert.equal(mine.recheckSince, first);
  const changes = mine.recheckChanges as Item[];
  // The altitude went back to what was committed to: it drops out. Darkness and the targets changed since.
  assert.deepEqual(changes.map((c) => `${c.field}/${c.key ?? ''}/${c.change}`), [
    'targets/WASP-12/removed', 'targets/Other star/added', 'constraints/darkness/changed',
  ]);
  assert.deepEqual(changes[2], { field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'astronomical' });
});

test('a large changed value is listed without values (T-132)', async () => {
  const id = await published();
  commit(id, OBSERVER);
  const windows = Array.from({ length: 20 }, (_, i) => ({ startUtc: `2026-12-${String(i + 1).padStart(2, '0')}T21:00:00Z`, endUtc: `2026-12-${String(i + 1).padStart(2, '0')}T23:00:00Z` }));
  const r = await call('PUT /api/requests/{id}', id, { ...request({ time: { mode: 'windows', windows } }), confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [change] = db.find(`REQ#${id}`, `COMMIT#${OBSERVER}`)!.recheckChanges as Item[];
  assert.equal(change.field, 'time');
  assert.equal(change.change, 'changed');
  assert.ok('before' in change, 'the old single window is small');
  assert.ok(!('after' in change), 'twenty windows are not kept');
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

// ------------------------------------------------------------ names and counts (T-131)

test('the admin list gives each owner\'s display name (one profile read per owner) and the commitments held', async () => {
  db.other.profiles!.push({ sub: ME, givenName: 'Ada', familyName: 'Lovelace' });
  const a = await published();
  const b = await published(request(), { sub: OTHER });
  commit(a, OBSERVER);
  commit(a, ADMIN, 'needs-recheck');
  commit(a, OTHER, 'withdrawn');
  const r = await call('GET /api/admin/requests', undefined, undefined, asAdmin);
  assert.equal(r.status, 200);
  const byId = new Map((r.body.requests as Item[]).map((x) => [x.id, x]));
  assert.equal(byId.get(a)!.ownerName, 'Ada Lovelace');
  assert.equal(byId.get(a)!.commitments, 2, 'withdrawn ones do not count');
  assert.equal(byId.get(b)!.ownerName, undefined, 'no profile name: omitted');
  assert.equal(byId.get(b)!.commitments, 0);
  assert.deepEqual(db.calls.filter((c) => c.input.TableName === 'profiles').map((c) => (c.input.Key as Item).sub).sort(), [ME, OTHER].sort());
});

test('GET /api/requests/mine carries the commitment count of each request, drafts 0, and only the caller\'s', async () => {
  const pub = await published();
  const draft = await created();
  const theirs = await published(request(), { sub: OTHER });
  commit(pub, OBSERVER);
  commit(pub, ADMIN);
  commit(pub, OTHER, 'withdrawn');
  commit(theirs, OBSERVER);
  const list = (await call('GET /api/requests/mine')).body.requests as Item[];
  assert.equal(list.find((x) => x.id === pub)!.commitments, 2);
  assert.equal(list.find((x) => x.id === draft)!.commitments, 0);
  assert.ok(!list.some((x) => x.id === theirs));
});
