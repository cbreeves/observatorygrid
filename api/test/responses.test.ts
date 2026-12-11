// SPDX-License-Identifier: Apache-2.0
// The responses API (docs/design/request-responses.md §3–§5, §8, §10; T-072): create, license, uploads (presigned PUT,
// multipart, quotas and concurrent reservations), submit and the freeze, researcher access, moderation, the flag,
// and every route's refusals. Against in-memory tables and a fake bucket; presigning is real but local (no AWS).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { awsError, BUCKET, FakeDb, FakeS3, signer, type Item } from './responses-fakes.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { api } from '../src/lib/middleware.ts';
import { partLength, responsesRoutes, UNNAMED_RESEARCHER, type ResponsesDeps } from '../src/handlers/responses.ts';
import { OBSERVATION_LICENSE } from '../../shared/legal/observationLicense.ts';
import { ARCHIVE_OBJECT_NAMES, MAX_FILES_PER_RESPONSE, MAX_RESPONSES_PER_COMMITMENT, OBSERVER_QUOTA_BYTES, PART_BYTES, RESPONSE_QUOTA_BYTES, SINGLE_PUT_MAX_BYTES } from '../../shared/responses/index.ts';

const OWNER = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const RIVAL = '9a8b7c6d-dddd-4eee-8fff-222222222222';
const ADMIN = '5e5e5e5e-eeee-4fff-8aaa-333333333333';
const OBS = '7d7d7d7d-bbbb-4ccc-8ddd-444444444444';
const OTHER_OBS = '6c6c6c6c-bbbb-4ccc-8ddd-555555555555';
const REQ = 'aaaaaaaa-0000-4000-8000-000000000001';
const REQ2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const GiB = 1024 * 1024 * 1024;

const OBSERVER_PERMS = ['authenticated', 'observer'];
const RESEARCHER_PERMS = ['authenticated', 'observer', 'researcher', 'requests:create'];
const ADMIN_PERMS = ['authenticated', 'admin', 'requests:moderate'];

let db: FakeDb;
let s3: FakeS3;
let ids: number;
let bodies: string[];
let logs: string[];
let clockNow: number;
let sent: { to: string; subject: string; text: string }[];
let mailFails = false;
/** The fake Step Functions (T-082): executions started, stopped, and failures to inject. */
let executions: { name: string; input: Item }[];
let stopped: string[];
let analysisConfigured = true;
let startFails: string | undefined;
let stopFails: string | undefined;
const original = { log: console.log, error: console.error };

beforeEach(() => {
  db = new FakeDb();
  s3 = new FakeS3();
  ids = 0;
  bodies = [];
  logs = [];
  clockNow = NOW;
  sent = [];
  mailFails = false;
  executions = [];
  stopped = [];
  analysisConfigured = true;
  startFails = undefined;
  stopFails = undefined;
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async () => {});
  console.log = (...args: unknown[]) => void logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  seed();
});

afterEach(() => {
  console.log = original.log;
  console.error = original.error;
  setUsageWriter(undefined);
  delete process.env.USAGE_TABLE;
});

function deps(): ResponsesDeps {
  return {
    db: db.client,
    tables: { responses: 'responses', requests: 'requests', profile: 'profiles', applications: 'applications', authz: 'authz' },
    s3,
    presign: (command, options) => getSignedUrl(signer, command as PutObjectCommand, options),
    bucket: BUCKET,
    mailer: {
      client: {
        send: async (cmd: unknown) => {
          if (mailFails) throw Object.assign(new Error('SES down'), { name: 'MessageRejected' });
          const input = (cmd as { input: { Destination: { ToAddresses: string[] }; Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } } } }).input;
          sent.push({ to: input.Destination.ToAddresses[0], subject: input.Content.Simple.Subject.Data, text: input.Content.Simple.Body.Text.Data });
          return {};
        },
      },
      from: 'ObservatoryGrid <no-reply@example.test>',
      configurationSet: 'cfg',
      siteOrigin: 'https://example.test',
    },
    analysis: {
      get configured() { return analysisConfigured; },
      start: async (name, input) => {
        if (!analysisConfigured) return 'unconfigured';
        if (startFails) throw awsError(startFails);
        if (executions.some((e) => e.name === name)) return 'exists';
        executions.push({ name, input: { ...input } });
        return 'started';
      },
      stop: async (name) => {
        if (stopFails) throw awsError(stopFails);
        stopped.push(name);
      },
    },
    clock: () => clockNow,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  };
}

const ROUTES = responsesRoutes(deps);
const handler = api(ROUTES);

// ------------------------------------------------------------ fixtures

const WINDOWS = [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-21T01:00:00Z' }];

function request(id: string, ownerSub: string, status = 'published'): Item {
  return {
    pk: `REQ#${id}`, sk: 'META', id, ownerSub, status, version: 1,
    data: { title: `Request ${id.slice(-1)}`, time: { mode: 'windows', windows: WINDOWS }, requirements: [], targets: [{ name: 'WASP-12' }] },
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', publishedAt: '2026-12-01T00:00:00.000Z',
  };
}

function commitment(id: string, sub: string, status = 'committed', name = 'Grace Hopper'): Item {
  return {
    pk: `REQ#${id}`, sk: `COMMIT#${sub}`, requestId: id, observerSub: sub, displayName: name, trainId: 't1', siteId: 'home',
    summary: { focalRatio: 10, filters: ['R'] }, location: { lat: 50, lon: -4 }, status, committedAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z', responses: 0,
  };
}

function seed() {
  db.tables.requests.push(request(REQ, OWNER), commitment(REQ, OBS), commitment(REQ, OTHER_OBS, 'committed', 'Edwin'), request(REQ2, RIVAL));
  db.tables.profiles.push(
    { sub: OWNER, givenName: 'Ada', familyName: 'Lovelace', email: 'ada@example.org' },
    { sub: OBS, givenName: 'Grace', familyName: 'Hopper', email: 'grace@example.org' },
  );
  db.tables.applications.push(
    { pk: `USER#${OWNER}`, sk: 'APP#2026-11-01T00:00:00.000Z#a1', id: 'a1', status: 'rejected', createdAt: '2026-11-01T00:00:00.000Z', form: { institution: 'Old place', institutionKind: 'university' } },
    { pk: `USER#${OWNER}`, sk: 'APP#2026-11-20T00:00:00.000Z#a2', id: 'a2', status: 'approved', createdAt: '2026-11-20T00:00:00.000Z', form: { institution: 'University of Somewhere', institutionKind: 'university', supervisor: 'Hidden' } },
  );
}

// ------------------------------------------------------------ calls

interface Caller {
  sub?: string;
  permissions?: string[];
  features?: string;
  noPrincipal?: boolean;
}

const asObs: Caller = { sub: OBS, permissions: OBSERVER_PERMS };
const asOtherObs: Caller = { sub: OTHER_OBS, permissions: OBSERVER_PERMS };
const asOwner: Caller = { sub: OWNER, permissions: RESEARCHER_PERMS };
const asRival: Caller = { sub: RIVAL, permissions: RESEARCHER_PERMS };
const asAdmin: Caller = { sub: ADMIN, permissions: ADMIN_PERMS };
const asPlain: Caller = { sub: '1b1b1b1b-0000-4000-8000-999999999999', permissions: ['authenticated'] };

async function call(routeKey: string, params: Record<string, string> | undefined, body: unknown, who: Caller) {
  const event = {
    routeKey,
    headers: {},
    pathParameters: params,
    body: body === undefined ? undefined : JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: who.noPrincipal
      ? {}
      : { authorizer: { lambda: { sub: who.sub, username: 'u', permissions: (who.permissions ?? []).join(' '), features: who.features ?? 'responses requests' } } },
  } as unknown as APIGatewayProxyEventV2;
  const result = await handler(event);
  bodies.push(String(result.body));
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item };
}

/** `call` with a query string. */
async function callQ(routeKey: string, params: Record<string, string>, query: Record<string, string>, who: Caller) {
  const event = {
    routeKey, headers: {}, pathParameters: params, queryStringParameters: query, isBase64Encoded: false,
    requestContext: { authorizer: { lambda: { sub: who.sub, username: 'u', permissions: (who.permissions ?? []).join(' '), features: who.features ?? 'responses requests' } } },
  } as unknown as APIGatewayProxyEventV2;
  const result = await handler(event);
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item };
}

async function createResponse(who = asObs, body: Item = { night: { kind: 'window', index: 0 }, mode: 'frames' }, rid = REQ): Promise<string> {
  const r = await call('POST /api/requests/{id}/responses', { id: rid }, body, who);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return String((r.body.response as Item).id);
}

async function license(id: string, who = asObs) {
  const r = await call('POST /api/responses/{id}/license', { id }, { version: OBSERVATION_LICENSE.version }, who);
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

async function licensed(who = asObs, mode = 'frames'): Promise<string> {
  const id = await createResponse(who, { night: { kind: 'window', index: 0 }, mode });
  await license(id, who);
  return id;
}

const FRAME = { category: 'science', group: 'WASP-12/R', name: 'light_001.fits', bytes: 1000 };

async function start(id: string, file: Item = FRAME, who = asObs) {
  return call('POST /api/responses/{id}/uploads', { id }, file, who);
}

/** Starts a single-PUT upload, "uploads" it and completes it; returns the file id. */
async function uploaded(id: string, file: Item = FRAME, who = asObs): Promise<string> {
  const s = await start(id, file, who);
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const u = s.body.upload as Item;
  s3.put(keyOfUpload(id, String(u.id)), Number(file.bytes));
  const c = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, who);
  assert.equal(c.status, 201, JSON.stringify(c.body));
  return String((c.body.file as Item).id);
}

const keyPart = (id: string) => id.split('.')[1];
function keyOfUpload(id: string, uid: string): string {
  return String(db.find('responses', { pk: `REQ#${id.split('.')[0]}`, sk: `UPLOAD#${keyPart(id)}#${uid}` })!.s3Key);
}
const responseItem = (id: string) => db.find('responses', { pk: `REQ#${id.split('.')[0]}`, sk: `RESP#${keyPart(id)}` });
const quota = (sub = OBS) => db.find('responses', { pk: `OBS#${sub}`, sk: 'QUOTA' });

/** Inspection as T-074 will store it. */
function inspect(id: string, fileId: string, inspection: Item) {
  db.find('responses', { pk: `REQ#${id.split('.')[0]}`, sk: `FILE#${keyPart(id)}#${fileId}` })!.inspection = inspection;
}

async function submitted(who = asObs): Promise<string> {
  const id = await licensed(who);
  await uploaded(id, FRAME, who);
  const r = await call('POST /api/responses/{id}/submit', { id }, undefined, who);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return id;
}

const ALL_ROUTES = Object.keys(ROUTES).sort();
const SOME_UID = '00000000-0000-4000-8000-0000000000ff';

/** Path parameters for any route, pointing at `id`'s response and request. */
function paramsFor(route: string, id: string, extra: Item = {}): Record<string, string> {
  const params: Record<string, string> = { id: route.startsWith('POST /api/requests/') || route.startsWith('GET /api/requests/') ? id.split('.')[0] : id };
  if (route.includes('{uid}')) params.uid = String(extra.uid ?? SOME_UID);
  if (route.includes('{cid}')) params.cid = String(extra.cid ?? `${'1'.repeat(13)}-${SOME_UID}`);
  if (route.includes('{fid}')) params.fid = String(extra.fid ?? SOME_UID);
  return params;
}

function bodyFor(route: string): Item | undefined {
  if (route.endsWith('/license')) return { version: OBSERVATION_LICENSE.version };
  if (route.endsWith('/uploads')) return FRAME;
  if (route.endsWith('/parts') && route.startsWith('POST')) return { partNumbers: [1] };
  if (route.endsWith('/remove') || route.endsWith('/rerun')) return { reason: 'abuse' };
  if (route === 'POST /api/responses/{id}/comments') return { text: 'hello' };
  if (route === 'POST /api/requests/{id}/responses') return { night: { kind: 'window', index: 0 }, mode: 'frames' };
  if (route === 'PUT /api/responses/{id}') return { note: 'x' };
  return undefined;
}

// ------------------------------------------------------------ the flag and refusals on every route

