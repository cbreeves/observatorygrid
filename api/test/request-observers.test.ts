// SPDX-License-Identifier: Apache-2.0
// Science requests seen by observers (docs/design/science-requests.md §6, §7; T-064): search outcomes and filters,
// the observer detail, commitments (server-side re-evaluation, rounding to 1°, change, withdraw, needs-recheck), the
// owner's commitments view, and the researcher-details access rule (researcher-applications.md §9.1). Exact site
// locations must never reach a response, a log or RequestsTable. Against in-memory tables and a fake KMS (no AWS).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { DATA_KEY, FakeDb, FakeKms, FakeStore, type Item } from './requests-fakes.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { createHandler, requestsRoutes, type RequestsDeps } from '../src/handlers/requests.ts';
import { roundLocation, UNMATCHED_RESEARCHER } from '../src/lib/request-observers.ts';
import { OBSERVER_FIELDS } from '../../shared/researcher-application.ts';

const OWNER = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const RIVAL = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const ADMIN = '5e5e5e5e-eeee-4fff-8aaa-333333333333';
/** Matches (good timing, a northern site). */
const OBS_MATCH = '7d7d7d7d-bbbb-4ccc-8ddd-444444444444';
/** Matches if (timing not recorded). */
const OBS_IF = '6c6c6c6c-bbbb-4ccc-8ddd-555555555555';
/** No (a far-southern site: the target never rises high enough). */
const OBS_NO = '4b4b4b4b-bbbb-4ccc-8ddd-666666666666';
const NOW = Date.parse('2026-12-09T12:00:00.000Z');

/** Exact locations: their digits must never appear anywhere but the fake KMS. */
const HOME = { latitude: 50.3712, longitude: -4.1427 };
const SOUTH = { latitude: -60.4123, longitude: -45.6789 };
const SECRET_DIGITS = ['50.3712', '4.1427', '60.4123', '45.6789', '50.37', '4.14', '60.41', '45.67'];

const RESEARCHER_PERMS = ['authenticated', 'observer', 'researcher', 'requests:create'];
const OBSERVER_PERMS = ['authenticated', 'observer'];
const ADMIN_PERMS = ['authenticated', 'admin', 'requests:moderate'];

let db: FakeDb;
let kms: FakeKms;
let store: FakeStore;
let clock: number;
let ids: number;
let logs: string[];
/** Every response body of the test, to check for locations. */
let bodies: string[];
const original = { log: console.log, error: console.error };

beforeEach(() => {
  db = new FakeDb();
  kms = new FakeKms();
  store = new FakeStore(db);
  clock = NOW;
  ids = 0;
  logs = [];
  bodies = [];
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async () => {});
  console.log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  seed();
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
    kms,
    dataKeyId: DATA_KEY,
  };
}

// ------------------------------------------------------------ fixtures

const MOUNT = { id: 'm', kind: 'mount', name: 'Mount', mountType: 'geq', payloadKg: 20 };
const OPTICS = { id: 'o', kind: 'optics', name: 'Scope', design: 'sct', apertureMm: 203, focalLengthMm: 2032 };
const CAMERA = {
  id: 'c', kind: 'camera', name: 'Cam', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 3096, heightPx: 2080,
  timing: 'gps-frames', timingAccuracyMs: 1,
};
const { timing: _t, timingAccuracyMs: _a, ...CAMERA_NO_TIMING } = CAMERA;

function equipment(sub: string, o: { camera?: Item; sites: [string, { latitude: number; longitude: number }][] }) {
  const pk = `USER#${sub}`;
  const rows: Item[] = [
    { pk, sk: 'PROFILE', data: {}, rev: 1 },
    { pk, sk: 'ITEM#m', data: MOUNT },
    { pk, sk: 'ITEM#o', data: OPTICS },
    { pk, sk: 'ITEM#c', data: o.camera ?? CAMERA },
    { pk, sk: 'TRAIN#t1', data: { id: 't1', name: 'Main', mountId: 'm', opticsId: 'o', cameraId: 'c' }, summary: {} },
  ];
  for (const [id, location] of o.sites) {
    rows.push({ pk, sk: `SITE#${id}`, data: { id, name: `Site ${id}`, timeZone: 'UTC', bortle: 4, seeingArcsec: 2.5 }, locationCiphertext: kms.seal(location, sub) });
  }
  db.other.equipment!.push(...rows);
}

