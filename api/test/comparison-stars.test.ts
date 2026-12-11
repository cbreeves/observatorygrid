// SPDX-License-Identifier: Apache-2.0
// Comparison stars (docs/design/photometry.md §2 decision 3; spike T-102): the VSP query, parsing, the bounded
// fetch, and storing COMP#<targetIndex> items with a request. HTTP is stubbed and RequestsTable is in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DocClient } from '../src/lib/authz.ts';
import {
  COMPARISON_LIMITS,
  compSk,
  fetchVsp,
  maglimitFor,
  parseVsp,
  refreshComparisons,
  sexagesimal,
  usableComparisons,
  vspUrl,
  VSP_ORIGIN,
  type ComparisonDeps,
  type ComparisonItem,
  type Fetcher,
} from '../src/lib/comparison-stars.ts';
import {
  COMPARISON_SOURCES,
  comparisonCredits,
  needsComparisonStars,
  usableComparisonSources,
} from '../../shared/photometry/comparison-sources.ts';
import type { Target } from '../../shared/requests/index.ts';

type Item = Record<string, unknown>;
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const DAY = 86_400_000;
const ID = '00000000-0000-4000-8000-000000000001';

const VSP_BODY = {
  chartid: 'X12345ABC',
  fov: 60,
  maglimit: 14,
  photometry: [
    { auid: '000-BBB-002', ra: '08:51:20.10', dec: '+11:48:00.0', label: '120', bands: [{ band: 'V', mag: 12.0, error: 0.02 }, { band: 'B', mag: 12.6, error: 0.03 }], comments: '' },
    { auid: '000-BBB-001', ra: '08:51:30.00', dec: '-01:30:00.0', label: '105', bands: [{ band: 'V', mag: 10.5, error: null }] },
    { auid: 'bad-ra', ra: '25:99:00', dec: '+11:00:00', label: '99', bands: [{ band: 'V', mag: 9.9 }] },
    { auid: 'no-bands', ra: '08:51:00.00', dec: '+11:00:00', label: '99', bands: [] },
  ],
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

class StubHttp {
  calls: { url: string; init: RequestInit }[] = [];
  answer: (url: string) => Response | Promise<Response> = () => jsonResponse(VSP_BODY);
  fetcher: Fetcher = async (url, init) => {
    this.calls.push({ url, init });
    return this.answer(url);
  };
}

/** Query (pk + begins_with), Put and Delete on an in-memory table; anything else fails. */
class FakeDb {
  rows: Item[] = [];
  get client(): DocClient {
    return { send: (cmd: unknown) => this.send(cmd) } as unknown as DocClient;
  }
  async send(cmd: unknown): Promise<unknown> {
    const { input } = cmd as { input: Item };
    assert.equal(input.TableName, 'requests');
    if (cmd instanceof QueryCommand) {
      assert.equal(input.KeyConditionExpression, 'pk = :pk AND begins_with(sk, :c)');
      assert.equal(input.ConsistentRead, true);
      const v = input.ExpressionAttributeValues as Item;
      return { Items: this.rows.filter((r) => r.pk === v[':pk'] && String(r.sk).startsWith(String(v[':c']))).map((r) => structuredClone(r)) };
    }
    if (cmd instanceof PutCommand) {
      const item = input.Item as Item;
      assert.ok(String(item.pk).startsWith('REQ#'), 'only REQ# items (the role is limited to them)');
      this.rows = this.rows.filter((r) => !(r.pk === item.pk && r.sk === item.sk));
      this.rows.push(structuredClone(item));
      return {};
    }
    if (cmd instanceof DeleteCommand) {
      const key = input.Key as Item;
      this.rows = this.rows.filter((r) => !(r.pk === key.pk && r.sk === key.sk));
      return {};
    }
    throw new Error(`unexpected command ${(cmd as object).constructor.name}`);
  }
  comp(i: number) {
    return this.rows.find((r) => r.sk === compSk(i)) as ComparisonItem | undefined;
  }
}

function setup(clockMs = NOW) {
  const db = new FakeDb();
  const http = new StubHttp();
  let clock = clockMs;
  const deps: ComparisonDeps = { db: db.client, table: 'requests', fetcher: http.fetcher, clock: () => clock };
  return { db, http, deps, advance: (ms: number) => void (clock += ms), now: () => clock };
}

const target = (raDeg: number, decDeg: number, extra: Partial<Target> = {}): Target => ({ name: 'T', raDeg, decDeg, ...extra });
const request = (targets: Target[], scienceCase: 'variable-stars' | 'deep-imaging' | 'custom' = 'variable-stars', photometry?: true) => ({
  id: ID,
  data: { scienceCase, targets, ...(photometry ? { photometry } : {}) },
});

function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  return fn().finally(() => (console.error = original));
}