test('the routes are the design\'s §10 routes, all behind the responses flag', () => {
  assert.deepEqual(ALL_ROUTES, [
    'DELETE /api/responses/{id}',
    'DELETE /api/responses/{id}/comments/{cid}',
    'DELETE /api/responses/{id}/files/{fid}',
    'DELETE /api/responses/{id}/uploads/{uid}',
    'GET /api/admin/requests/{id}/responses',
    'GET /api/requests/{id}/responses',
    'GET /api/responses/mine',
    'GET /api/responses/{id}',
    'GET /api/responses/{id}/analysis',
    'GET /api/responses/{id}/comments',
    'GET /api/responses/{id}/photometry',
    'GET /api/responses/{id}/uploads/{uid}/parts',
    'POST /api/requests/{id}/responses',
    'POST /api/responses/{id}/analysis/rerun',
    'POST /api/responses/{id}/comments',
    'POST /api/responses/{id}/files/{fid}/inspect',
    'POST /api/responses/{id}/license',
    'POST /api/responses/{id}/received',
    'POST /api/responses/{id}/remove',
    'POST /api/responses/{id}/submit',
    'POST /api/responses/{id}/uploads',
    'POST /api/responses/{id}/uploads/{uid}/complete',
    'POST /api/responses/{id}/uploads/{uid}/parts',
    'PUT /api/responses/{id}',
  ]);
  for (const r of Object.values(ROUTES)) {
    assert.equal(r.flag, 'responses');
    assert.ok(r.auth, 'every route needs a principal');
  }
});

test('flag off: every route answers 404 before reading anything', async () => {
  const id = await licensed();
  const reads = db.calls.length;
  for (const route of ALL_ROUTES) {
    for (const who of [asObs, asOwner, asAdmin]) {
      const r = await call(route, paramsFor(route, id), bodyFor(route), { ...who, features: 'requests' });
      assert.equal(r.status, 404, `${route} ${who.sub}`);
      assert.equal(r.body.error, 'not_found');
    }
  }
  assert.equal(db.calls.length, reads);
  assert.equal(s3.calls.length, 0);
});

test('signed out: every route is behind the JWE authorizer, and the function alone serves nothing', async () => {
  const template = readFileSync(new URL('../../infrastructure/api.yaml', import.meta.url), 'utf8');
  const id = await submitted();
  const snapshot = JSON.stringify(db.tables);
  for (const route of ALL_ROUTES) {
    const block = new RegExp(`RouteKey: ${route.replace(/[{}/]/g, (c) => `\\${c}`)}\\n([\\s\\S]*?)Target: !Sub integrations/\\$\\{ResponsesIntegration\\}`).exec(template);
    assert.ok(block, `${route} is in api.yaml with the responses integration`);
    assert.match(block[1], /AuthorizationType: CUSTOM\s*\n\s*AuthorizerId: !Ref JweAuthorizer/, route);
    const r = await call(route, paramsFor(route, id), bodyFor(route), { noPrincipal: true });
    assert.ok(r.status !== undefined && r.status >= 400, route);
  }
  assert.equal(JSON.stringify(db.tables), snapshot);
});

test('a signed-in user without observer, requests:create or requests:moderate is refused on every route (403)', async () => {
  const id = await submitted();
  const snapshot = JSON.stringify(db.tables);
  for (const route of ALL_ROUTES) {
    const r = await call(route, paramsFor(route, id), bodyFor(route), asPlain);
    assert.equal(r.status, 403, route);
  }
  assert.equal(JSON.stringify(db.tables), snapshot);
});

test('another observer, another researcher and an admin without the route\'s permission are refused on every route (403/404) and change nothing', async () => {
  // A licensed response with a file and an upload in progress, and a submitted one.
  const open = await licensed();
  const fid = await uploaded(open, { ...FRAME, name: 'a.fits' });
  const up = (await start(open, { ...FRAME, name: 'b.fits' })).body.upload as Item;
  const done = await submitted();
  const snapshot = JSON.stringify(db.tables);
  const objects = JSON.stringify([...s3.objects]);
  const callers: [string, Caller][] = [['other observer', asOtherObs], ['other researcher', asRival], ['admin', asAdmin]];
  for (const id of [open, done]) {
    for (const route of ALL_ROUTES) {
      if (route === 'GET /api/responses/mine') continue; // the caller's own list: below
      for (const [label, who] of callers) {
        // The moderator routes are the admin's own; another observer creating their own response is not a refusal.
        if ((route === 'POST /api/responses/{id}/remove' || route === 'POST /api/responses/{id}/analysis/rerun') && who === asAdmin) continue;
        if (route === 'POST /api/requests/{id}/responses' && who === asOtherObs) continue;
        const r = await call(route, paramsFor(route, id, { uid: up.id, fid }), bodyFor(route), who);
        assert.ok(r.status === 403 || r.status === 404, `${label} ${route}: ${r.status} ${JSON.stringify(r.body)}`);
        assert.ok(!JSON.stringify(r.body).includes('light_001') && !JSON.stringify(r.body).includes('Grace'), `${label} ${route} leaks`);
      }
    }
  }
  assert.equal(JSON.stringify(db.tables), snapshot);
  assert.equal(JSON.stringify([...s3.objects]), objects);
  // Others' lists hold nothing of OBS's.
  assert.deepEqual((await call('GET /api/responses/mine', undefined, undefined, asOtherObs)).body.responses, []);
  // A researcher who isn't the request's owner sees neither the list nor the response.
  assert.equal((await call('GET /api/requests/{id}/responses', { id: REQ }, undefined, asRival)).status, 404);
  // A malformed id is 404 too.
  for (const bad of ['x', `${REQ}`, `${REQ}.${REQ}.x`, `../${REQ}`]) {
    assert.equal((await call('GET /api/responses/{id}', { id: bad }, undefined, asObs)).status, 404, bad);
  }
});

// ------------------------------------------------------------ create

test('create: only for the caller\'s own active commitment, with a valid night and mode', async () => {
  const r = await call('POST /api/requests/{id}/responses', { id: REQ }, { night: { kind: 'date', date: '2026-12-20' }, mode: 'zip' }, asObs);
  assert.equal(r.status, 201);
  const response = r.body.response as Item;
  assert.match(String(response.id), new RegExp(`^${REQ}\\.[0-9a-f-]{36}$`));
  assert.equal(response.status, 'draft');
  assert.equal(response.observerName, 'Grace Hopper', 'the name on the commitment');
  assert.deepEqual(response.siteRegion, { lat: 50, lon: -4 }, 'the rounded region, as on the commitment');
  assert.deepEqual(response.trainSummary, { focalRatio: 10, filters: ['R'] });
  assert.equal(response.observerSub, undefined);
  assert.equal(responseItem(String(response.id))!.observerSub, OBS);

  // No commitment, a withdrawn one, a missing request: 404.
  db.tables.requests.push(request('aaaaaaaa-0000-4000-8000-000000000003', OWNER));
  assert.equal((await call('POST /api/requests/{id}/responses', { id: 'aaaaaaaa-0000-4000-8000-000000000003' }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asObs)).status, 404);
  db.find('requests', { pk: `REQ#${REQ}`, sk: `COMMIT#${OTHER_OBS}` })!.status = 'withdrawn';
  assert.equal((await call('POST /api/requests/{id}/responses', { id: REQ }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asOtherObs)).status, 404);
  assert.equal((await call('POST /api/requests/{id}/responses', { id: 'aaaaaaaa-0000-4000-8000-00000000000f' }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asObs)).status, 404);
  assert.equal((await call('POST /api/requests/{id}/responses', { id: 'not-a-uuid' }, {}, asObs)).status, 404);
  // A cancelled request takes no responses.
  db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!.status = 'cancelled';
  assert.equal((await call('POST /api/requests/{id}/responses', { id: REQ }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asObs)).body.error, 'not_open');
  db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!.status = 'closed';
  // Invalid night or mode, unknown fields.
  for (const body of [
    { night: { kind: 'window', index: 1 }, mode: 'frames' },
    { night: { kind: 'date', date: '2026-02-30' }, mode: 'frames' },
    { night: 'tonight', mode: 'frames' },
    { night: { kind: 'window', index: 0 }, mode: 'tar' },
    { night: { kind: 'window', index: 0 }, mode: 'frames', observerSub: OWNER },
  ]) {
    const bad = await call('POST /api/requests/{id}/responses', { id: REQ }, body, asObs);
    assert.equal(bad.status, 400, JSON.stringify(body));
    assert.equal(bad.body.error, 'invalid');
  }
  // A closed request still takes responses.
  assert.equal((await call('POST /api/requests/{id}/responses', { id: REQ }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asObs)).status, 201);
});

// ------------------------------------------------------------ license

test('license: the current version only, once; it records the version, time and the grantees from the approved application', async () => {
  const id = await createResponse();
  for (const version of ['2020-01-01', undefined, 7]) {
    const r = await call('POST /api/responses/{id}/license', { id }, { version }, asObs);
    assert.equal(r.status, 409, String(version));
    assert.equal(r.body.error, 'license_version');
    assert.equal(r.body.version, OBSERVATION_LICENSE.version);
  }
  assert.equal(responseItem(id)!.status, 'draft');
  await license(id);
  assert.deepEqual(responseItem(id)!.license, {
    version: OBSERVATION_LICENSE.version,
    acceptedAt: new Date(NOW).toISOString(),
    grantees: { researcherName: 'Ada Lovelace', institution: 'University of Somewhere' },
  });
  assert.equal(responseItem(id)!.status, 'licensed');
  const again = await call('POST /api/responses/{id}/license', { id }, { version: OBSERVATION_LICENSE.version }, asObs);
  assert.equal(again.body.error, 'already_licensed');
  // Not another observer's to accept.
  const other = await createResponse(asOtherObs);
  assert.equal((await call('POST /api/responses/{id}/license', { id: other }, { version: OBSERVATION_LICENSE.version }, asObs)).status, 404);
});

test('license: a researcher without a profile name or an institution is named generically', async () => {
  db.tables.profiles = [];
  db.tables.applications = [];
  const id = await licensed();
  assert.deepEqual((responseItem(id)!.license as Item).grantees, { researcherName: UNNAMED_RESEARCHER });
});

// ------------------------------------------------------------ uploads

test('upload before the license is refused', async () => {
  const id = await createResponse();
  const r = await start(id);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'license_required');
  assert.equal(quota(), undefined, 'nothing reserved');
  assert.equal(s3.calls.length, 0);
});

test('a single PUT: presigned for the bucket, under the response\'s prefix, 15 minutes, with the exact Content-Length signed', async () => {
  const id = await licensed();
  const r = await start(id, { ...FRAME, bytes: 123_456 });
  assert.equal(r.status, 201);
  const u = r.body.upload as Item;
  assert.equal(u.kind, 'put');
  assert.equal(u.method, 'PUT');
  assert.deepEqual(u.headers, { 'Content-Length': '123456' });
  const url = new URL(String(u.url));
  assert.equal(url.protocol, 'https:');
  assert.equal(url.hostname, `${BUCKET}.s3.eu-west-2.amazonaws.com`);
  const [requestId, key] = id.split('.');
  const path = decodeURIComponent(url.pathname);
  assert.ok(path.startsWith(`/responses/${requestId}/${key}/science/WASP-12/R/`), path);
  assert.match(path, /\/[0-9a-f-]{36}-light_001\.fits$/);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
  assert.deepEqual(url.searchParams.get('X-Amz-SignedHeaders')?.split(';').sort(), ['content-length', 'host']);
  assert.ok(url.searchParams.get('X-Amz-Signature'));
  assert.equal(url.searchParams.get('x-id'), 'PutObject');
  // Reserved against both quotas, recorded as in progress.
  // A new quota item joins the retention index for its weekly check (T-124): created + 7 days.
  const check = { retainBucket: 'QUOTA', retainUntil: '2026-12-28T12:00:00.000Z' };
  assert.deepEqual(quota(), { pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: 123_456, reservedBytes: 123_456, storedBytes: 0, ...check });
  assert.equal(responseItem(id)!.uploads, 1);
  assert.equal(responseItem(id)!.usedBytes, 123_456);

  // Complete: the object arrived with the declared size and becomes a file; the reservation is settled.
  s3.put(path.slice(1), 123_456);
  const c = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, asObs);
  assert.equal(c.status, 201);
  assert.deepEqual(Object.keys(c.body.file as Item).sort(), ['bytes', 'category', 'group', 'id', 'name', 'uploadedAt', 'warnings']);
  assert.deepEqual(quota(), { pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: 123_456, reservedBytes: 0, storedBytes: 123_456, ...check });
  const resp = responseItem(id)!;
  assert.deepEqual([resp.uploads, resp.fileCount, resp.bytes, resp.usedBytes, resp.reservedBytes], [0, 1, 123_456, 123_456, 0]);
  // Completing again finds nothing to complete.
  assert.equal((await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, asObs)).status, 404);
});