const FORM = {
  institution: 'University of Somewhere', institutionKind: 'university', country: 'GB', department: 'Physics',
  institutionWebsite: 'https://example.org', position: 'faculty', title: 'Dr', orcid: '0000-0002-1825-0097',
  supervisor: 'Prof. Hidden Supervisor', links: ['https://example.org/me'], researchAreas: ['exoplanets'],
  nearTermGoals: 'Transit timing.', longTermGoals: 'TTV catalogue.', observationKinds: ['photometry'],
  notesForReviewers: 'Reviewers-only note',
};

function seed() {
  db.other.profiles!.push(
    { sub: OWNER, givenName: 'Ada', familyName: 'Lovelace', email: 'ada@example.org' },
    { sub: OBS_MATCH, givenName: 'Grace', familyName: 'Hopper', email: 'grace@example.org' },
    { sub: OBS_IF, givenName: 'Edwin', familyName: '', email: 'edwin@example.org' },
  );
  db.other.applications!.push(
    { pk: `USER#${OWNER}`, sk: 'APP#2026-11-01T00:00:00.000Z#a1', id: 'a1', status: 'rejected', createdAt: '2026-11-01T00:00:00.000Z', form: { ...FORM, institution: 'Old place' } },
    { pk: `USER#${OWNER}`, sk: 'APP#2026-11-20T00:00:00.000Z#a2', id: 'a2', status: 'approved', createdAt: '2026-11-20T00:00:00.000Z', form: FORM },
    { pk: `USER#${OWNER}`, sk: 'APP#2026-11-20T00:00:00.000Z#a2#D#2026-11-21', decision: 'approved', message: 'Welcome' },
  );
  equipment(OBS_MATCH, { sites: [['home', HOME]] });
  equipment(OBS_IF, { camera: CAMERA_NO_TIMING, sites: [['home', HOME]] });
  equipment(OBS_NO, { sites: [['south', SOUTH]] });
}

// ------------------------------------------------------------ calls

interface CallOpts {
  sub?: string;
  permissions?: string[];
  features?: string;
  noPrincipal?: boolean;
  query?: Record<string, string>;
}

const as = (sub: string, permissions = OBSERVER_PERMS): CallOpts => ({ sub, permissions });
const asMatch = as(OBS_MATCH);
const asIf = as(OBS_IF);
const asNo = as(OBS_NO);
const asOwner = as(OWNER, RESEARCHER_PERMS);
const asRival = as(RIVAL, RESEARCHER_PERMS);
const asAdmin = as(ADMIN, ADMIN_PERMS);

async function call(routeKey: string, id: string | undefined, body: unknown, opts: CallOpts) {
  const event = {
    routeKey,
    headers: {},
    pathParameters: id === undefined ? undefined : { id },
    queryStringParameters: opts.query,
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: opts.noPrincipal
      ? {}
      : { authorizer: { lambda: { sub: opts.sub, username: 'u', permissions: (opts.permissions ?? OBSERVER_PERMS).join(' '), features: opts.features ?? 'requests' } } },
  } as unknown as APIGatewayProxyEventV2;
  const result = (await createHandler(deps)(event)) as { statusCode?: number; body?: string };
  bodies.push(String(result.body));
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item };
}

/** WASP-12 (dec +29.7) on 2026-12-20/21: high from 50° N at night, never above 30° from 60° S. Timing is hard. */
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

async function created(body: Item = request(), opts: CallOpts = asOwner): Promise<string> {
  const r = await call('POST /api/requests', undefined, body, opts);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return String((r.body.request as Item).id);
}

async function published(body?: Item, opts: CallOpts = asOwner): Promise<string> {
  const id = await created(body, opts);
  assert.equal((await call('POST /api/requests/{id}/publish', id, undefined, opts)).status, 200);
  return id;
}