// ------------------------------------------------------------ sources and credits

test('AAVSO VSP is the only usable comparison-star source (provisional, T-102 / T-119)', () => {
  assert.deepEqual(usableComparisonSources(), ['aavso-vsp']);
  assert.equal(COMPARISON_SOURCES['aavso-vsp'].usable, true);
  assert.ok(!Object.keys(COMPARISON_SOURCES).some((id) => /gaia/i.test(id)), 'Gaia DR3 is not a comparison source (non-commercial licence)');
});

test('credit lines: one per source used, no repeats, none for nothing', () => {
  const credits = comparisonCredits(['aavso-vsp', 'aavso-vsp']);
  assert.deepEqual(credits, [...COMPARISON_SOURCES['aavso-vsp'].credits]);
  assert.deepEqual(comparisonCredits([]), []);
  assert.equal(credits.length, 2);
  assert.match(credits[0], /AAVSO Variable Star Plotter \(VSP\)/);
  // The APASS acknowledgement, word for word from the AAVSO Data Usage Guidelines (2025-10-01).
  assert.equal(
    credits[1],
    'This research was made possible through the use of the AAVSO Photometric All-Sky Survey (APASS), funded by the Robert Martin Ayers Sciences Fund and NSF AST-1412587',
  );
});

test('transit, variable-star and Custom photometry requests need comparison stars', () => {
  assert.equal(needsComparisonStars({ scienceCase: 'exoplanet-transit' }), true);
  assert.equal(needsComparisonStars({ scienceCase: 'variable-stars' }), true);
  assert.equal(needsComparisonStars({ scienceCase: 'deep-imaging' }), false);
  assert.equal(needsComparisonStars({ scienceCase: 'custom' }), false);
  assert.equal(needsComparisonStars({ scienceCase: 'custom', photometry: false }), false);
  assert.equal(needsComparisonStars({ scienceCase: 'custom', photometry: true }), true);
  // The flag only means something on a Custom request (the validator rejects it elsewhere).
  assert.equal(needsComparisonStars({ scienceCase: 'deep-imaging', photometry: true }), false);
});

// ------------------------------------------------------------ the query

test('maglimit: two magnitudes below the faintest target magnitude, bounded', () => {
  assert.equal(maglimitFor({}), COMPARISON_LIMITS.maglimitDefault);
  assert.equal(maglimitFor({ magMin: 11, magMax: 12.34 }), 14.4);
  assert.equal(maglimitFor({ magMin: 10 }), 12);
  assert.equal(maglimitFor({ magMax: 3 }), COMPARISON_LIMITS.maglimitMin);
  assert.equal(maglimitFor({ magMax: 19 }), COMPARISON_LIMITS.maglimitMax);
});

test('the VSP URL: the fixed origin, JSON, position and limits only', () => {
  const url = new URL(vspUrl(target(132.846, -11.8143219), { fovArcmin: 60, maglimit: 14.5 }));
  assert.equal(url.origin, VSP_ORIGIN);
  assert.equal(url.origin, 'https://apps.aavso.org');
  assert.equal(url.pathname, '/vsp/api/chart/');
  assert.deepEqual(Object.fromEntries(url.searchParams), { format: 'json', ra: '132.84600', dec: '-11.81432', fov: '60', maglimit: '14.5' });
});

// ------------------------------------------------------------ parsing

test('sexagesimal hours and degrees, numbers, and refusals', () => {
  assert.ok(Math.abs(sexagesimal('08:51:20.10', true)! - 132.83375) < 1e-9);
  assert.ok(Math.abs(sexagesimal('-01:30:00.0', false)! + 1.5) < 1e-12);
  assert.equal(sexagesimal('+11 48 00', false), 11.8);
  assert.equal(sexagesimal(12.5, true), 12.5);
  assert.equal(sexagesimal('12.25', false), 12.25);
  for (const bad of ['', 'abc', '10:61:00', '10:00:60', null, undefined, Number.NaN, {}]) assert.equal(sexagesimal(bad, false), undefined, String(bad));
});