test('complete: refused until the object arrives; an object larger than declared is deleted and the reservation released', async () => {
  const id = await licensed();
  const u = (await start(id)).body.upload as Item;
  const early = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, asObs);
  assert.equal(early.status, 409);
  assert.equal(early.body.error, 'upload_incomplete');
  const key = keyOfUpload(id, String(u.id));
  s3.put(key, FRAME.bytes + 1);
  const big = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, asObs);
  assert.equal(big.status, 409);
  assert.equal(big.body.error, 'size_mismatch');
  assert.equal(s3.objects.has(key), false, 'deleted');
  assert.deepEqual([quota()!.usedBytes, quota()!.reservedBytes, quota()!.storedBytes], [0, 0, 0]);
  assert.deepEqual([responseItem(id)!.uploads, responseItem(id)!.usedBytes, responseItem(id)!.fileCount], [0, 0, 0]);
});

test('complete: a missing object answers 409 upload_incomplete also when S3 says 403 (no ListBucket on the key); a real 403 stays an error', async () => {
  const id = await licensed();
  const u = (await start(id)).body.upload as Item;
  const key = keyOfUpload(id, String(u.id));
  // S3 answers HeadObject on a missing key with 403 to a role whose ListBucket doesn't cover it (T-124).
  s3.missingIsForbidden = true;
  const early = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, asObs);
  assert.equal(early.status, 409, JSON.stringify(early.body));
  assert.equal(early.body.error, 'upload_incomplete');
  // Confirmed by listing that key only (ResponsesRole's ListBucket is limited to responses/).
  const lists = s3.calls.filter((c) => c.name === 'ListObjectsV2Command');
  assert.deepEqual(lists.map((c) => [c.input.Prefix, c.input.MaxKeys]), [[key, 1]]);
  // The reservation stands: the browser uploads and completes again.
  assert.deepEqual([responseItem(id)!.uploads, quota()!.reservedBytes], [1, FRAME.bytes]);
  // The object is there but HeadObject is refused: a permission problem, not "not arrived yet".
  s3.put(key, FRAME.bytes);
  s3.headForbidden.add(key);
  const denied = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, asObs);
  assert.equal(denied.status, 500);
  assert.equal(responseItem(id)!.fileCount, 0);
  s3.headForbidden.clear();
  assert.equal((await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String(u.id) }, {}, asObs)).status, 201);
});

test('caps (T-124): at most 20 responses per commitment; deleting an unsubmitted one frees a place', async () => {
  const mine: string[] = [];
  for (let i = 0; i < MAX_RESPONSES_PER_COMMITMENT; i++) mine.push(await createResponse());
  const over = await call('POST /api/requests/{id}/responses', { id: REQ }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asObs);
  assert.equal(over.status, 409);
  assert.equal(over.body.error, 'too_many_responses');
  assert.match(String(over.body.message), /at most 20 responses/);
  // Another observer's count is their own.
  assert.equal((await call('POST /api/requests/{id}/responses', { id: REQ }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asOtherObs)).status, 201);
  assert.equal((await call('DELETE /api/responses/{id}', { id: mine[0] }, undefined, asObs)).status, 200);
  await createResponse();
});

test('caps (T-124): concurrent creates never leave more than 20 responses on a commitment', async () => {
  for (let i = 0; i < MAX_RESPONSES_PER_COMMITMENT - 1; i++) await createResponse();
  const body = { night: { kind: 'window', index: 0 }, mode: 'frames' };
  const both = await Promise.all([0, 1].map(() => call('POST /api/requests/{id}/responses', { id: REQ }, body, asObs)));
  const created = both.filter((r) => r.status === 201).length;
  for (const r of both) if (r.status !== 201) assert.equal(r.body.error, 'too_many_responses');
  const stored = db.tables.responses.filter((i) => String(i.sk).startsWith('RESP#') && i.observerSub === OBS).length;
  assert.ok(stored <= MAX_RESPONSES_PER_COMMITMENT, `${stored} stored`);
  assert.equal(stored, MAX_RESPONSES_PER_COMMITMENT - 1 + created);
});

test('caps (T-124): at most 10,000 files per response, completed and in progress together', async () => {
  const id = await licensed();
  // Near the cap: one place left.
  Object.assign(responseItem(id)!, { fileCount: MAX_FILES_PER_RESPONSE - 1 });
  const last = await start(id);
  assert.equal(last.status, 201);
  const full = await start(id, { ...FRAME, name: 'light_002.fits' });
  assert.equal(full.status, 409);
  assert.equal(full.body.error, 'too_many_files');
  assert.match(String(full.body.message), /10,000 files/);
  // The refused start reserved nothing.
  assert.deepEqual([responseItem(id)!.uploads, quota()!.reservedBytes], [1, FRAME.bytes]);
  // Concurrent starts near the cap took the response past it meanwhile: completing refuses, deletes the object and
  // releases the reservation, so the response never holds more than the cap.
  const key = keyOfUpload(id, String((last.body.upload as Item).id));
  s3.put(key, FRAME.bytes);
  Object.assign(responseItem(id)!, { fileCount: MAX_FILES_PER_RESPONSE });
  const c = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid: String((last.body.upload as Item).id) }, {}, asObs);
  assert.equal(c.status, 409);
  assert.equal(c.body.error, 'too_many_files');
  assert.equal(s3.objects.has(key), false);
  assert.deepEqual([responseItem(id)!.fileCount, responseItem(id)!.uploads, responseItem(id)!.reservedBytes, quota()!.reservedBytes], [MAX_FILES_PER_RESPONSE, 0, 0, 0]);
  // The reservation's transaction itself also refuses at the cap (a start whose read was stale).
  Object.assign(responseItem(id)!, { fileCount: MAX_FILES_PER_RESPONSE - 1 });
  db.before = (name) => {
    if (name === 'TransactWriteCommand') {
      Object.assign(responseItem(id)!, { fileCount: MAX_FILES_PER_RESPONSE });
      db.before = undefined;
    }
  };
  const stale = await start(id, { ...FRAME, name: 'light_003.fits' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'too_many_files');
  assert.equal(responseItem(id)!.uploads, 0);
});

test('multipart: zips and files over 100 MB; part URLs signed with each part\'s exact length; resume; complete with every part', async () => {
  const id = await licensed();
  const bytes = 2 * PART_BYTES + 5;
  const r = await start(id, { ...FRAME, name: 'big.fits', bytes });
  assert.equal(r.status, 201);
  const u = r.body.upload as Item;
  assert.equal(u.kind, 'multipart');
  assert.equal(u.parts, 3);
  assert.equal(u.partBytes, PART_BYTES);
  assert.equal(u.url, undefined);
  const uid = String(u.id);
  const mpu = String(db.find('responses', { pk: `REQ#${REQ}`, sk: `UPLOAD#${keyPart(id)}#${uid}` })!.s3UploadId);

  const p = await call('POST /api/responses/{id}/uploads/{uid}/parts', { id, uid }, { partNumbers: [1, 3] }, asObs);
  assert.equal(p.status, 200);
  const parts = p.body.parts as Item[];
  assert.deepEqual(parts.map((x) => [x.partNumber, x.bytes]), [[1, PART_BYTES], [3, 5]]);
  for (const part of parts) {
    const url = new URL(String(part.url));
    assert.equal(url.hostname, `${BUCKET}.s3.eu-west-2.amazonaws.com`);
    assert.ok(decodeURIComponent(url.pathname).startsWith(`/responses/${REQ}/${keyPart(id)}/`));
    assert.equal(url.searchParams.get('uploadId'), mpu);
    assert.equal(url.searchParams.get('partNumber'), String(part.partNumber));
    assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
    assert.ok(url.searchParams.get('X-Amz-SignedHeaders')?.split(';').includes('content-length'));
  }
  assert.equal(partLength({ bytes, partBytes: PART_BYTES, parts: 3 }, 2), PART_BYTES);
  // At most 100 per call, in range.
  for (const bad of [[], [0], [4], Array.from({ length: 101 }, (_, i) => i + 1), ['1']]) {
    assert.equal((await call('POST /api/responses/{id}/uploads/{uid}/parts', { id, uid }, { partNumbers: bad }, asObs)).status, 400, JSON.stringify(bad));
  }

  // The browser uploads two parts, drops, and asks which arrived.
  const e1 = s3.putPart(mpu, 1, PART_BYTES);
  const e3 = s3.putPart(mpu, 3, 5);
  const listed = await call('GET /api/responses/{id}/uploads/{uid}/parts', { id, uid }, undefined, asObs);
  assert.deepEqual((listed.body.parts as Item[]).map((x) => x.partNumber), [1, 3]);
  // Completing without every part is refused; with them, the object is assembled and settled.
  assert.equal((await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, { parts: [{ partNumber: 1, etag: e1 }, { partNumber: 3, etag: e3 }] }, asObs)).status, 400);
  const bogus = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, { parts: [{ partNumber: 1, etag: e1 }, { partNumber: 2, etag: '"nope"' }, { partNumber: 3, etag: e3 }] }, asObs);
  assert.equal(bogus.body.error, 'upload_incomplete');
  const e2 = s3.putPart(mpu, 2, PART_BYTES);
  const done = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, { parts: [{ partNumber: 3, etag: e3 }, { partNumber: 1, etag: e1 }, { partNumber: 2, etag: e2 }] }, asObs);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(responseItem(id)!.bytes, bytes);
  assert.deepEqual([quota()!.usedBytes, quota()!.storedBytes, quota()!.reservedBytes], [bytes, bytes, 0]);

  // Every zip is multipart, even a small one, and zip mode takes exactly one file.
  const zip = await licensed(asObs, 'zip');
  const z = await start(zip, { category: 'ignored', group: '', name: 'night.zip', bytes: 10 });
  assert.equal((z.body.upload as Item).kind, 'multipart');
  assert.equal((z.body.upload as Item).name, 'archive.zip');
  assert.equal((await start(zip, { category: 'ignored', group: '', name: 'second.zip', bytes: 10 })).body.error, 'zip_one_file');
  assert.equal((await start(zip, { ...FRAME })).status, 400, 'zip mode takes only a .zip');
  // A single-PUT upload has no parts.
  const small = (await start(id, { ...FRAME, bytes: SINGLE_PUT_MAX_BYTES })).body.upload as Item;
  assert.equal(small.kind, 'put');
  assert.equal((await call('POST /api/responses/{id}/uploads/{uid}/parts', { id, uid: String(small.id) }, { partNumbers: [1] }, asObs)).body.error, 'not_multipart');
});

test('abort releases the reservation and stops the upload on S3', async () => {
  const id = await licensed();
  const u = (await start(id, { ...FRAME, bytes: 3 * PART_BYTES })).body.upload as Item;
  const mpu = String(db.find('responses', { pk: `REQ#${REQ}`, sk: `UPLOAD#${keyPart(id)}#${u.id}` })!.s3UploadId);
  assert.equal(quota()!.reservedBytes, 3 * PART_BYTES);
  const r = await call('DELETE /api/responses/{id}/uploads/{uid}', { id, uid: String(u.id) }, undefined, asObs);
  assert.equal(r.status, 200);
  assert.equal(s3.uploads.has(mpu), false);
  assert.deepEqual([quota()!.usedBytes, quota()!.reservedBytes], [0, 0]);
  assert.deepEqual([responseItem(id)!.uploads, responseItem(id)!.usedBytes, responseItem(id)!.reservedBytes], [0, 0, 0]);
  assert.equal((await call('DELETE /api/responses/{id}/uploads/{uid}', { id, uid: String(u.id) }, undefined, asObs)).status, 404);
});

