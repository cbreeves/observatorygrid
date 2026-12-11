// SPDX-License-Identifier: Apache-2.0
// Comparison stars wired into the requests API (T-128; docs/design/photometry.md §2 decision 3, lib/comparison-stars.ts):
// fetched on publish and on an edit while published, refreshed and retried by the daily sweep, within their time
// budgets, and never failing the publish, edit or sweep. Against the in-memory RequestsTable and a stubbed VSP
// (no network, no AWS).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { DATA_KEY, FakeDb, FakeKms, FakeStore, awsError, type Item } from './requests-fakes.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { COMPARISON_LIMITS, compSk, VSP_ORIGIN, type Fetcher } from '../src/lib/comparison-stars.ts';
import { createHandler, sweepExpired, type RequestsDeps } from '../src/handlers/requests.ts';

const ME = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const DAY = 86_400_000;
const PERMS = ['authenticated', 'observer', 'researcher', 'requests:create'];

const VSP_BODY = {
  chartid: 'X12345ABC',
  photometry: [{ auid: '000-BBB-001', ra: '06:30:30.00', dec: '+29:40:00.0', label: '115', bands: [{ band: 'V', mag: 11.5, error: 0.02 }] }],
};

let db: FakeDb;
let clock: number;
let ids: number;
let logs: string[];
let calls: string[];
/** The stubbed VSP: answers each call; tests replace it to fail or to take time. */
let answer: (url: string) => Promise<Response>;
let withFetcher: boolean;
const original = { log: console.log, error: console.error };

const ok = async () => new Response(JSON.stringify(VSP_BODY), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  db = new FakeDb();
  clock = NOW;
  ids = 0;
  logs = [];
  calls = [];
  answer = ok;
  withFetcher = true;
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

const fetcher: Fetcher = async (url) => {
  calls.push(url);
  return answer(url);
};

function deps(): RequestsDeps {
  return {
    db: db.client,
    table: 'requests',
    store: new FakeStore(db),
    clock: () => clock,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    equipmentTable: 'equipment',
    profileTable: 'profiles',
    applicationsTable: 'applications',
    kms: new FakeKms(),
    dataKeyId: DATA_KEY,
    ...(withFetcher ? { fetcher } : {}),
  };
}

async function call(routeKey: string, id?: string, body?: unknown) {
  const event = {
    routeKey,
    headers: {},
    pathParameters: id === undefined ? undefined : { id },
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { lambda: { sub: ME, username: 'ada', permissions: PERMS.join(' '), features: 'requests' } } },
  } as unknown as APIGatewayProxyEventV2;
  const result = (await createHandler(deps)(event)) as { statusCode?: number; body?: string };
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item };
}

const T1 = { name: 'WASP-12', raDeg: 97.6366, decDeg: 29.6723, magMin: 11.5, magMax: 11.6, band: 'V' };
const T2 = { name: 'WASP-33', raDeg: 36.7127, decDeg: 37.5503, magMin: 8.1, magMax: 8.2, band: 'V' };

function request(over: Item = {}): Item {
  return {
    title: 'WASP-12 b transit',
    scienceCase: 'exoplanet-transit',
    summary: 'Timing the transit of a hot Jupiter.',
    credit: { kind: 'acknowledgement' },
    delivery: {},
    observersWanted: 3,
    targets: [T1, T2],
    time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-21T01:00:00Z' }] },
    constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
    requirements: [{ key: 'timing', value: { minClass: 'pc-ntp', maxMs: 1000 }, strength: 'hard' }],
    ...over,
  };
}