const PAIR = { trainId: 't1', siteId: 'home' };
const commitment = (id: string, sub: string) => db.find(`REQ#${id}`, `COMMIT#${sub}`);

const OBSERVER_ROUTES = Object.entries(requestsRoutes(deps)).filter(([, r]) => r.auth === 'observer').map(([k]) => k);
const SOME_ID = '00000000-0000-4000-8000-000000000001';

/** No exact location in any response so far, any log line, RequestsTable, or anything sent to a table. */
function assertNoLocations() {
  const everywhere = [...bodies, ...logs, JSON.stringify(db.rows), JSON.stringify(db.calls.filter((c) => c.input.TableName === 'requests'))].join('\n');
  for (const digits of SECRET_DIGITS) assert.ok(!everywhere.includes(digits), `exact location digits ${digits} leaked`);
}

// ------------------------------------------------------------ the gate

test('the observer routes need the observer permission and the requests flag: an admin (excluded from observer) is 403, nothing read', async () => {
  assert.equal(OBSERVER_ROUTES.length, 6);
  const before = db.calls.length;
  for (const key of OBSERVER_ROUTES) {
    assert.equal((await call(key, SOME_ID, PAIR, asAdmin)).status, 403, key);
    assert.equal((await call(key, SOME_ID, PAIR, { ...asMatch, features: 'observers' })).status, 404, `${key} with the flag off`);
  }
  assert.equal(db.calls.length, before);
  assert.deepEqual(kms.calls, []);
});

// ------------------------------------------------------------ search

test('search: match, match-if (unknown) and no, each with the best pair\'s reasons and fixes, and the researcher named only when matched', async () => {
  const id = await published();
  await created(request({ title: 'A draft' })); // never listed

  const m = await call('GET /api/requests/search', undefined, undefined, asMatch);
  assert.equal(m.status, 200);
  const [hit] = m.body.requests as Item[];
  assert.equal((m.body.requests as Item[]).length, 1);
  assert.equal(hit.id, id);
  assert.equal(hit.outcome, 'match');
  assert.deepEqual(hit.matchingPairs, [PAIR]);
  assert.equal(hit.researcher, 'Ada Lovelace');
  assert.equal(hit.ownerSub, undefined);
  const best = hit.best as Item;
  assert.deepEqual([best.trainId, best.siteId, best.outcome], ['t1', 'home', 'match']);
  assert.deepEqual((best.results as Item[]).map((r) => [r.key, r.outcome]), [['visibility', 'pass'], ['timing', 'pass']]);
  assert.equal(hit.commitment, null);

  const i = (await call('GET /api/requests/search', undefined, undefined, asIf)).body.requests as Item[];
  assert.equal(i[0].outcome, 'match-if');
  assert.deepEqual(i[0].matchingPairs, []);
  assert.equal(i[0].researcher, UNMATCHED_RESEARCHER);
  const timing = ((i[0].best as Item).results as Item[]).find((r) => r.key === 'timing')!;
  assert.equal(timing.outcome, 'unknown');
  assert.deepEqual(timing.fix, { kind: 'item', itemId: 'c', field: 'timing' });

  const n = (await call('GET /api/requests/search', undefined, undefined, asNo)).body.requests as Item[];
  assert.equal(n[0].outcome, 'no');
  assert.equal(n[0].researcher, UNMATCHED_RESEARCHER);
  const vis = ((n[0].best as Item).results as Item[]).find((r) => r.key === 'visibility')!;
  assert.equal(vis.outcome, 'fail');
  assert.match(String(vis.reason), /^[A-Z].*\.$/);

  // An observer with no equipment sees every published request as "no", without a best pair.
  const none = (await call('GET /api/requests/search', undefined, undefined, asRival)).body;
  assert.equal(none.pairs, 0);
  assert.deepEqual((none.requests as Item[]).map((r) => [r.outcome, r.best, r.researcher]), [['no', null, UNMATCHED_RESEARCHER]]);
  // Profile reads: only the matched request's researcher, and only for the matching observer.
  assert.deepEqual(db.calls.filter((c) => c.input.TableName === 'profiles').map((c) => (c.input.Key as Item).sub), [OWNER]);
  assertNoLocations();
});