test('upload validation: names, categories and sizes follow the shared rules', async () => {
  const id = await licensed();
  for (const file of [
    { ...FRAME, name: 'setup.exe' },
    { ...FRAME, name: 'notes.txt' },
    { ...FRAME, category: 'selfies' },
    { ...FRAME, group: '' },
    { ...FRAME, bytes: 0 },
    { ...FRAME, bytes: -5 },
    { ...FRAME, bytes: 1.5 },
    { ...FRAME, bytes: RESPONSE_QUOTA_BYTES + 1 },
    { ...FRAME, master: true },
  ]) {
    const r = await start(id, file);
    assert.equal(r.status, 400, JSON.stringify(file));
    assert.equal(r.body.error, 'invalid');
  }
  assert.equal(quota(), undefined);
  // Names are sanitized into the key; nothing outside the response's prefix can be reached.
  const r = await start(id, { category: 'other', group: '../../x', name: '../../../etc/passwd.log', bytes: 5 });
  assert.equal(r.status, 201);
  const key = keyOfUpload(id, String((r.body.upload as Item).id));
  assert.ok(key.startsWith(`responses/${REQ}/${keyPart(id)}/other/`), key);
  assert.ok(!key.includes('..'), key);
});

// ------------------------------------------------------------ quotas

test('quota boundaries: exactly 1 TB per observer and 200 GB per response fit; one byte more does not', async () => {
  const a = await licensed();
  // The observer already stores 1 TB − 150 GiB elsewhere.
  db.tables.responses.push({ pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: OBSERVER_QUOTA_BYTES - 150 * GiB, storedBytes: OBSERVER_QUOTA_BYTES - 150 * GiB, reservedBytes: 0 });
  const over = await start(a, { ...FRAME, bytes: 150 * GiB + 1 });
  assert.equal(over.status, 409);
  assert.equal(over.body.error, 'quota');
  assert.equal(responseItem(a)!.usedBytes, 0, 'nothing reserved on the response either');
  const exact = await start(a, { ...FRAME, bytes: 150 * GiB });
  assert.equal(exact.status, 201);
  assert.equal(quota()!.usedBytes, OBSERVER_QUOTA_BYTES);
  assert.equal((await start(a, { ...FRAME, name: 'one-more.fits', bytes: 1 })).body.error, 'quota');

  // Per response: 200 GB.
  db.tables.responses.find((i) => i.sk === 'QUOTA')!.usedBytes = 0;
  const b = await licensed();
  assert.equal((await start(b, { ...FRAME, bytes: 120 * GiB })).status, 201);
  const past = await start(b, { ...FRAME, name: 'b.fits', bytes: 80 * GiB + 1 });
  assert.equal(past.status, 409);
  assert.equal(past.body.error, 'response_quota');
  assert.equal((await start(b, { ...FRAME, name: 'b.fits', bytes: 80 * GiB })).status, 201);
  assert.equal(responseItem(b)!.usedBytes, RESPONSE_QUOTA_BYTES);
});

test('concurrent reservations cannot overshoot either quota: of two that fit only alone, one wins', async () => {
  // The observer quota: 100 GiB left, two responses each asking for 60 GiB at once.
  const a = await licensed();
  const b = await licensed();
  db.tables.responses.push({ pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: OBSERVER_QUOTA_BYTES - 100 * GiB, storedBytes: OBSERVER_QUOTA_BYTES - 100 * GiB, reservedBytes: 0 });
  const before = db.calls.length;
  const results = await Promise.all([start(a, { ...FRAME, bytes: 60 * GiB }), start(b, { ...FRAME, bytes: 60 * GiB })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  assert.equal(results.find((r) => r.status === 409)!.body.error, 'quota');
  // Both passed the checks on what they read, and both tried their transaction: the condition decided.
  assert.equal(db.calls.slice(before).filter((c) => c.name === 'TransactWriteCommand').length, 2);
  assert.equal(quota()!.usedBytes, OBSERVER_QUOTA_BYTES - 40 * GiB);

  // The response quota: 200 GiB, two uploads of 120 GiB to the same response at once.
  db.tables.responses.find((i) => i.sk === 'QUOTA')!.usedBytes = 0;
  const c = await licensed();
  const two = await Promise.all([start(c, { ...FRAME, bytes: 120 * GiB }), start(c, { ...FRAME, name: 'x.fits', bytes: 120 * GiB })]);
  assert.deepEqual(two.map((r) => r.status).sort(), [201, 409]);
  assert.equal(two.find((r) => r.status === 409)!.body.error, 'response_quota');
  assert.equal(responseItem(c)!.usedBytes, 120 * GiB);
  assert.equal(responseItem(c)!.uploads, 1);
  assert.equal(quota()!.usedBytes, 120 * GiB, 'the loser reserved nothing');

  // A zip response: two concurrent starts, one file.
  const z = await licensed(asObs, 'zip');
  const zips = await Promise.all([start(z, { name: 'a.zip', bytes: 10 }), start(z, { name: 'b.zip', bytes: 10 })]);
  assert.deepEqual(zips.map((r) => r.status).sort(), [201, 409]);
});

// ------------------------------------------------------------ files, mode, delete

test('mode switch: confirmed, it deletes every uploaded file and releases the quota; never while uploading', async () => {
  const id = await licensed();
  await uploaded(id, { ...FRAME, name: 'a.fits', bytes: 10 });
  await uploaded(id, { ...FRAME, name: 'b.fits', bytes: 20 });
  const keys = [...s3.objects.keys()];
  assert.equal(keys.length, 2);
  const ask = await call('PUT /api/responses/{id}', { id }, { mode: 'zip' }, asObs);
  assert.equal(ask.status, 409);
  assert.equal(ask.body.error, 'confirm_required');
  assert.equal(ask.body.files, 2);
  assert.equal(s3.objects.size, 2);

  const u = (await start(id, { ...FRAME, name: 'c.fits', bytes: 5 })).body.upload as Item;
  assert.equal((await call('PUT /api/responses/{id}', { id }, { mode: 'zip', confirm: true }, asObs)).body.error, 'uploads_in_progress');
  await call('DELETE /api/responses/{id}/uploads/{uid}', { id, uid: String(u.id) }, undefined, asObs);

  const ok = await call('PUT /api/responses/{id}', { id }, { mode: 'zip', confirm: true, note: 'Clouds after 23:00.' }, asObs);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.deletedFiles, 2);
  assert.equal((ok.body.response as Item).mode, 'zip');
  assert.equal((ok.body.response as Item).note, 'Clouds after 23:00.');
  assert.equal(s3.objects.size, 0);
  assert.equal(db.tables.responses.filter((i) => String(i.sk).startsWith('FILE#')).length, 0);
  assert.deepEqual([quota()!.usedBytes, quota()!.storedBytes], [0, 0]);
  const resp = responseItem(id)!;
  assert.deepEqual([resp.fileCount, resp.bytes, resp.usedBytes], [0, 0, 0]);
});

test('update: note and links are checked; unknown fields refused', async () => {
  const id = await createResponse();
  assert.equal((await call('PUT /api/responses/{id}', { id }, { note: 'x'.repeat(4001) }, asObs)).status, 400);
  assert.equal((await call('PUT /api/responses/{id}', { id }, { externalLinks: [{ label: 'AAVSO', url: 'http://insecure.example' }] }, asObs)).status, 400);
  assert.equal((await call('PUT /api/responses/{id}', { id }, { status: 'submitted' }, asObs)).status, 400);
  const ok = await call('PUT /api/responses/{id}', { id }, { externalLinks: [{ label: 'AAVSO', url: 'https://www.aavso.org/x' }] }, asObs);
  assert.equal(ok.status, 200);
  assert.deepEqual((ok.body.response as Item).externalLinks, [{ label: 'AAVSO', url: 'https://www.aavso.org/x' }]);
  assert.equal(responseItem(id)!.status, 'draft');
});

test('file delete before submit: the object and the item go, the quota is released', async () => {
  const id = await licensed();
  const fid = await uploaded(id, { ...FRAME, bytes: 77 });
  const r = await call('DELETE /api/responses/{id}/files/{fid}', { id, fid }, undefined, asObs);
  assert.equal(r.status, 200);
  assert.equal(s3.objects.size, 0);
  assert.deepEqual([quota()!.usedBytes, quota()!.storedBytes], [0, 0]);
  assert.deepEqual([responseItem(id)!.fileCount, responseItem(id)!.bytes], [0, 0]);
  assert.equal((await call('DELETE /api/responses/{id}/files/{fid}', { id, fid }, undefined, asObs)).status, 404);
});

test('delete an unsubmitted response: uploads aborted, files and quota released, the item gone', async () => {
  const id = await licensed();
  await uploaded(id, { ...FRAME, bytes: 40 });
  const big = (await start(id, { ...FRAME, name: 'big.fits', bytes: 2 * PART_BYTES })).body.upload as Item;
  assert.equal(s3.uploads.size, 1);
  const r = await call('DELETE /api/responses/{id}', { id }, undefined, asObs);
  assert.equal(r.status, 200);
  assert.equal(responseItem(id), undefined);
  assert.equal(db.tables.responses.filter((i) => String(i.sk).includes(keyPart(id))).length, 0);
  assert.equal(s3.objects.size, 0);
  assert.equal(s3.uploads.size, 0, `upload ${big.id} aborted`);
  assert.deepEqual([quota()!.usedBytes, quota()!.storedBytes, quota()!.reservedBytes], [0, 0, 0]);
});

// ------------------------------------------------------------ submit

test('submit: refused without files, while uploading, or with an unsafe zip; then frozen, and counted on the commitment', async () => {
  const id = await createResponse();
  assert.equal((await call('POST /api/responses/{id}/submit', { id }, undefined, asObs)).body.error, 'cannot_submit');
  await license(id);
  const empty = await call('POST /api/responses/{id}/submit', { id }, undefined, asObs);
  assert.equal(empty.body.error, 'cannot_submit');
  assert.deepEqual(empty.body.reasons, ['Upload at least one file.']);

  const fid = await uploaded(id);
  const u = (await start(id, { ...FRAME, name: 'second.fits' })).body.upload as Item;
  const busy = await call('POST /api/responses/{id}/submit', { id }, undefined, asObs);
  assert.equal(busy.body.error, 'cannot_submit');
  assert.match(JSON.stringify(busy.body.reasons), /uploads in progress/);
  await call('DELETE /api/responses/{id}/uploads/{uid}', { id, uid: String(u.id) }, undefined, asObs);

  const r = await call('POST /api/responses/{id}/submit', { id }, undefined, asObs);
  assert.equal(r.status, 200);
  // Submitted, and its analysis started (T-082): the status moves on to analyzing.
  assert.equal((r.body.response as Item).status, 'analyzing');
  assert.equal(responseItem(id)!.status, 'analyzing');
  assert.equal(responseItem(id)!.submittedAt, new Date(NOW).toISOString());
  assert.equal(db.find('requests', { pk: `REQ#${REQ}`, sk: `COMMIT#${OBS}` })!.responses, 1);

  // Frozen: no uploads, deletes, edits, mode switches or second submit.
  const snapshot = JSON.stringify(db.tables);
  assert.equal((await start(id)).body.error, 'frozen');
  assert.equal((await call('DELETE /api/responses/{id}/files/{fid}', { id, fid }, undefined, asObs)).body.error, 'frozen');
  assert.equal((await call('PUT /api/responses/{id}', { id }, { note: 'later' }, asObs)).body.error, 'frozen');
  assert.equal((await call('PUT /api/responses/{id}', { id }, { mode: 'zip', confirm: true }, asObs)).body.error, 'frozen');
  assert.equal((await call('DELETE /api/responses/{id}', { id }, undefined, asObs)).body.error, 'frozen');
  assert.equal((await call('POST /api/responses/{id}/license', { id }, { version: OBSERVATION_LICENSE.version }, asObs)).body.error, 'frozen');
  assert.equal((await call('POST /api/responses/{id}/submit', { id }, undefined, asObs)).body.error, 'already_submitted');
  assert.equal(JSON.stringify(db.tables), snapshot);
  assert.equal(s3.objects.size, 1);

  // A second submitted response counts too.
  await submitted();
  assert.equal(db.find('requests', { pk: `REQ#${REQ}`, sk: `COMMIT#${OBS}` })!.responses, 2);
});

test('submit: a zip with executables or extreme compression, or not yet inspected, is refused (stored inspection)', async () => {
  const id = await licensed(asObs, 'zip');
  const u = (await start(id, { name: 'night.zip', bytes: 100 })).body.upload as Item;
  const uid = String(u.id);
  const mpu = String(db.find('responses', { pk: `REQ#${REQ}`, sk: `UPLOAD#${keyPart(id)}#${uid}` })!.s3UploadId);
  const etag = s3.putPart(mpu, 1, 100);
  const done = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, { parts: [{ partNumber: 1, etag }] }, asObs);
  assert.equal(done.status, 201);
  const fid = String((done.body.file as Item).id);
  const refused = async () => (await call('POST /api/responses/{id}/submit', { id }, undefined, asObs)).body;
  assert.match(JSON.stringify((await refused()).reasons), /still being checked/);
  const zip = (flags: string[]) => ({ status: 'ok', format: 'zip', zip: { entries: 3, compressedBytes: 90, uncompressedBytes: 900, flags, flagged: [] } });
  inspect(id, fid, zip(['executable']));
  assert.match(JSON.stringify((await refused()).reasons), /programs or scripts/);
  inspect(id, fid, zip(['high-ratio']));
  assert.match(JSON.stringify((await refused()).reasons), /expand more than 100 times/);
  inspect(id, fid, zip([]));
  assert.equal((await call('POST /api/responses/{id}/submit', { id }, undefined, asObs)).status, 200);
});