test('parseVsp: valid stars brightest first, malformed ones skipped, chart id kept', () => {
  const { chartId, stars } = parseVsp(VSP_BODY);
  assert.equal(chartId, 'X12345ABC');
  assert.deepEqual(stars.map((s) => s.auid), ['000-BBB-001', '000-BBB-002']);
  assert.deepEqual(stars[0].bands, [{ band: 'V', mag: 10.5 }]);
  assert.deepEqual(stars[1].bands[0], { band: 'V', mag: 12.0, err: 0.02 });
  assert.equal(stars[1].comments, undefined);
  assert.ok(Math.abs(stars[0].decDeg + 1.5) < 1e-12);
});

test('parseVsp: no sequence, wrong shapes, and the star cap', () => {
  assert.deepEqual(parseVsp({ chartid: 'X1', photometry: [] }).stars, []);
  assert.deepEqual(parseVsp({ photometry: null }).stars, []);
  assert.throws(() => parseVsp([]));
  assert.throws(() => parseVsp('x'));
  assert.throws(() => parseVsp({ photometry: 'x' }));
  const many = Array.from({ length: 150 }, (_, i) => ({ auid: `a${i}`, ra: 10, dec: 10, label: '1', bands: [{ band: 'V', mag: 20 - i / 10 }] }));
  const { stars } = parseVsp({ photometry: many });
  assert.equal(stars.length, COMPARISON_LIMITS.starsMax);
  assert.equal(stars[0].auid, 'a149');
});

test('parseVsp strips control characters and bounds text', () => {
  const { stars } = parseVsp({ photometry: [{ auid: 'x\u0000y', ra: 1, dec: 1, label: 'l', bands: [{ band: 'V', mag: 9 }], comments: 'c'.repeat(900) }] });
  assert.equal(stars[0].auid, 'x y');
  assert.equal(stars[0].comments?.length, 500);
});

// ------------------------------------------------------------ fetching

test('fetchVsp: GET with JSON accepted, redirects refused, a timeout signal', async () => {
  const { http } = setup();
  const got = await fetchVsp(http.fetcher, target(132.8, 11.8), { fovArcmin: 60, maglimit: 14 });
  assert.equal(got.state, 'ok');
  assert.equal(got.stars.length, 2);
  const { init } = http.calls[0];
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(new Headers(init.headers).get('accept'), 'application/json');
});

test('fetchVsp: an empty sequence is `none`', async () => {
  const { http } = setup();
  http.answer = () => jsonResponse({ chartid: 'X', photometry: [] });
  assert.equal((await fetchVsp(http.fetcher, target(1, 1), { fovArcmin: 60, maglimit: 14 })).state, 'none');
});

test('fetchVsp fails on status, size, bad JSON and network errors', async () => {
  const { http } = setup();
  const q = { fovArcmin: 60, maglimit: 14 };
  http.answer = () => jsonResponse({}, 503);
  await assert.rejects(fetchVsp(http.fetcher, target(1, 1), q), /503/);
  http.answer = () => jsonResponse({}, 200, { 'content-length': String(COMPARISON_LIMITS.bodyBytes + 1) });
  await assert.rejects(fetchVsp(http.fetcher, target(1, 1), q), /too large/);
  http.answer = () => new Response('x'.repeat(COMPARISON_LIMITS.bodyBytes + 10));
  await assert.rejects(fetchVsp(http.fetcher, target(1, 1), q), /too large/);
  http.answer = () => new Response('<html>Just a moment...</html>');
  await assert.rejects(fetchVsp(http.fetcher, target(1, 1), q), SyntaxError);
  http.answer = () => Promise.reject(new TypeError('fetch failed'));
  await assert.rejects(fetchVsp(http.fetcher, target(1, 1), q), TypeError);
});

// ------------------------------------------------------------ storing with the request