test('search ranks matches first, then by priority, and filters by science case, outcome, train and text', async () => {
  const urgentNo = await published(request({ title: 'Big scope', priority: 'urgent', requirements: [{ key: 'apertureMin', value: { mm: 400 }, strength: 'hard' }] }));
  const normal = await published(request({ title: 'Normal transit' }));
  const high = await published(request({ title: 'High transit', priority: 'high', scienceCase: 'custom' }));
  const list = async (query?: Record<string, string>) => {
    const r = await call('GET /api/requests/search', undefined, undefined, { ...asMatch, query });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body.requests as Item[]).map((x) => x.id);
  };
  assert.deepEqual(await list(), [high, normal, urgentNo]);
  assert.deepEqual(await list({ outcome: 'no' }), [urgentNo]);
  assert.deepEqual(await list({ scienceCase: 'custom' }), [high]);
  assert.deepEqual(await list({ text: 'NORMAL' }), [normal]);
  assert.deepEqual(await list({ text: 'wasp-12' }), [high, normal, urgentNo]);
  assert.deepEqual(await list({ train: 't1' }), [high, normal, urgentNo]);
  // A train the observer doesn't have: no pairs, so every request is "no", ranked by priority.
  assert.deepEqual(await list({ train: 'nope' }), [urgentNo, high, normal]);
  const bad = await call('GET /api/requests/search', undefined, undefined, { ...asMatch, query: { outcome: 'maybe', scienceCase: 'astrology', train: '../x' } });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.body.fields as Item).sort(), ['outcome', 'scienceCase', 'train']);
});

test('a site whose location cannot be decrypted is left out of matching, and the log names only the site', async () => {
  await published();
  kms.failDecrypt = true;
  const r = await call('GET /api/requests/search', undefined, undefined, asMatch);
  assert.equal(r.status, 200);
  assert.equal(r.body.pairs, 0);
  assert.equal((r.body.requests as Item[])[0].outcome, 'no');
  assert.ok(logs.some((l) => l.includes('site-location-unavailable') && l.includes('"site":"home"')));
  // Decrypted with the owner's context only.
  for (const c of kms.calls) assert.deepEqual(c.input.EncryptionContext, { purpose: 'site-location', sub: OBS_MATCH });
  assertNoLocations();
});

// ------------------------------------------------------------ detail

test('the observer detail: published requests only (or with a commitment), the checklist per pair, never owner fields', async () => {
  const id = await published();
  const r = await call('GET /api/requests/{id}', id, undefined, asMatch);
  assert.equal(r.status, 200);
  const view = r.body.request as Item;
  assert.equal(view.title, 'WASP-12 b transit');
  for (const hidden of ['ownerSub', 'version', 'moderation', 'createdAt']) assert.equal(view[hidden], undefined, hidden);
  assert.equal(r.body.outcome, 'match');
  assert.equal(r.body.researcher, 'Ada Lovelace');
  assert.deepEqual((r.body.pairs as Item[]).map((p) => [p.trainId, p.siteId, p.outcome]), [['t1', 'home', 'match']]);
  assert.equal(r.body.commitment, null);
  assert.equal((await call('GET /api/requests/{id}', id, undefined, asNo)).body.researcher, UNMATCHED_RESEARCHER);

  const draft = await created(request({ title: 'Draft' }));
  assert.equal((await call('GET /api/requests/{id}', draft, undefined, asMatch)).status, 404);
  assert.equal((await call('GET /api/requests/{id}', SOME_ID.replace('1', '9'), undefined, asMatch)).status, 404);
  assertNoLocations();
});

// ------------------------------------------------------------ commitments