// ------------------------------------------------------------ researcher access

test('the request owner lists and sees submitted responses only, without the observer\'s sub, and marks them received', async () => {
  const draft = await licensed();
  await uploaded(draft);
  const done = await submitted();
  const list = await call('GET /api/requests/{id}/responses', { id: REQ }, undefined, asOwner);
  assert.equal(list.status, 200);
  assert.deepEqual((list.body.responses as Item[]).map((r) => r.id), [done]);
  const text = JSON.stringify(list.body);
  assert.ok(!text.includes(OBS), 'no sub');
  assert.ok(text.includes('Grace Hopper'));

  assert.equal((await call('GET /api/responses/{id}', { id: draft }, undefined, asOwner)).status, 404, 'not before submit');
  const one = await call('GET /api/responses/{id}', { id: done }, undefined, asOwner);
  assert.equal(one.status, 200);
  assert.ok(!JSON.stringify(one.body).includes(OBS));
  const files = one.body.files as Item[];
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'light_001.fits');
  assert.equal(files[0].s3Key, undefined);
  assert.deepEqual(((one.body.response as Item).license as Item).grantees, { researcherName: 'Ada Lovelace', institution: 'University of Somewhere' });
  assert.equal(one.body.uploads, undefined);

  assert.equal((await call('POST /api/responses/{id}/received', { id: draft }, undefined, asOwner)).status, 404);
  const rec = await call('POST /api/responses/{id}/received', { id: done }, undefined, asOwner);
  assert.equal(rec.status, 200);
  assert.equal((rec.body.response as Item).receivedAt, new Date(NOW).toISOString());
  // Idempotent: the first time stays.
  assert.equal((await call('POST /api/responses/{id}/received', { id: done }, undefined, asOwner)).status, 200);
  assert.equal(responseItem(done)!.receivedAt, new Date(NOW).toISOString());
  // Not the observer's to mark, nor another researcher's.
  assert.equal((await call('POST /api/responses/{id}/received', { id: done }, undefined, asObs)).status, 403);
  assert.equal((await call('POST /api/responses/{id}/received', { id: done }, undefined, asRival)).status, 404);
});

test('only response items carry observerSub, so the by-observer index lists responses only', async () => {
  const id = await licensed();
  await uploaded(id);
  await start(id, { ...FRAME, name: 'next.fits' });
  const withSub = db.tables.responses.filter((i) => i.observerSub !== undefined).map((i) => String(i.sk).split('#')[0]);
  assert.deepEqual(withSub, ['RESP']);
});

test('the observer sees their own response with files, uploads in progress, warnings and whether it can be submitted; "mine" lists them', async () => {
  const id = await licensed();
  const fid = await uploaded(id);
  inspect(id, fid, { status: 'ok', format: 'fits', properties: { imageType: 'Dark Frame', filter: 'R' }, hasLocation: true, hasObserver: false });
  await start(id, { ...FRAME, name: 'next.fits' });
  const r = await call('GET /api/responses/{id}', { id }, undefined, asObs);
  assert.equal(r.status, 200);
  const file = (r.body.files as Item[])[0];
  const codes = (file.warnings as Item[]).map((w) => w.code);
  assert.ok(codes.includes('location-present'), JSON.stringify(codes));
  assert.ok(codes.includes('type-mismatch'), JSON.stringify(codes));
  assert.equal((r.body.uploads as Item[]).length, 1);
  assert.equal((r.body.submit as Item).ok, false);
  assert.equal((r.body.request as Item).title, 'Request 1');
  const mine = await call('GET /api/responses/mine', undefined, undefined, asObs);
  assert.deepEqual((mine.body.responses as Item[]).map((x) => [x.id, (x.request as Item).title]), [[id, 'Request 1']]);
});