test('refresh stores one COMP# item per target with the query, stars and chart id', async () => {
  const { db, http, deps, now } = setup();
  const r = await refreshComparisons(deps, request([target(132.8, 11.8, { magMax: 12 }), target(10, -5)]), now() + 5000);
  assert.deepEqual(r, { fetched: 2, failed: 0, removed: 0, deferred: 0 });
  assert.equal(http.calls.length, 2);
  const c0 = db.comp(0)!;
  assert.equal(c0.pk, `REQ#${ID}`);
  assert.equal(c0.sk, 'COMP#00');
  assert.equal(c0.source, 'aavso-vsp');
  assert.equal(c0.state, 'ok');
  assert.deepEqual(c0.target, { raDeg: 132.8, decDeg: 11.8 });
  assert.deepEqual(c0.query, { fovArcmin: 60, maglimit: 14 });
  assert.equal(c0.chartId, 'X12345ABC');
  assert.equal(c0.stars.length, 2);
  assert.equal(c0.fetchedAt, new Date(NOW).toISOString());
  assert.equal(db.comp(1)!.query.maglimit, COMPARISON_LIMITS.maglimitDefault);
});

test('refresh is idempotent: current items are not fetched again', async () => {
  const { http, deps, now } = setup();
  const req = request([target(1, 1)]);
  await refreshComparisons(deps, req, now() + 5000);
  const r = await refreshComparisons(deps, req, now() + 5000);
  assert.deepEqual(r, { fetched: 0, failed: 0, removed: 0, deferred: 0 });
  assert.equal(http.calls.length, 1);
});

test('an edit: a moved target is fetched again, removed targets lose their items', async () => {
  const { db, http, deps, now } = setup();
  await refreshComparisons(deps, request([target(1, 1), target(2, 2), target(3, 3)]), now() + 5000);
  const r = await refreshComparisons(deps, request([target(1, 1), target(2.5, 2)]), now() + 5000);
  assert.deepEqual(r, { fetched: 1, failed: 0, removed: 1, deferred: 0 });
  assert.equal(http.calls.length, 4);
  assert.deepEqual(db.comp(1)!.target, { raDeg: 2.5, decDeg: 2 });
  assert.equal(db.comp(2), undefined);
});

test('a changed magnitude range changes the query and fetches again', async () => {
  const { http, deps, now } = setup();
  await refreshComparisons(deps, request([target(1, 1, { magMax: 10 })]), now() + 5000);
  await refreshComparisons(deps, request([target(1, 1, { magMax: 13 })]), now() + 5000);
  assert.equal(http.calls.length, 2);
  assert.equal(new URL(http.calls[1].url).searchParams.get('maglimit'), '15');
});

test('a science case without photometry keeps no comparison stars', async () => {
  const { db, http, deps, now } = setup();
  await refreshComparisons(deps, request([target(1, 1), target(2, 2)]), now() + 5000);
  const r = await refreshComparisons(deps, request([target(1, 1), target(2, 2)], 'deep-imaging'), now() + 5000);
  assert.deepEqual(r, { fetched: 0, failed: 0, removed: 2, deferred: 0 });
  assert.equal(db.rows.length, 0);
  assert.equal(http.calls.length, 2);
});

test('a Custom request gets comparison stars with photometry on and loses them when it is turned off', async () => {
  const { db, http, deps, now } = setup();
  const r1 = await refreshComparisons(deps, request([target(1, 1), target(2, 2)], 'custom', true), now() + 5000);
  assert.deepEqual(r1, { fetched: 2, failed: 0, removed: 0, deferred: 0 });
  assert.equal(db.rows.length, 2);
  assert.equal(http.calls.length, 2);
  const r2 = await refreshComparisons(deps, request([target(1, 1), target(2, 2)], 'custom'), now() + 5000);
  assert.deepEqual(r2, { fetched: 0, failed: 0, removed: 2, deferred: 0 });
  assert.equal(db.rows.length, 0);
  assert.equal(http.calls.length, 2);
});