test('commit: re-evaluated server-side; stores the name, a summary snapshot and the location rounded to 1°, never the exact one', async () => {
  const id = await published();
  const r = await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const row = commitment(id, OBS_MATCH)!;
  assert.deepEqual(row.location, { lat: 50, lon: -4 });
  assert.equal(row.displayName, 'Grace Hopper');
  assert.equal(row.observerSub, OBS_MATCH);
  assert.equal(row.requestId, id);
  assert.equal(row.status, 'committed');
  assert.equal(row.responses, 0);
  assert.equal(row.committedAt, new Date(NOW).toISOString());
  assert.equal((row.summary as Item).effectiveFocalLengthMm, 2032);
  assert.equal(row.window, undefined);
  // Only these attributes: nothing else from the site (its name, sky, or location) is kept.
  assert.deepEqual(Object.keys(row).sort(), ['committedAt', 'displayName', 'location', 'observerSub', 'pk', 'requestId', 'responses', 'siteId', 'sk', 'status', 'summary', 'trainId', 'updatedAt']);
  assert.deepEqual((r.body.commitment as Item).location, { lat: 50, lon: -4 });
  // One per observer per request.
  const again = await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'exists');
  assertNoLocations();
});

test('roundLocation: whole degrees, no negative zero, and -180 as 180', () => {
  const at = (latitude: number, longitude: number) => roundLocation({ location: { latitude, longitude } });
  assert.deepEqual(at(50.5, -4.5), { lat: 51, lon: -4 });
  assert.deepEqual(at(50.49, -4.51), { lat: 50, lon: -5 });
  const z = at(-0.4, -0.2);
  assert.ok(Object.is(z.lat, 0) && Object.is(z.lon, 0));
  assert.deepEqual(at(-89.6, -179.7), { lat: -90, lon: 180 });
});

test('commit is refused for a pair that does not match (409 with reasons) and for an unknown (match-if) pair; nothing is stored', async () => {
  const id = await published();
  const no = await call('POST /api/requests/{id}/commitments', id, { trainId: 't1', siteId: 'south' }, asNo);
  assert.equal(no.status, 409);
  assert.equal(no.body.error, 'not_matching');
  assert.equal(no.body.outcome, 'no');
  assert.deepEqual((no.body.reasons as Item[]).map((x) => [x.key, x.outcome]), [['visibility', 'fail']]);

  const maybe = await call('POST /api/requests/{id}/commitments', id, PAIR, asIf);
  assert.equal(maybe.status, 409);
  assert.equal(maybe.body.outcome, 'match-if');
  assert.deepEqual((maybe.body.reasons as Item[]).map((x) => [x.key, x.outcome, (x.fix as Item).field]), [['timing', 'unknown', 'timing']]);

  // Another observer's pair, a missing train or site, and a bad body are 400.
  assert.deepEqual((await call('POST /api/requests/{id}/commitments', id, { trainId: 't1', siteId: 'south' }, asMatch)).body.fields, { siteId: 'missing_item' });
  assert.deepEqual((await call('POST /api/requests/{id}/commitments', id, { trainId: 'zz', siteId: 'home' }, asMatch)).body.fields, { trainId: 'missing_item' });
  const bad = await call('POST /api/requests/{id}/commitments', id, { trainId: '', siteId: 5, extra: 1 }, asMatch);
  assert.deepEqual(bad.body.fields, { trainId: 'required', siteId: 'invalid', extra: 'unknown' });
  assert.equal(db.rows.filter((r) => String(r.sk).startsWith('COMMIT#')).length, 0);
  // Drafts and unknown requests can't be committed to.
  const draft = await created(request({ title: 'Draft' }));
  assert.equal((await call('POST /api/requests/{id}/commitments', draft, PAIR, asMatch)).status, 409);
  assert.equal((await call('POST /api/requests/{id}/commitments', SOME_ID.replace('1', '9'), PAIR, asMatch)).status, 404);
  assertNoLocations();
});