test('no route returns a download URL: presigned URLs are uploads only, and no response carries an S3 key', async () => {
  const id = await submitted();
  await call('GET /api/responses/{id}', { id }, undefined, asOwner);
  await call('GET /api/requests/{id}/responses', { id: REQ }, undefined, asOwner);
  await call('GET /api/responses/{id}', { id }, undefined, asObs);
  await call('GET /api/responses/mine', undefined, undefined, asObs);
  const other = await licensed();
  await start(other, { ...FRAME, bytes: 2 * PART_BYTES });
  for (const body of bodies) {
    assert.ok(!body.includes('s3Key'), body);
    for (const m of body.matchAll(/https:\/\/[^"]+/g)) {
      const url = new URL(m[0].replace(/\\u0026/g, '&'));
      if (!url.hostname.includes('amazonaws.com')) continue;
      assert.ok(['PutObject', 'UploadPart'].includes(String(url.searchParams.get('x-id'))), m[0]);
    }
  }
  // The function's role cannot presign anything else: the only commands it presigns are PUT and UploadPart.
  const source = readFileSync(new URL('../src/handlers/responses.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /GetObjectCommand/);
});

// ------------------------------------------------------------ moderation

test('moderation: requests:moderate removes a response\'s files with a reason, audited in the same transaction; the record stays', async () => {
  const id = await submitted();
  const key = [...s3.objects.keys()][0];
  assert.equal((await call('POST /api/responses/{id}/remove', { id }, { reason: '' }, asAdmin)).status, 400);
  assert.equal((await call('POST /api/responses/{id}/remove', { id }, { reason: 'x'.repeat(501) }, asAdmin)).status, 400);
  assert.equal((await call('POST /api/responses/{id}/remove', { id }, { reason: 'Not observations' }, asOwner)).status, 403);
  assert.equal(db.tables.authz.length, 0);

  const r = await call('POST /api/responses/{id}/remove', { id }, { reason: 'Not observations' }, asAdmin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body.response as Item).status, 'removed');
  assert.equal(r.body.deletedFiles, 1);
  assert.equal(s3.objects.has(key), false);
  const resp = responseItem(id)!;
  assert.equal(resp.status, 'removed');
  assert.deepEqual(resp.removal, { reason: 'Not observations', at: new Date(NOW).toISOString() });
  assert.deepEqual([resp.fileCount, resp.bytes], [0, 0]);
  assert.deepEqual([quota()!.usedBytes, quota()!.storedBytes], [0, 0]);

  // One audit entry, written in the same transaction as the status change.
  assert.equal(db.tables.authz.length, 1);
  const entry = db.tables.authz[0];
  assert.match(String(entry.pk), /^AUDIT#2026-12$/);
  assert.equal(entry.actorSub, ADMIN);
  assert.equal(entry.action, 'response.remove');
  assert.equal(entry.targetSub, OBS);
  assert.deepEqual(entry.after, { status: 'removed', reason: 'Not observations' });
  const tx = db.calls.filter((c) => c.name === 'TransactWriteCommand').at(-1)!;
  const tables = (tx.input.TransactItems as Item[]).map((op) => (Object.values(op)[0] as Item).TableName);
  assert.deepEqual(tables, ['responses', 'authz']);

  // Again: nothing more to audit or delete; the researcher still sees the record, without files.
  assert.equal((await call('POST /api/responses/{id}/remove', { id }, { reason: 'again' }, asAdmin)).status, 200);
  assert.equal(db.tables.authz.length, 1);
  const seen = await call('GET /api/responses/{id}', { id }, undefined, asOwner);
  assert.equal((seen.body.response as Item).status, 'removed');
  assert.deepEqual(seen.body.files, []);
});

test('moderation of an archived response deletes the archive and its side files (T-083); other responses keep theirs', async () => {
  const id = await submitted();
  const other = await submitted(asObs);
  const [requestId, key] = id.split('.');
  const [otherReq, otherKey] = other.split('.');
  // As the archive task leaves it: the original gone, the tar (or a zip's side files) under the response's prefix.
  const original = [...s3.objects.keys()].find((k) => k.startsWith(`responses/${requestId}/${key}/`))!;
  s3.objects.delete(original);
  for (const name of ARCHIVE_OBJECT_NAMES) {
    s3.put(`responses/${requestId}/${key}/${name}`, 10);
    s3.put(`responses/${otherReq}/${otherKey}/${name}`, 10);
  }
  const item = responseItem(id)!;
  item.status = 'archived';
  const r = await call('POST /api/responses/{id}/remove', { id }, { reason: 'Not observations' }, asAdmin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.deletedFiles, 1);
  assert.deepEqual([...s3.objects.keys()].filter((k) => k.startsWith(`responses/${requestId}/${key}/`)), []);
  assert.equal([...s3.objects.keys()].filter((k) => k.startsWith(`responses/${otherReq}/${otherKey}/`)).length, ARCHIVE_OBJECT_NAMES.length + 1);
  // Deleted by key: nothing listed or read.
  assert.equal(s3.calls.filter((c) => c.name === 'ListObjectsV2Command' || c.name === 'GetObjectCommand').length, 0);
  assert.equal(responseItem(id)!.status, 'removed');
});

test('moderation list: requests:moderate sees submitted and removed responses as metadata only; others are refused', async () => {
  const id = await submitted();
  const rid = id.split('.')[0];
  const draft = await call('POST /api/requests/{id}/responses', { id: rid }, { night: { kind: 'window', index: 0 }, mode: 'frames' }, asObs);
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  assert.equal((await call('GET /api/admin/requests/{id}/responses', { id: rid }, undefined, asOwner)).status, 403);
  assert.equal((await call('GET /api/admin/requests/{id}/responses', { id: 'nope' }, undefined, asAdmin)).status, 404);
  const r = await call('GET /api/admin/requests/{id}/responses', { id: rid }, undefined, asAdmin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const list = r.body.responses as Item[];
  assert.equal(list.length, 1, 'the unsubmitted draft stays out');
  assert.equal(list[0].id, id);
  assert.equal(list[0].status, 'analyzing', 'submit starts the analysis (T-082)');
  assert.equal(r.body.files, undefined);
  assert.ok(!JSON.stringify(r.body).includes(OBS), 'no observer sub');
  await call('POST /api/responses/{id}/remove', { id }, { reason: 'Spam' }, asAdmin);
  const after = (await call('GET /api/admin/requests/{id}/responses', { id: rid }, undefined, asAdmin)).body.responses as Item[];
  assert.deepEqual([after[0].status, (after[0].removal as Item).reason], ['removed', 'Spam']);
});

test('moderation of a licensed response aborts its uploads and releases the reservations', async () => {
  const id = await licensed();
  await uploaded(id);
  await start(id, { ...FRAME, name: 'big.fits', bytes: 2 * PART_BYTES });
  const r = await call('POST /api/responses/{id}/remove', { id }, { reason: 'Spam' }, asAdmin);
  assert.equal(r.status, 200);
  assert.equal(r.body.releasedUploads, 1);
  assert.equal(s3.uploads.size, 0);
  assert.deepEqual([quota()!.usedBytes, quota()!.storedBytes, quota()!.reservedBytes], [0, 0, 0]);
  // A removed response takes no more uploads.
  assert.equal((await start(id)).body.error, 'frozen');
});

test('logs carry no key, file name, name or note (the request line names only the caller\'s sub, as on every route)', async () => {
  const id = await licensed();
  await call('PUT /api/responses/{id}', { id }, { note: 'Secret site notes' }, asObs);
  await uploaded(id);
  await call('POST /api/responses/{id}/submit', { id }, undefined, asObs);
  await call('POST /api/responses/{id}/remove', { id }, { reason: 'Spam' }, asAdmin);
  const text = logs.join('\n');
  for (const secret of [`responses/${REQ}`, 'light_001', 'Grace', 'Secret site notes', 'Not observations']) assert.ok(!text.includes(secret), secret);
});

// ------------------------------------------------------------ comments and emails (T-073, design §7)

const COMMENTS = 'GET /api/responses/{id}/comments';
const POST_COMMENT = 'POST /api/responses/{id}/comments';
const DELETE_COMMENT = 'DELETE /api/responses/{id}/comments/{cid}';
const SECRET_TEXT = 'The tracking drifted around 02:10 UTC, see my notes';

const post = (id: string, text: unknown, who: Caller) => call(POST_COMMENT, { id }, { text }, who);
const thread = async (id: string, who: Caller) => (await call(COMMENTS, { id }, undefined, who)).body.comments as Item[];
const commentRows = () => db.tables.responses.filter((i) => String(i.sk).startsWith('CMT#'));

test('submitting emails the request owner a link only (no file names, no names)', async () => {
  const id = await submitted();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ada@example.org');
  assert.match(sent[0].text, new RegExp(`https://example\\.test/responses/${id.replace('.', '\\.')}`));
  for (const secret of ['light_001', 'Grace', 'Hopper', 'WASP-12', 'Request 1']) {
    assert.ok(!sent[0].text.includes(secret) && !sent[0].subject.includes(secret), secret);
  }
});

test('a failing email never fails the submission or the comment, and logs only the error name', async () => {
  mailFails = true;
  const id = await submitted();
  assert.equal(responseItem(id)!.status, 'analyzing');
  assert.equal((await post(id, SECRET_TEXT, asOwner)).status, 201);
  assert.equal(commentRows().length, 1);
  assert.ok(logs.some((l) => l.includes('MessageRejected')));
  assert.ok(!logs.some((l) => l.includes('example.org') || l.includes(SECRET_TEXT)));
});

test('both parties post and read a thread, never seeing a sub; the text is stored as written (plain text)', async () => {
  const id = await submitted();
  const a = await post(id, '  <b>Thanks</b> for the frames  ', asOwner);
  assert.equal(a.status, 201);
  assert.equal((a.body.comment as Item).text, '<b>Thanks</b> for the frames');
  assert.equal((a.body.comment as Item).role, 'researcher');
  clockNow += 1000;
  assert.equal((await post(id, 'Glad to help', asObs)).status, 201);
  const seenByObs = await thread(id, asObs);
  assert.deepEqual(seenByObs.map((c) => [c.role, c.mine, c.text]), [['researcher', false, '<b>Thanks</b> for the frames'], ['observer', true, 'Glad to help']]);
  const seenByOwner = await thread(id, asOwner);
  assert.deepEqual(seenByOwner.map((c) => c.mine), [true, false]);
  assert.ok(![OBS, OWNER].some((sub) => JSON.stringify([seenByObs, seenByOwner]).includes(sub)));
});

test('third parties get 404 (or 403 without the permissions) on every comment route and nothing changes', async () => {
  const id = await submitted();
  const posted = (await post(id, SECRET_TEXT, asOwner)).body.comment as Item;
  const snapshot = JSON.stringify(db.tables);
  for (const [label, who, status] of [['other observer', asOtherObs, 404], ['other researcher', asRival, 404], ['plain user', asPlain, 403]] as [string, Caller, number][]) {
    assert.equal((await call(COMMENTS, { id }, undefined, who)).status, status, label);
    assert.equal((await post(id, 'hi', who)).status, status, label);
    assert.equal((await call(DELETE_COMMENT, { id, cid: String(posted.id) }, undefined, who)).status, status, label);
  }
  // An admin is no party: no reading or posting; deleting is the moderation path below.
  assert.equal((await call(COMMENTS, { id }, undefined, asAdmin)).status, 403);
  assert.equal((await post(id, 'hi', asAdmin)).status, 403);
  assert.equal(JSON.stringify(db.tables), snapshot);
});

test('the request owner cannot see a draft response\'s thread, and nobody comments before submit', async () => {
  const id = await licensed();
  assert.equal((await call(COMMENTS, { id }, undefined, asOwner)).status, 404);
  assert.equal((await post(id, 'hi', asOwner)).status, 404);
  const r = await post(id, 'hi', asObs);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'not_submitted');
  assert.equal(commentRows().length, 0);
});

test('a removed response takes no more comments but its thread can still be read', async () => {
  const id = await submitted();
  await post(id, 'one', asOwner);
  await call('POST /api/responses/{id}/remove', { id }, { reason: 'Spam' }, asAdmin);
  assert.equal((await post(id, 'two', asObs)).status, 409);
  assert.equal((await thread(id, asObs)).length, 1);
});

test('text: required, at most 4000 characters, strings only, no unknown fields', async () => {
  const id = await submitted();
  for (const bad of [undefined, '', '   ', 5, null, { a: 1 }]) {
    assert.equal((await post(id, bad, asObs)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await post(id, 'x'.repeat(4001), asObs)).status, 400);
  assert.equal((await call(POST_COMMENT, { id }, { text: 'ok', extra: 1 }, asObs)).status, 400);
  assert.equal((await post(id, 'x'.repeat(4000), asObs)).status, 201);
  assert.equal(commentRows().length, 1);
  // Control characters are dropped.
  const r = await post(id, 'a\u0000b\u0007c', asObs);
  assert.equal((r.body.comment as Item).text, 'abc');
});

test('delete: the author within 15 minutes; later, or someone else\'s, is refused', async () => {
  const id = await submitted();
  const mine = (await post(id, 'mine', asObs)).body.comment as Item;
  const theirs = (await post(id, 'theirs', asOwner)).body.comment as Item;
  // Not the author: a party, so 403, and the comment stays.
  assert.equal((await call(DELETE_COMMENT, { id, cid: String(theirs.id) }, undefined, asObs)).status, 403);
  assert.equal((await call(DELETE_COMMENT, { id, cid: String(mine.id) }, undefined, asOwner)).status, 403);
  // Exactly 15 minutes is still inside; one millisecond more is not.
  clockNow += 15 * 60 * 1000;
  assert.equal((await call(DELETE_COMMENT, { id, cid: String(mine.id) }, undefined, asObs)).status, 200);
  clockNow += 1;
  const late = await call(DELETE_COMMENT, { id, cid: String(theirs.id) }, undefined, asOwner);
  assert.equal(late.status, 403);
  assert.equal(late.body.error, 'window_closed');
  assert.deepEqual((await thread(id, asObs)).map((c) => c.text), ['theirs']);
  // Gone or malformed ids are 404.
  assert.equal((await call(DELETE_COMMENT, { id, cid: String(mine.id) }, undefined, asObs)).status, 404);
  assert.equal((await call(DELETE_COMMENT, { id, cid: 'nope' }, undefined, asObs)).status, 404);
  assert.equal(db.tables.authz.length, 0, 'authors deleting their own are not audited');
});

test('an admin with requests:moderate deletes any comment at any time, audited without the text', async () => {
  const id = await submitted();
  const c = (await post(id, SECRET_TEXT, asObs)).body.comment as Item;
  clockNow += 24 * 60 * 60 * 1000;
  // Without the permission an admin is refused.
  assert.equal((await call(DELETE_COMMENT, { id, cid: String(c.id) }, undefined, { sub: ADMIN, permissions: ['authenticated', 'admin'] })).status, 403);
  assert.equal(commentRows().length, 1);
  const r = await call(DELETE_COMMENT, { id, cid: String(c.id) }, undefined, asAdmin);
  assert.equal(r.status, 200);
  assert.equal(commentRows().length, 0);
  assert.equal(db.tables.authz.length, 1);
  const entry = db.tables.authz[0];
  assert.equal(entry.action, 'response.comment.delete');
  assert.equal(entry.actorSub, ADMIN);
  assert.ok(!JSON.stringify(entry).includes(SECRET_TEXT));
  assert.equal((await call(DELETE_COMMENT, { id, cid: String(c.id) }, undefined, asAdmin)).status, 404);
});

test('comment emails: the other party, a link only, no comment text, file name or name', async () => {
  const id = await submitted();
  sent.length = 0;
  await post(id, SECRET_TEXT, asOwner);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'grace@example.org');
  assert.match(sent[0].text, new RegExp(`https://example\\.test/responses/${id.replace('.', '\\.')}`));
  for (const secret of [SECRET_TEXT, 'tracking', 'light_001', 'Ada', 'Lovelace', 'WASP-12', 'Request 1']) {
    assert.ok(!sent[0].text.includes(secret) && !sent[0].subject.includes(secret), secret);
  }
  clockNow += 1000;
  await post(id, SECRET_TEXT, asObs);
  assert.deepEqual(sent.map((m) => m.to), ['grace@example.org', 'ada@example.org']);
});

test('rate limit: one email per response per recipient per hour; each recipient has their own hour', async () => {
  const id = await submitted();
  sent.length = 0;
  await post(id, 'one', asOwner); // observer emailed
  clockNow += 1000;
  await post(id, 'two', asOwner); // within the hour: no email
  clockNow += 1000;
  await post(id, 'reply', asObs); // researcher emailed (own hour)
  clockNow += 1000;
  await post(id, 'again', asObs); // no
  assert.deepEqual(sent.map((m) => m.to), ['grace@example.org', 'ada@example.org']);
  assert.equal(commentRows().length, 4, 'every comment is saved');
  // 59 minutes 59 seconds after the first email: still limited; one hour on: emailed again.
  clockNow = NOW + 60 * 60 * 1000 - 1000;
  await post(id, 'three', asOwner);
  assert.equal(sent.length, 2);
  clockNow = NOW + 60 * 60 * 1000;
  await post(id, 'four', asOwner);
  assert.deepEqual(sent.map((m) => m.to), ['grace@example.org', 'ada@example.org', 'grace@example.org']);
  // Another response has its own limit.
  db.tables.profiles.push({ sub: OTHER_OBS, givenName: 'Edwin', email: 'edwin@example.org' });
  const other = await submitted(asOtherObs);
  sent.length = 0;
  await post(other, 'hello', asOwner);
  assert.equal(sent.length, 1);
});

test('rate limit: concurrent comments send one email', async () => {
  const id = await submitted();
  sent.length = 0;
  const results = await Promise.all([post(id, 'a', asOwner), post(id, 'b', asOwner), post(id, 'c', asOwner)]);
  assert.ok(results.every((r) => r.status === 201));
  assert.equal(sent.length, 1);
  assert.equal(commentRows().length, 3);
});

test('a recipient without an address is skipped quietly; the comment stands', async () => {
  const id = await submitted();
  db.tables.profiles = db.tables.profiles.filter((p) => p.sub !== OBS);
  sent.length = 0;
  assert.equal((await post(id, 'hi', asOwner)).status, 201);
  assert.equal(sent.length, 0);
  assert.equal(commentRows().length, 1);
});

test('the thread is capped', async () => {
  const id = await submitted();
  const [requestId, key] = id.split('.');
  for (let i = 0; i < 500; i++) {
    db.tables.responses.push({ pk: `REQ#${requestId}`, sk: `CMT#${key}#${String(i).padStart(13, '0')}#x${i}`, id: `x${i}`, authorSub: OBS, role: 'observer', text: 't', createdAt: '2026-12-21T00:00:00.000Z' });
  }
  const r = await post(id, 'one more', asObs);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'thread_full');
});

// ------------------------------------------------------------ frame analysis (T-082, frame-analysis.md §6–§8)

const ANALYSIS = 'GET /api/responses/{id}/analysis';
const RERUN = 'POST /api/responses/{id}/analysis/rerun';

/** A row as the analyze task writes it (frame_analysis/task.py DynamoStore.put_rows). */
function analysisRow(id: string, fileId: string, unit: number, n: number, row: Item, final = true) {
  db.tables.responses.push({
    pk: `REQ#${id.split('.')[0]}`, sk: `ANALYSIS#${keyPart(id)}#${fileId}#${String(unit).padStart(6, '0')}#${String(n).padStart(4, '0')}`,
    responseId: keyPart(id), fileId, rowStatus: row.status, final, ...(row.frameType ? { frameType: row.frameType } : {}), row: JSON.stringify(row),
  });
}

const rowOf = (fileId: string, i: number, frameType: string | null): Item => ({
  schemaVersion: 2, fileId, name: `light_${i}.fits`, frameType, status: frameType ? 'analyzed' : 'failed', index: null,
});

test('submit starts one execution named after the response id, with the request\'s positioned targets as hints', async () => {
  const req = db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!;
  (req.data as Item).targets = [{ name: 'WASP-12', raDeg: 97.6, decDeg: 29.67 }, { name: 'No position' }, { name: 'Bad', raDeg: 1, decDeg: 91 }];
  const id = await submitted();
  assert.deepEqual(executions, [{ name: id, input: { requestId: REQ, responseId: keyPart(id) } }]);
  const item = responseItem(id)!;
  assert.equal(item.status, 'analyzing');
  assert.deepEqual(item.analysisTargets, [{ name: 'WASP-12', raDeg: 97.6, decDeg: 29.67 }]);
  assert.deepEqual([item.analysisRuns, item.analysisExecution], [1, id]);
  // A second submit is refused and starts nothing.
  assert.equal((await call('POST /api/responses/{id}/submit', { id }, undefined, asObs)).body.error, 'already_submitted');
  assert.equal(executions.length, 1);
});

test('a start that fails leaves the response submitted; submitting again starts it once, without a second email or count', async () => {
  startFails = 'ServiceUnavailable';
  const id = await licensed();
  await uploaded(id);
  const first = await call('POST /api/responses/{id}/submit', { id }, undefined, asObs);
  assert.equal(first.status, 200);
  assert.equal(first.body.analysisStarted, false);
  assert.equal(responseItem(id)!.status, 'submitted');
  assert.ok(logs.some((l) => l.includes('ServiceUnavailable')));
  startFails = undefined;
  const again = await call('POST /api/responses/{id}/submit', { id }, undefined, asObs);
  assert.equal(again.status, 200);
  assert.equal(again.body.analysisStarted, true);
  assert.equal((again.body.response as Item).status, 'analyzing');
  assert.deepEqual(executions.map((e) => e.name), [id]);
  assert.equal(sent.length, 1);
  assert.equal(db.find('requests', { pk: `REQ#${REQ}`, sk: `COMMIT#${OBS}` })!.responses, 1);
  // Only the observer who owns it can do that.
  assert.equal((await call('POST /api/responses/{id}/submit', { id }, undefined, asOtherObs)).status, 404);
});

test('a duplicate start (the execution already exists) is a no-op and the response is analyzing', async () => {
  const id = await licensed();
  await uploaded(id);
  executions.push({ name: id, input: {} });
  const r = await call('POST /api/responses/{id}/submit', { id }, undefined, asObs);
  assert.equal((r.body.response as Item).status, 'analyzing');
  assert.equal(executions.length, 1);
});

test('without a state machine (analysis stack not deployed) a submitted response stays submitted', async () => {
  analysisConfigured = false;
  const id = await submitted();
  assert.equal(responseItem(id)!.status, 'submitted');
  assert.deepEqual(executions, []);
});

test('analysis rows: both parties read them, paged in order and by type; progress and summary are on the response', async () => {
  db.pageSize = 1000;
  const id = await submitted();
  const [fa, fb] = ['00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2'];
  for (let i = 0; i < 120; i++) analysisRow(id, fa, 0, i, rowOf(fa, i, 'science'), i === 119);
  for (let i = 0; i < 25; i++) analysisRow(id, fb, i + 1, 0, rowOf(fb, i, 'bias'));
  analysisRow(id, fb, 99, 0, rowOf(fb, 99, null));
  Object.assign(responseItem(id)!, {
    analysisProgress: { files: 2, filesDone: 1, rows: 146 }, analysisStartedAt: '2026-12-21T12:00:01.000Z',
  });
  for (const who of [asObs, asOwner]) {
    const one = await call(ANALYSIS, { id }, undefined, who);
    assert.equal(one.status, 200, JSON.stringify(one.body));
    const rows = one.body.rows as Item[];
    assert.equal(rows.length, 100);
    assert.deepEqual([rows[0].name, rows[99].name], ['light_0.fits', 'light_99.fits']);
    assert.equal(one.body.status, 'analyzing');
    assert.deepEqual(one.body.progress, { files: 2, filesDone: 1, rows: 146 });
    const two = await callQ(ANALYSIS, { id }, { cursor: String(one.body.cursor) }, who);
    assert.equal((two.body.rows as Item[]).length, 46);
    assert.equal(two.body.cursor, null);
    const bias = await callQ(ANALYSIS, { id }, { type: 'bias' }, who);
    assert.equal((bias.body.rows as Item[]).length, 25);
    assert.ok((bias.body.rows as Item[]).every((r) => r.frameType === 'bias'));
    const unknown = await callQ(ANALYSIS, { id }, { type: 'unknown' }, who);
    assert.deepEqual((unknown.body.rows as Item[]).map((r) => r.name), ['light_99.fits']);
  }
  // The analysis on the response itself, for both parties.
  const summary = { schemaVersion: 2, rows: 146, analyzed: 145, failed: 1, skipped: 0 };
  Object.assign(responseItem(id)!, { status: 'analyzed', analyzedAt: '2026-12-21T13:00:00.000Z', analysisSummary: JSON.stringify(summary) });
  for (const who of [asObs, asOwner]) {
    const r = await call('GET /api/responses/{id}', { id }, undefined, who);
    assert.deepEqual((r.body.response as Item).analysis, {
      startedAt: '2026-12-21T12:00:01.000Z', analyzedAt: '2026-12-21T13:00:00.000Z', progress: { files: 2, filesDone: 1, rows: 146 }, summary,
      report: null, runs: 1,
    });
  }
  // The request-fit report (T-100), once AnalysisReadyFunction has stored it: both parties see it.
  const report = { version: 1, computedAt: '2026-12-21T13:00:05.000Z', outcome: 'fail', checks: [{ key: 'frames', target: 'M 57', window: null, strength: null, outcome: 'fail', reason: 'No frames of M 57.' }], integration: [], coverage: [], excluded: { frames: 0, byFlag: {} }, consistency: [] };
  responseItem(id)!.analysisReport = JSON.stringify(report);
  for (const who of [asObs, asOwner]) {
    const r = await call('GET /api/responses/{id}', { id }, undefined, who);
    assert.deepEqual(((r.body.response as Item).analysis as Item).report, report);
  }
  responseItem(id)!.analysisReport = '{not json';
  assert.equal((((await call('GET /api/responses/{id}', { id }, undefined, asOwner)).body.response as Item).analysis as Item).report, null);
  delete responseItem(id)!.analysisReport;
  // Refusals: bad type, cursor or parameter; a cursor of another response.
  assert.equal((await callQ(ANALYSIS, { id }, { type: 'lights' }, asObs)).status, 400);
  assert.equal((await callQ(ANALYSIS, { id }, { cursor: 'not!base64' }, asObs)).status, 400);
  assert.equal((await callQ(ANALYSIS, { id }, { sort: 'name' }, asObs)).status, 400);
  const foreign = Buffer.from(`ANALYSIS#${'0'.repeat(8)}-0000-4000-8000-000000000999#${fa}#000000#0000`).toString('base64url');
  assert.equal((await callQ(ANALYSIS, { id }, { cursor: foreign }, asObs)).status, 400);
});

test('analysis rows: third parties get 404 (or 403 without the permissions); the researcher sees nothing before submit', async () => {
  const id = await submitted();
  analysisRow(id, '00000000-0000-4000-8000-0000000000a1', 0, 0, rowOf('a', 0, 'science'));
  for (const [who, status] of [[asOtherObs, 404], [asRival, 404], [asPlain, 403], [asAdmin, 403]] as const) {
    const r = await call(ANALYSIS, { id }, undefined, who);
    assert.equal(r.status, status, JSON.stringify(who));
    assert.ok(!JSON.stringify(r.body).includes('light_0'));
  }
  const draft = await licensed();
  analysisRow(draft, '00000000-0000-4000-8000-0000000000a1', 0, 0, rowOf('a', 0, 'science'));
  assert.equal((await call(ANALYSIS, { id: draft }, undefined, asOwner)).status, 404);
  assert.equal((await call(ANALYSIS, { id: draft }, undefined, asObs)).status, 200);
});

test('re-run: requests:moderate, from analysis-failed (or never started) only, audited with the change, in a new execution', async () => {
  const id = await submitted();
  assert.equal((await call(RERUN, { id }, { reason: 'Retry' }, asAdmin)).body.error, 'wrong_status'); // analyzing
  responseItem(id)!.status = 'analysis-failed';
  assert.equal((await call(RERUN, { id }, { reason: 'Retry' }, asOwner)).status, 403);
  assert.equal((await call(RERUN, { id }, { reason: 'Retry' }, asObs)).status, 403);
  assert.equal((await call(RERUN, { id }, { reason: '' }, asAdmin)).status, 400);
  assert.equal((await call(RERUN, { id }, { reason: 'Retry', extra: 1 }, asAdmin)).status, 400);
  assert.equal(db.tables.authz.length, 0);

  responseItem(id)!.analysisReport = '{"version":1}';
  const r = await call(RERUN, { id }, { reason: 'Spot capacity' }, asAdmin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body.response as Item).status, 'analyzing');
  // A re-run's report replaces the old one; until then there is none (T-100).
  assert.equal(responseItem(id)!.analysisReport, undefined);
  assert.deepEqual(executions.map((e) => e.name), [id, `${id}.r2`]);
  assert.deepEqual(executions[1].input, { requestId: REQ, responseId: keyPart(id) });
  const item = responseItem(id)!;
  assert.deepEqual([item.status, item.analysisRuns, item.analysisExecution], ['analyzing', 2, `${id}.r2`]);
  assert.equal(db.tables.authz.length, 1);
  const entry = db.tables.authz[0];
  assert.equal(entry.action, 'response.analysis.rerun');
  assert.equal(entry.actorSub, ADMIN);
  assert.equal(entry.targetSub, OBS);
  assert.deepEqual(entry.before, { status: 'analysis-failed', runs: 1 });
  assert.deepEqual(entry.after, { status: 'analyzing', runs: 2, reason: 'Spot capacity' });
  const tx = db.calls.filter((c) => c.name === 'TransactWriteCommand').at(-1)!;
  assert.deepEqual((tx.input.TransactItems as Item[]).map((op) => (Object.values(op)[0] as Item).TableName), ['responses', 'authz']);
  // Not again while it runs, nor from analyzed or removed.
  assert.equal((await call(RERUN, { id }, { reason: 'Again' }, asAdmin)).body.error, 'wrong_status');
  for (const status of ['analyzed', 'removed', 'licensed']) {
    responseItem(id)!.status = status;
    assert.equal((await call(RERUN, { id }, { reason: 'Again' }, asAdmin)).body.error, 'wrong_status', status);
  }
  assert.equal(db.tables.authz.length, 1);
  // A response whose first start failed (still submitted) can be started by an admin too.
  responseItem(id)!.status = 'submitted';
  assert.equal((await call(RERUN, { id }, { reason: 'Never started' }, asAdmin)).status, 200);
  assert.equal(executions.at(-1)!.name, `${id}.r3`);
});

test('re-run with reanalyzeAll deletes the response\'s analysis rows first, and the audit entry says so', async () => {
  const id = await submitted();
  const other = await submitted();
  const fa = '00000000-0000-4000-8000-0000000000a1';
  analysisRow(id, fa, 0, 0, rowOf(fa, 0, 'science'));
  analysisRow(id, fa, 1, 0, rowOf(fa, 1, null));
  analysisRow(other, fa, 0, 0, rowOf(fa, 0, 'science'));
  const rows = (k: string) => db.tables.responses.filter((i) => String(i.sk).startsWith(`ANALYSIS#${keyPart(k)}#`)).length;
  responseItem(id)!.status = 'analysis-failed';
  assert.equal((await call(RERUN, { id }, { reason: 'Redo', reanalyzeAll: 'yes' }, asAdmin)).status, 400);
  assert.equal(rows(id), 2);
  assert.equal((await call(RERUN, { id }, { reason: 'Redo', reanalyzeAll: true }, asObs)).status, 403);
  assert.equal(rows(id), 2);
  const r = await call(RERUN, { id }, { reason: 'Redo', reanalyzeAll: true }, asAdmin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(rows(id), 0);
  assert.equal(rows(other), 1);
  assert.deepEqual(db.tables.authz.at(-1)!.after, { status: 'analyzing', runs: 2, reason: 'Redo', reanalyzeAll: true });
  // Without the option the rows stay.
  analysisRow(id, fa, 0, 0, rowOf(fa, 0, 'science'));
  responseItem(id)!.status = 'analysis-failed';
  assert.equal((await call(RERUN, { id }, { reason: 'Again' }, asAdmin)).status, 200);
  assert.equal(rows(id), 1);
});

test('the observer\'s own response view carries their stored and reserved bytes over all responses', async () => {
  const id = await licensed();
  assert.equal((await call('GET /api/responses/{id}', { id }, undefined, asObs)).body.observerUsedBytes, 0);
  db.tables.responses.push({ pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: 123_456, reservedBytes: 0, storedBytes: 123_456 });
  const r = await call('GET /api/responses/{id}', { id }, undefined, asObs);
  assert.equal(r.body.observerUsedBytes, 123_456);
  const res = await call('GET /api/responses/{id}', { id }, undefined, asOwner);
  assert.ok(!('observerUsedBytes' in res.body));
});

test('re-run: an execution that cannot start puts the status back and fails; without a state machine it is refused', async () => {
  const id = await submitted();
  responseItem(id)!.status = 'analysis-failed';
  startFails = 'ServiceUnavailable';
  const r = await call(RERUN, { id }, { reason: 'Retry' }, asAdmin);
  assert.equal(r.status, 503);
  assert.equal(responseItem(id)!.status, 'analysis-failed');
  assert.ok(logs.some((l) => l.includes('ServiceUnavailable')));
  startFails = undefined;
  analysisConfigured = false;
  assert.equal((await call(RERUN, { id }, { reason: 'Retry' }, asAdmin)).body.error, 'analysis_unavailable');
});

test('moderation stops the running execution first; if it cannot be stopped nothing is removed', async () => {
  const id = await submitted();
  stopFails = 'ServiceUnavailable';
  const refused = await call('POST /api/responses/{id}/remove', { id }, { reason: 'Spam' }, asAdmin);
  assert.equal(refused.status, 503);
  assert.equal(responseItem(id)!.status, 'analyzing');
  assert.equal(s3.objects.size, 1);
  assert.equal(db.tables.authz.length, 0);
  stopFails = undefined;
  const r = await call('POST /api/responses/{id}/remove', { id }, { reason: 'Spam' }, asAdmin);
  assert.equal(r.status, 200);
  assert.deepEqual(stopped, [id]);
  assert.equal(responseItem(id)!.status, 'removed');
  // A licensed response never had an execution: nothing to stop.
  stopped = [];
  const open = await licensed();
  assert.equal((await call('POST /api/responses/{id}/remove', { id: open }, { reason: 'Spam' }, asAdmin)).status, 200);
  assert.deepEqual(stopped, []);
});

// ------------------------------------------------------------ photometry (photometry.md §3, §4; T-104)

const PHOTOMETRY = 'GET /api/responses/{id}/photometry';

/** A light-curve row as the photometry task writes it (frame_analysis/task.py DynamoStore.put_photometry_rows). */
function photRow(id: string, series: number, n: number, run: number, utc: string, used = true) {
  const row = { series, n, utc, used, exposureSeconds: 60, relativeFlux: 1, name: `light_${n}.fits` };
  db.tables.responses.push({
    pk: `REQ#${id.split('.')[0]}`, sk: `PHOT#${keyPart(id)}#${String(series).padStart(2, '0')}#${String(n).padStart(6, '0')}`,
    responseId: keyPart(id), run, row: JSON.stringify(row),
  });
}

const photSummary = (run: number, sources: string[] = []) => ({
  schemaVersion: 1, run, case: 'variable', status: 'done', series: [{ index: 0, targetIndex: 0 }], comparisonSources: sources,
  site: 'rounded-1deg', message: null,
});

test('submit: transit, variable and Custom-with-photometry requests get a case and photometry in the execution input; others do not', async () => {
  const cases: [Item, string | undefined][] = [
    [{ scienceCase: 'exoplanet-transit' }, 'transit'],
    [{ scienceCase: 'variable-stars' }, 'variable'],
    [{ scienceCase: 'custom', photometry: true }, 'custom'],
    [{ scienceCase: 'custom' }, undefined],
    [{ scienceCase: 'deep-imaging' }, undefined],
    [{}, undefined],
  ];
  for (const [fields, expected] of cases) {
    db = new FakeDb();
    seed();
    executions = [];
    Object.assign(db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!.data as Item, fields);
    const id = await submitted();
    const item = responseItem(id)!;
    assert.equal(item.photometryCase, expected, JSON.stringify(fields));
    assert.deepEqual(executions[0].input, { requestId: REQ, responseId: keyPart(id), ...(expected ? { photometry: true } : {}) });
    const view = (await call('GET /api/responses/{id}', { id }, undefined, asObs)).body.response as Item;
    assert.deepEqual(view.photometry, expected
      ? { case: expected, status: null, startedAt: null, finishedAt: null, progress: null, summary: null }
      : undefined);
  }
});

test('photometry: both parties read the rows of the current run, paged, with the summary, credits and coverage', async () => {
  db.pageSize = 5000;
  (db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!.data as Item).scienceCase = 'variable-stars';
  const id = await submitted();
  // Nothing measured yet: the case, no rows.
  const before = await call(PHOTOMETRY, { id }, undefined, asOwner);
  assert.equal(before.status, 200, JSON.stringify(before.body));
  assert.deepEqual([before.body.case, before.body.status, before.body.rows, before.body.cursor, before.body.coverage], ['variable', null, [], null, null]);
  // Rows of run 1 (stale) and run 2 (current), one per minute inside the request's window.
  const at = (i: number) => new Date(Date.parse('2026-12-20T21:00:00Z') + i * 60_000).toISOString();
  for (let i = 0; i < 3; i++) photRow(id, 0, i, 1, at(i));
  for (let i = 0; i < 1200; i++) photRow(id, 0, i + 3, 2, at(i % 240));
  Object.assign(responseItem(id)!, {
    status: 'analyzed', analysisRuns: 2, photometryRun: 2, photometryStatus: 'done', photometryAt: '2026-12-21T14:00:00.000Z',
    photometryStartedAt: '2026-12-21T13:00:00.000Z', photometrySummary: JSON.stringify(photSummary(2, ['aavso-vsp'])),
  });
  for (const who of [asObs, asOwner]) {
    const one = await call(PHOTOMETRY, { id }, undefined, who);
    assert.equal(one.status, 200, JSON.stringify(one.body).slice(0, 300));
    const rows = one.body.rows as Item[];
    assert.equal(rows.length, 1000);
    assert.equal(rows[0].n, 3, 'the stale run\'s rows are filtered out');
    assert.equal(one.body.status, 'done');
    assert.ok((one.body.credits as string[]).some((c) => c.includes('AAVSO')));
    assert.equal(one.body.coverage, null, 'coverage only when the light curve fits one page');
    const two = await callQ(PHOTOMETRY, { id }, { cursor: String(one.body.cursor) }, who);
    assert.equal((two.body.rows as Item[]).length, 200);
    assert.equal(two.body.cursor, null);
    const view = (await call('GET /api/responses/{id}', { id }, undefined, who)).body.response as Item;
    assert.deepEqual((view.photometry as Item).summary, photSummary(2, ['aavso-vsp']));
  }
  // A light curve that fits one page carries its coverage of the request's window (four hours).
  db.tables.responses = db.tables.responses.filter((r) => !String(r.sk).startsWith('PHOT#') || Number((JSON.parse(String(r.row)) as Item).n) < 243);
  const whole = await call(PHOTOMETRY, { id }, undefined, asObs);
  assert.equal(whole.body.cursor, null);
  const coverage = whole.body.coverage as Item[];
  assert.equal(coverage.length, 1);
  const w = (coverage[0].windows as Item[])[0];
  assert.equal(w.points, 240);
  assert.equal(w.share, 0.998); // minute 0 to 239 plus half an exposure: 239.5 of 240 minutes
  // A photometry left from an earlier run is not shown.
  responseItem(id)!.analysisRuns = 3;
  const stale = await call(PHOTOMETRY, { id }, undefined, asObs);
  assert.deepEqual([stale.body.status, stale.body.rows, stale.body.summary], [null, [], null]);
  // Refusals: an unknown parameter, a malformed cursor, another response's cursor.
  responseItem(id)!.analysisRuns = 2;
  assert.equal((await callQ(PHOTOMETRY, { id }, { type: 'science' }, asObs)).status, 400);
  assert.equal((await callQ(PHOTOMETRY, { id }, { cursor: 'not!base64' }, asObs)).status, 400);
  const foreign = Buffer.from(`PHOT#${'0'.repeat(8)}-0000-4000-8000-000000000999#00#000001`).toString('base64url');
  assert.equal((await callQ(PHOTOMETRY, { id }, { cursor: foreign }, asObs)).status, 400);
  const analysisCursor = Buffer.from(`ANALYSIS#${keyPart(id)}#x`).toString('base64url');
  assert.equal((await callQ(PHOTOMETRY, { id }, { cursor: analysisCursor }, asObs)).status, 400);
});

test('photometry: third parties get 404 (or 403 without the permissions); a response without a case has none', async () => {
  (db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!.data as Item).scienceCase = 'exoplanet-transit';
  const id = await submitted();
  photRow(id, 0, 0, 1, '2026-12-20T21:00:00.000Z');
  Object.assign(responseItem(id)!, { photometryRun: 1, photometryStatus: 'done', photometrySummary: JSON.stringify(photSummary(1)) });
  for (const [who, status] of [[asOtherObs, 404], [asRival, 404], [asPlain, 403], [asAdmin, 403]] as const) {
    const r = await call(PHOTOMETRY, { id }, undefined, who);
    assert.equal(r.status, status, JSON.stringify(who));
    assert.ok(!JSON.stringify(r.body).includes('light_0'));
  }
  delete responseItem(id)!.photometryCase;
  const none = await call(PHOTOMETRY, { id }, undefined, asObs);
  assert.deepEqual([none.status, none.body.error], [404, 'no_photometry']);
});

test('re-run: photometry is asked for again and the previous photometry\'s status and summary are cleared', async () => {
  (db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!.data as Item).scienceCase = 'variable-stars';
  const id = await submitted();
  Object.assign(responseItem(id)!, {
    status: 'analysis-failed', photometryRun: 1, photometryStatus: 'failed', photometrySummary: '{}', photometryProgress: { series: 1 },
    photometryStartedAt: '2026-12-21T13:00:00.000Z', photometryAt: '2026-12-21T14:00:00.000Z',
  });
  assert.equal((await call(RERUN, { id }, { reason: 'Retry' }, asAdmin)).status, 200);
  assert.deepEqual(executions[1].input, { requestId: REQ, responseId: keyPart(id), photometry: true });
  const item = responseItem(id)!;
  assert.equal(item.photometryCase, 'variable');
  for (const k of ['photometryStatus', 'photometrySummary', 'photometryProgress', 'photometryStartedAt', 'photometryAt']) assert.equal(item[k], undefined, k);
});