test('a failure is stored as failed and never thrown; only the sweep retries, a bounded number of times', async () => {
  const { db, http, deps, now } = setup();
  http.answer = () => jsonResponse({}, 500);
  const req = request([target(1, 1)]);
  const logged: string[] = [];
  const original = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
  try {
    assert.deepEqual(await refreshComparisons(deps, req, now() + 5000), { fetched: 0, failed: 1, removed: 0, deferred: 0 });
  } finally {
    console.error = original;
  }
  assert.equal(db.comp(0)!.state, 'failed');
  assert.equal(db.comp(0)!.attempts, 1);
  assert.deepEqual(db.comp(0)!.stars, []);
  assert.ok(logged.every((l) => !l.includes(ID) && !l.includes('REQ#')), 'logs never name the request');

  // An edit that changes nothing does not retry; the sweep does.
  await refreshComparisons(deps, req, now() + 5000);
  assert.equal(http.calls.length, 1);
  for (let i = 0; i < 10; i++) await quiet(() => refreshComparisons(deps, req, now() + 5000, true));
  assert.equal(db.comp(0)!.attempts, COMPARISON_LIMITS.attemptsMax);
  assert.equal(http.calls.length, COMPARISON_LIMITS.attemptsMax);

  http.answer = () => jsonResponse(VSP_BODY);
  await refreshComparisons(deps, request([target(1.5, 1)]), now() + 5000);
  assert.equal(db.comp(0)!.state, 'ok');
  assert.equal(db.comp(0)!.attempts, 0);
});

test('the sweep refreshes old sequences and keeps a good one when its refresh fails', async () => {
  const { db, http, deps, now, advance } = setup();
  const req = request([target(1, 1)]);
  await refreshComparisons(deps, req, now() + 5000);
  advance((COMPARISON_LIMITS.refreshDays - 1) * DAY);
  await refreshComparisons(deps, req, now() + 5000, true);
  assert.equal(http.calls.length, 1, 'not old yet');
  advance(2 * DAY);
  http.answer = () => jsonResponse({}, 502);
  const r = await quiet(() => refreshComparisons(deps, req, now() + 5000, true));
  assert.deepEqual(r, { fetched: 0, failed: 1, removed: 0, deferred: 0 });
  assert.equal(db.comp(0)!.state, 'ok', 'the old sequence stays usable');
  http.answer = () => jsonResponse(VSP_BODY);
  await refreshComparisons(deps, req, now() + 5000, true);
  assert.equal(db.comp(0)!.fetchedAt, new Date(now()).toISOString());
});

test('out of time: the rest is deferred, and a moved target loses its old stars meanwhile', async () => {
  const { db, http, deps, now, advance } = setup();
  await refreshComparisons(deps, request([target(1, 1), target(2, 2)]), now() + 5000);
  // Each call takes 3 s; a budget of 3.2 s allows one.
  http.answer = () => {
    advance(3000);
    return jsonResponse(VSP_BODY);
  };
  const r = await refreshComparisons(deps, request([target(1.1, 1), target(2.2, 2), target(3, 3)]), now() + 3200);
  assert.deepEqual(r, { fetched: 1, failed: 0, removed: 1, deferred: 2 });
  assert.deepEqual(db.comp(0)!.target, { raDeg: 1.1, decDeg: 1 });
  assert.equal(db.comp(1), undefined);
  assert.equal(db.comp(2), undefined);
});

test('the per-call timeout never exceeds the time left', async () => {
  const { http, deps, now } = setup();
  let aborted = false;
  http.answer = () => jsonResponse(VSP_BODY);
  const original = http.fetcher;
  deps.fetcher = async (url, init) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    aborted = init.signal?.aborted ?? false;
    return original(url, init);
  };
  await quiet(() => refreshComparisons(deps, request([target(1, 1)]), now() + 600));
  assert.equal(aborted, true, 'with 600 ms left, a 700 ms call is aborted (not after the 4 s per-call limit)');
});

test('usableComparisons: only ok items whose target is unchanged', () => {
  const t = [target(1, 1), target(2, 2), target(3, 3)];
  const item = (i: number, state: ComparisonItem['state'], raDeg: number): ComparisonItem => ({
    pk: `REQ#${ID}`, sk: compSk(i), source: 'aavso-vsp', state, target: { raDeg, decDeg: i + 1 },
    query: { fovArcmin: 60, maglimit: COMPARISON_LIMITS.maglimitDefault }, stars: [], fetchedAt: '', attempts: 0,
  });
  const usable = usableComparisons([item(0, 'ok', 1), item(1, 'failed', 2), item(2, 'ok', 9)], t);
  assert.deepEqual([...usable.keys()], [0]);
});