test('a window must lie within one of the request\'s windows and in the future', async () => {
  const id = await published();
  const inside = { startUtc: '2026-12-20T22:00:00Z', endUtc: '2026-12-20T23:30:00.000Z' };
  const outside = { startUtc: '2026-12-20T20:00:00Z', endUtc: '2026-12-20T23:00:00Z' };
  const r1 = await call('POST /api/requests/{id}/commitments', id, { ...PAIR, window: outside }, asMatch);
  assert.deepEqual(r1.body.fields, { window: 'outside' });
  const r2 = await call('POST /api/requests/{id}/commitments', id, { ...PAIR, window: { startUtc: 'soon', endUtc: '2026-12-20T23:00:00Z' } }, asMatch);
  assert.deepEqual(r2.body.fields, { window: 'invalid' });
  const r3 = await call('POST /api/requests/{id}/commitments', id, { ...PAIR, window: inside }, asMatch);
  assert.equal(r3.status, 201);
  assert.deepEqual(commitment(id, OBS_MATCH)!.window, { startUtc: '2026-12-20T22:00:00.000Z', endUtc: '2026-12-20T23:30:00.000Z' });
});

test('change, withdraw, and commit again; "My commitments" lists them with the request', async () => {
  const id = await published();
  assert.equal((await call('PUT /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 404, 'nothing to change yet');
  assert.equal((await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 201);
  clock += 60_000;
  const window = { startUtc: '2026-12-20T21:30:00Z', endUtc: '2026-12-20T22:30:00Z' };
  const changed = await call('PUT /api/requests/{id}/commitments', id, { ...PAIR, window }, asMatch);
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  const row = commitment(id, OBS_MATCH)!;
  assert.equal(row.committedAt, new Date(NOW).toISOString(), 'the by-observer key stays');
  assert.equal(row.updatedAt, new Date(NOW + 60_000).toISOString());
  assert.ok(row.window);

  const mine = await call('GET /api/requests/committed', undefined, undefined, asMatch);
  assert.equal(mine.status, 200);
  const [c] = mine.body.commitments as Item[];
  assert.deepEqual([c.requestId, c.status, (c.request as Item).title, (c.request as Item).status], [id, 'committed', 'WASP-12 b transit', 'published']);
  assert.deepEqual((await call('GET /api/requests/committed', undefined, undefined, asIf)).body.commitments, []);

  clock += 60_000;
  const w = await call('POST /api/requests/{id}/commitments/withdraw', id, undefined, asMatch);
  assert.equal(w.status, 200);
  assert.equal(commitment(id, OBS_MATCH)!.status, 'withdrawn');
  assert.equal(commitment(id, OBS_MATCH)!.withdrawnAt, new Date(NOW + 120_000).toISOString());
  assert.equal((await call('POST /api/requests/{id}/commitments/withdraw', id, undefined, asMatch)).status, 404, 'already withdrawn');
  assert.equal((await call('PUT /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 404, 'a withdrawn one cannot be changed');
  // Withdrawn commitments are no longer shared with the researcher.
  assert.deepEqual((await call('GET /api/requests/{id}/commitments', id, undefined, asOwner)).body.commitments, []);
  // Committing again replaces it, keeping any responses count.
  commitment(id, OBS_MATCH)!.responses = 2;
  const again = await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch);
  assert.equal(again.status, 201);
  assert.equal(commitment(id, OBS_MATCH)!.status, 'committed');
  assert.equal(commitment(id, OBS_MATCH)!.responses, 2);
  assert.equal(commitment(id, OBS_MATCH)!.withdrawnAt, undefined);
  assertNoLocations();
});

test('withdrawing works after the request closed', async () => {
  const id = await published();
  assert.equal((await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 201);
  assert.equal((await call('POST /api/requests/{id}/close', id, undefined, asOwner)).status, 200);
  assert.equal((await call('PUT /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 409, 'not open for changes');
  assert.equal((await call('POST /api/requests/{id}/commitments/withdraw', id, undefined, asMatch)).status, 200);
});

// ------------------------------------------------------------ the owner's view

test('only the owner sees a request\'s commitments, with the shared fields only', async () => {
  const id = await published();
  assert.equal((await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 201);
  const r = await call('GET /api/requests/{id}/commitments', id, undefined, asOwner);
  assert.equal(r.status, 200);
  const [c] = r.body.commitments as Item[];
  assert.equal((r.body.commitments as Item[]).length, 1);
  assert.deepEqual(Object.keys(c).sort(), ['committedAt', 'displayName', 'location', 'responses', 'status', 'summary', 'updatedAt']);
  assert.equal(c.displayName, 'Grace Hopper');
  assert.deepEqual(c.location, { lat: 50, lon: -4 });
  assert.equal(r.body.observersWanted, 3);
  assert.ok(!JSON.stringify(r.body).includes(OBS_MATCH), 'no observer sub');

  assert.equal((await call('GET /api/requests/{id}/commitments', id, undefined, asRival)).status, 404, 'another researcher');
  assert.equal((await call('GET /api/requests/{id}/commitments', id, undefined, asMatch)).status, 403, 'an observer');
  assert.equal((await call('GET /api/requests/{id}/commitments', id, undefined, asAdmin)).status, 403, 'an admin');
  assertNoLocations();
});

// ------------------------------------------------------------ needs-recheck

test('after a confirmed edit the commitment needs a re-check; changing it re-evaluates and settles it, or refuses if it no longer matches', async () => {
  const id = await published();
  assert.equal((await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 201);
  clock += 60_000;
  const edit = await call('PUT /api/requests/{id}', id, { ...request({ constraints: { minAltitudeDeg: 35, darkness: 'nautical' } }), confirm: true }, asOwner);
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.equal(edit.body.recheck, 1);
  const mine = (await call('GET /api/requests/committed', undefined, undefined, asMatch)).body.commitments as Item[];
  assert.equal(mine[0].status, 'needs-recheck');
  // What changed (T-132), for the observer only: the researcher's view has no list.
  assert.deepEqual(mine[0].recheckChanges, [{ field: 'constraints', key: 'minAltitudeDeg', change: 'changed', before: 30, after: 35 }]);
  const shared = ((await call('GET /api/requests/{id}/commitments', id, undefined, asOwner)).body.commitments as Item[])[0];
  assert.equal(shared.status, 'needs-recheck');
  assert.equal(shared.recheckChanges, undefined);

  clock += 60_000;
  const ok = await call('PUT /api/requests/{id}/commitments', id, PAIR, asMatch);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(commitment(id, OBS_MATCH)!.status, 'committed');
  assert.equal(commitment(id, OBS_MATCH)!.recheckSince, undefined);
  assert.equal(commitment(id, OBS_MATCH)!.recheckChanges, undefined, 'settled: the list goes');

  // An edit the pair no longer meets: the re-check is refused and the commitment keeps waiting for one.
  await call('PUT /api/requests/{id}', id, { ...request({ requirements: [{ key: 'apertureMin', value: { mm: 400 }, strength: 'hard' }] }), confirm: true }, asOwner);
  assert.equal(commitment(id, OBS_MATCH)!.status, 'needs-recheck');
  const refused = await call('PUT /api/requests/{id}/commitments', id, PAIR, asMatch);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'not_matching');
  assert.equal(commitment(id, OBS_MATCH)!.status, 'needs-recheck');
  // Only this edit's changes: the earlier ones were settled.
  const left = commitment(id, OBS_MATCH)!.recheckChanges as Item[];
  assert.deepEqual(left[0], { field: 'constraints', key: 'minAltitudeDeg', change: 'changed', before: 35, after: 30 }, 'from the settled version');
  assert.ok(left.some((c) => c.key === 'apertureMin' && c.change === 'added'), 'the list stays until it is settled');

  // Withdrawing removes the list too.
  const gone = await call('POST /api/requests/{id}/commitments/withdraw', id, undefined, asMatch);
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.equal(commitment(id, OBS_MATCH)!.recheckChanges, undefined);
  assert.equal((gone.body.commitment as Item).recheckChanges, undefined);
});

// ------------------------------------------------------------ researcher details (§7)

const researcher = (id: string, opts: CallOpts) => call('GET /api/requests/{id}/researcher', id, undefined, opts);

test('researcher details: a matching observer gets exactly the 👁 fields of the approved application', async () => {
  const id = await published();
  const r = await researcher(id, asMatch);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const details = r.body.researcher as Item;
  assert.deepEqual(Object.keys(details).sort(), ['displayName', ...OBSERVER_FIELDS].sort());
  assert.equal(details.displayName, 'Ada Lovelace');
  assert.equal(details.institution, 'University of Somewhere', 'the approved application, not a later rejected one');
  const text = JSON.stringify(r.body);
  for (const hidden of ['Prof. Hidden Supervisor', 'Reviewers-only note', 'ada@example.org', 'Welcome', OWNER]) assert.ok(!text.includes(hidden), hidden);
  assertNoLocations();
});

test('researcher details: a non-matching observer, a match-if observer, another researcher, an admin and a signed-out visitor are refused', async () => {
  const id = await published();
  for (const [who, opts] of [['no', asNo], ['match-if', asIf], ['another researcher', asRival]] as const) {
    const r = await researcher(id, opts);
    assert.equal(r.status, 403, who);
    assert.equal(r.body.error, 'not_matched', who);
    assert.equal(r.body.researcher, undefined, who);
  }
  assert.equal((await researcher(id, asAdmin)).status, 403, 'admin');
  // Signed out: the route is behind the JWE authorizer, which refuses before the function runs; and the function
  // itself, invoked without an authorizer context, answers nothing about the researcher.
  const template = readFileSync(new URL('../../infrastructure/api.yaml', import.meta.url), 'utf8');
  const route = /RouteKey: GET \/api\/requests\/\{id\}\/researcher\n([\s\S]*?)Target:/.exec(template)?.[1] ?? '';
  assert.match(route, /AuthorizationType: CUSTOM\s*\n\s*AuthorizerId: !Ref JweAuthorizer/);
  const anon = await researcher(id, { noPrincipal: true });
  assert.notEqual(anon.status, 200);
  assert.ok(!JSON.stringify(anon.body).includes('Somewhere'));
  // None of them caused an application read.
  assert.equal(db.calls.filter((c) => c.input.TableName === 'applications').length, 0);
});

test('researcher details: only while the request is published or the observer holds a commitment; recomputed on every call', async () => {
  const id = await published();
  assert.equal((await researcher(id, asMatch)).status, 200);
  // A draft (e.g. unpublished) or a missing request: 404.
  const draft = await created(request({ title: 'Draft' }));
  assert.equal((await researcher(draft, asMatch)).status, 404);
  assert.equal((await researcher(SOME_ID.replace('1', '9'), asMatch)).status, 404);
  assert.equal((await researcher('not-an-id', asMatch)).status, 404);

  // Closed: only with a commitment, and not after withdrawing it.
  assert.equal((await call('POST /api/requests/{id}/commitments', id, PAIR, asMatch)).status, 201);
  assert.equal((await call('POST /api/requests/{id}/close', id, undefined, asOwner)).status, 200);
  assert.equal((await researcher(id, asMatch)).status, 200);
  assert.equal((await researcher(id, asIf)).status, 404, 'closed, no commitment');
  assert.equal((await call('POST /api/requests/{id}/commitments/withdraw', id, undefined, asMatch)).status, 200);
  assert.equal((await researcher(id, asMatch)).status, 404);

  // Recomputed: the observer's site becomes one that no longer matches.
  const live = await published(request({ title: 'Live' }));
  assert.equal((await researcher(live, asMatch)).status, 200);
  const site = db.other.equipment!.find((r) => r.pk === `USER#${OBS_MATCH}` && r.sk === 'SITE#home')!;
  site.locationCiphertext = kms.seal(SOUTH, OBS_MATCH);
  assert.equal((await researcher(live, asMatch)).status, 403);
  assertNoLocations();
});

test('researcher details: 404 when the owner has no approved application', async () => {
  const id = await published();
  db.other.applications = db.other.applications!.filter((r) => r.status !== 'approved');
  assert.equal((await researcher(id, asMatch)).status, 404);
});