async function created(body: Item = request()): Promise<string> {
  const r = await call('POST /api/requests', undefined, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return String((r.body.request as Item).id);
}

async function published(body?: Item): Promise<string> {
  const id = await created(body);
  const r = await call('POST /api/requests/{id}/publish', id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return id;
}

const comps = (id: string) =>
  db.rows.filter((r) => r.pk === `REQ#${id}` && String(r.sk).startsWith('COMP#')).sort((a, b) => String(a.sk).localeCompare(String(b.sk)));
const comp = (id: string, i: number) => db.find(`REQ#${id}`, compSk(i));
const raOf = (url: string) => new URL(url).searchParams.get('ra');

// ------------------------------------------------------------ publish

test('publishing fetches each target\'s comparison stars from VSP and stores them as COMP# items', async () => {
  const id = await published();
  assert.equal(calls.length, 2);
  for (const url of calls) assert.ok(url.startsWith(`${VSP_ORIGIN}/vsp/api/chart/?`), url);
  assert.deepEqual(calls.map(raOf), [T1.raDeg.toFixed(5), T2.raDeg.toFixed(5)]);
  const items = comps(id);
  assert.deepEqual(items.map((c) => c.sk), ['COMP#00', 'COMP#01']);
  assert.equal(items[0].state, 'ok');
  assert.equal(items[0].chartId, 'X12345ABC');
  assert.deepEqual(items[0].target, { raDeg: T1.raDeg, decDeg: T1.decDeg });
  assert.equal((items[0].stars as unknown[]).length, 1);
});

test('a draft and a request without photometry get no comparison stars', async () => {
  const draft = await created();
  await call('PUT /api/requests/{id}', draft, request({ targets: [T2] }));
  assert.equal(calls.length, 0);
  assert.equal(comps(draft).length, 0);
  const imaging = await published(request({ scienceCase: 'deep-imaging', requirements: [] }));
  assert.equal(calls.length, 0);
  assert.equal(comps(imaging).length, 0);
});

test('without a fetcher nothing is fetched (and nothing breaks)', async () => {
  withFetcher = false;
  const id = await published();
  assert.equal(calls.length, 0);
  assert.equal(comps(id).length, 0);
  assert.equal(db.find(`REQ#${id}`, 'META')!.status, 'published');
});

test('a VSP failure never blocks publishing: the target is stored as failed for the sweep', async () => {
  answer = async () => {
    throw awsError('TypeError');
  };
  const id = await published();
  assert.equal(db.find(`REQ#${id}`, 'META')!.status, 'published');
  assert.deepEqual(comps(id).map((c) => [c.state, c.attempts]), [['failed', 1], ['failed', 1]]);
  // Only the failure's kind is logged: no URL, position, request or owner.
  const line = logs.find((l) => l.includes('comparison-fetch-failed'))!;
  assert.ok(line && !line.includes(id) && !line.includes(ME) && !line.includes('97.6'), line);
});

test('a DynamoDB error while storing comparison stars never fails the publish', async () => {
  const id = await created();
  const send = db.send.bind(db);
  db.send = async (cmd: unknown) => {
    if (cmd instanceof PutCommand && String((cmd.input.Item as Item).sk).startsWith('COMP#')) throw awsError('ProvisionedThroughputExceededException');
    return send(cmd);
  };
  const r = await call('POST /api/requests/{id}/publish', id);
  assert.equal(r.status, 200);
  assert.equal(db.find(`REQ#${id}`, 'META')!.status, 'published');
  assert.ok(logs.some((l) => l.includes('"comparison-refresh-failed"') && l.includes('ProvisionedThroughputExceededException')));
});

test('publishing spends at most the request budget fetching; the rest is deferred to the sweep', async () => {
  // Each VSP call takes 3 s: the first fits in the 5 s budget, the second would not start with < 0.5 s left.
  answer = async () => {
    clock += 3_000;
    return ok();
  };
  const three = request({ targets: [T1, T2, { ...T1, name: 'Third', raDeg: 120 }] });
  const id = await published(three);
  assert.ok(calls.length >= 1 && calls.length < 3, String(calls.length));
  assert.equal(comps(id).length, calls.length);
  // The second call's timeout is bounded by what is left of the budget.
  assert.ok(clock - NOW <= COMPARISON_LIMITS.requestBudgetMs + 3_000);
});

// ------------------------------------------------------------ edit

test('editing a published request: a moved target is fetched again, a removed one loses its stars', async () => {
  const id = await published();
  calls = [];
  const moved = { ...T1, raDeg: 98.5 };
  const r = await call('PUT /api/requests/{id}', id, { ...request({ targets: [moved] }), confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(calls.map(raOf), [(98.5).toFixed(5)]);
  assert.deepEqual(comps(id).map((c) => c.sk), ['COMP#00']);
  assert.deepEqual(comp(id, 0)!.target, { raDeg: 98.5, decDeg: T1.decDeg });
});

test('an edit that leaves the targets alone fetches nothing again', async () => {
  const id = await published();
  calls = [];
  const r = await call('PUT /api/requests/{id}', id, request({ summary: 'A clearer summary.' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(calls.length, 0);
  assert.equal(comps(id).length, 2);
});

test('an edit to a science case without photometry removes the comparison stars', async () => {
  const id = await published();
  const r = await call('PUT /api/requests/{id}', id, { ...request({ scienceCase: 'deep-imaging', requirements: [] }), confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(comps(id).length, 0);
});

test('a VSP failure never blocks an edit', async () => {
  const id = await published();
  answer = async () => new Response('busy', { status: 503 });
  const r = await call('PUT /api/requests/{id}', id, { ...request({ targets: [{ ...T1, decDeg: 30 }, T2] }), confirm: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body.request as Item).version, 3);
  assert.equal(comp(id, 0)!.state, 'failed');
  assert.equal(comp(id, 1)!.state, 'ok');
});

// ------------------------------------------------------------ sweep

test('the sweep retries failures and fills in deferred targets of published requests', async () => {
  answer = async () => new Response('busy', { status: 503 });
  const id = await published();
  assert.deepEqual(comps(id).map((c) => c.state), ['failed', 'failed']);
  answer = ok;
  calls = [];
  clock += DAY;
  const result = await sweepExpired(deps());
  assert.deepEqual(result.comparisons, { fetched: 2, failed: 0, removed: 0, deferred: 0, skipped: 0 });
  assert.deepEqual(comps(id).map((c) => [c.state, c.attempts]), [['ok', 0], ['ok', 0]]);
  // Current sequences are left alone the next day.
  calls = [];
  clock += DAY;
  assert.deepEqual((await sweepExpired(deps())).comparisons, { fetched: 0, failed: 0, removed: 0, deferred: 0, skipped: 0 });
  assert.equal(calls.length, 0);
});

test('the sweep stops retrying a target after the attempts limit', async () => {
  answer = async () => new Response('busy', { status: 503 });
  const id = await published(request({ targets: [T1] }));
  for (let day = 1; day <= COMPARISON_LIMITS.attemptsMax + 2; day++) {
    clock = NOW + day * 3_600_000;
    await sweepExpired(deps());
  }
  assert.equal(comp(id, 0)!.attempts, COMPARISON_LIMITS.attemptsMax);
  assert.equal(calls.length, COMPARISON_LIMITS.attemptsMax);
});

test('the sweep refreshes sequences older than refreshDays, and keeps a good one whose refresh fails', async () => {
  const id = await published(request({ time: { mode: 'windows', windows: [{ startUtc: '2027-02-20T21:00:00Z', endUtc: '2027-02-21T01:00:00Z' }] } }));
  const first = String(comp(id, 0)!.fetchedAt);
  clock = NOW + (COMPARISON_LIMITS.refreshDays + 1) * DAY;
  calls = [];
  answer = async (url) => (raOf(url) === T1.raDeg.toFixed(5) ? ok() : new Response('busy', { status: 503 }));
  const result = await sweepExpired(deps());
  assert.deepEqual(result.comparisons, { fetched: 1, failed: 1, removed: 0, deferred: 0, skipped: 0 });
  assert.equal(calls.length, 2);
  assert.notEqual(comp(id, 0)!.fetchedAt, first);
  assert.equal(comp(id, 1)!.state, 'ok');
  assert.equal(comp(id, 1)!.fetchedAt, first);
});

test('the sweep leaves expired requests alone and reports what it did', async () => {
  answer = async () => new Response('busy', { status: 503 });
  const id = await published();
  calls = [];
  clock = Date.parse('2026-12-22T00:00:00Z');
  const result = await sweepExpired(deps());
  assert.equal(result.expired, 1);
  assert.deepEqual(result.comparisons, { fetched: 0, failed: 0, removed: 0, deferred: 0, skipped: 0 });
  assert.equal(calls.length, 0);
  assert.equal(comps(id).length, 2);
  const line = logs.find((l) => l.includes('"requests-expiry-sweep"'))!;
  assert.ok(line.includes('"comparisons"'), line);
});

test('the sweep stays within its budget: requests it does not reach are skipped until the next run', async () => {
  withFetcher = false;
  const a = await published(request({ targets: [T1] }));
  const b = await published(request({ targets: [T2] }));
  withFetcher = true;
  // The first call takes 19.8 s of the sweep's 20 s.
  answer = async () => {
    clock += 19_800;
    return ok();
  };
  const result = await sweepExpired(deps());
  assert.equal(calls.length, 1);
  assert.equal(result.comparisons!.fetched, 1);
  assert.equal(result.comparisons!.skipped, 1);
  assert.equal(comps(a).length + comps(b).length, 1);
  assert.ok(clock - NOW <= COMPARISON_LIMITS.sweepBudgetMs);
});

test('a DynamoDB error in one request\'s refresh never stops the sweep', async () => {
  withFetcher = false;
  const a = await published(request({ targets: [T1] }));
  const b = await published(request({ targets: [T2] }));
  withFetcher = true;
  const send = db.send.bind(db);
  db.send = async (cmd: unknown) => {
    const v = (cmd as { input: Item }).input.ExpressionAttributeValues as Item | undefined;
    if (cmd instanceof QueryCommand && v?.[':pk'] === `REQ#${a}` && v[':c'] === 'COMP#') throw awsError('InternalServerError');
    return send(cmd);
  };
  const result = await sweepExpired(deps());
  assert.equal(result.comparisons!.fetched, 1);
  assert.equal(comps(b).length, 1);
  assert.ok(logs.some((l) => l.includes('"comparison-refresh-failed"')));
});
