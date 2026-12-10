// SPDX-License-Identifier: Apache-2.0
// Inspection on arrival (docs/design/request-responses.md §6; T-074): every format from byte ranges only, a corrupt
// file, a zip with an executable (which then blocks submit), the location and observer warnings (stored as presence
// only), an object that arrives before its upload is completed, the completion racing inspection, deleted and
// unknown objects, idempotence, and logs without keys or header values. In-memory tables and bucket; no AWS.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { BUCKET, FakeDb, FakeS3, signer, type Item } from './responses-fakes.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { api } from '../src/lib/middleware.ts';
import { responsesRoutes, type ResponsesDeps } from '../src/handlers/responses.ts';
import { inspect, MAX_READ_BYTES, parseObjectKey, type InspectDeps } from '../src/handlers/observation-inspect.ts';
import { OBSERVATION_LICENSE } from '../../shared/legal/observationLicense.ts';
import {
  concat, fzFits, SECRET_LAT, SECRET_LON, SECRET_NAME, ser, simpleFits, ticks, xisf, xisfDoc, zeros, zip,
} from '../../shared/test/responses-fixtures.ts';

const OWNER = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OBS = '7d7d7d7d-bbbb-4ccc-8ddd-444444444444';
const REQ = 'aaaaaaaa-0000-4000-8000-000000000001';
const RESP = 'bbbbbbbb-0000-4000-8000-000000000001';
const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const WINDOWS = [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-21T01:00:00Z' }];

let db: FakeDb;
let s3: FakeS3;
let logs: string[];
let ids: number;
const original = { log: console.log, error: console.error };

beforeEach(() => {
  db = new FakeDb();
  s3 = new FakeS3();
  logs = [];
  ids = 0;
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async () => {});
  console.log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  db.tables.requests.push(
    {
      pk: `REQ#${REQ}`, sk: 'META', id: REQ, ownerSub: OWNER, status: 'published', version: 1,
      data: {
        title: 'Transit', time: { mode: 'windows', windows: WINDOWS }, targets: [{ name: 'WASP-12' }],
        requirements: [{ key: 'filters', value: { kinds: ['R'] } }, { key: 'maxExposure', value: { s: 60 } }],
      },
      publishedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      pk: `REQ#${REQ}`, sk: `COMMIT#${OBS}`, requestId: REQ, observerSub: OBS, displayName: 'Grace', status: 'committed',
      summary: { focalRatio: 10 }, location: { lat: 50, lon: -4 }, committedAt: '2026-12-02T00:00:00.000Z', responses: 0,
    },
  );
  db.tables.profiles.push({ sub: OWNER, givenName: 'Ada', familyName: 'Lovelace', email: 'ada@example.org' });
});

afterEach(() => {
  console.log = original.log;
  console.error = original.error;
  setUsageWriter(undefined);
  delete process.env.USAGE_TABLE;
});

const inspectDeps = (): InspectDeps => ({ db: db.client, s3, tables: { responses: 'responses', requests: 'requests' }, bucket: BUCKET, clock: () => NOW });

/** A response item and one completed file item for `name` in `category`/`group`, with its object. */
function seedFile(name: string, bytes: Uint8Array, category = 'science', group = 'WASP-12/R', fileId = 'cccccccc-0000-4000-8000-000000000001'): string {
  if (!db.find('responses', { pk: `REQ#${REQ}`, sk: `RESP#${RESP}` })) {
    db.tables.responses.push({
      pk: `REQ#${REQ}`, sk: `RESP#${RESP}`, id: RESP, requestId: REQ, observerSub: OBS, observerName: 'Grace',
      night: { kind: 'window', index: 0 }, siteRegion: { lat: 50, lon: -4 }, mode: category === 'archive' ? 'zip' : 'frames',
      status: 'licensed', bytes: 0, fileCount: 0, reservedBytes: 0, uploads: 0, usedBytes: 0, createdAt: '2026-12-21T00:00:00.000Z',
    });
  }
  const key = `responses/${REQ}/${RESP}/${category}/${group || '_'}/${fileId}-${name}`;
  db.tables.responses.push({
    pk: `REQ#${REQ}`, sk: `FILE#${RESP}#${fileId}`, id: fileId, responseId: RESP, category, group, name, bytes: bytes.length,
    s3Key: key, uploadedAt: '2026-12-21T00:00:00.000Z',
  });
  s3.putBytes(key, bytes);
  return key;
}

/** The S3 notification for `key`, encoded as S3 encodes keys (spaces as `+`). */
function event(key: string, size = s3.objects.get(key) ?? 0, bucket = BUCKET) {
  const encoded = encodeURIComponent(key).replace(/%2F/g, '/').replace(/%20/g, '+');
  return { Records: [{ eventName: 'ObjectCreated:Put', s3: { bucket: { name: bucket }, object: { key: encoded, size } } }] };
}

const fileItem = (fileId = 'cccccccc-0000-4000-8000-000000000001') => db.find('responses', { pk: `REQ#${REQ}`, sk: `FILE#${RESP}#${fileId}` })!;
const codes = (item: Item) => ((item.warnings ?? []) as { code: string }[]).map((w) => w.code);
const reads = () => s3.calls.filter((c) => c.name === 'GetObjectCommand');

test('object keys: S3 encoding is decoded; only response file keys are recognized', () => {
  const k = parseObjectKey(`responses/${REQ}/${RESP}/science/M+57%2FR/cccccccc-0000-4000-8000-000000000001-a+b%2Bc.fits`);
  assert.deepEqual(k, { requestId: REQ, responseKey: RESP, fileId: 'cccccccc-0000-4000-8000-000000000001', s3Key: `responses/${REQ}/${RESP}/science/M 57/R/cccccccc-0000-4000-8000-000000000001-a b+c.fits` });
  assert.equal(parseObjectKey(`responses/${REQ}/${RESP}/archive.tar`), undefined);
  assert.equal(parseObjectKey(`other/${REQ}/${RESP}/science/x/cccccccc-0000-4000-8000-000000000001-a.fits`), undefined);
  assert.equal(parseObjectKey('responses/%E0%A4%A/x'), undefined);
  assert.equal(parseObjectKey(42), undefined);
});

test('a FITS frame: header properties from ranged reads only, location and observer stored as present, never their values', async () => {
  const bytes = simpleFits([
    ['DATE-OBS', '2026-12-20T22:15:00'], ['EXPTIME', 120], ['FILTER', 'Ha'], ['IMAGETYP', 'Light Frame'], ['OBJECT', 'WASP-12'],
    ['SITELAT', SECRET_LAT], ['SITELONG', SECRET_LON], ['OBSERVER', SECRET_NAME],
  ], 1000, 1000);
  assert.ok(bytes.length > 1_900_000);
  const key = seedFile('f1.fits', bytes);
  const result = await inspect(inspectDeps(), event(key));
  assert.deepEqual(result, { received: 1, outcomes: { inspected: 1 } });
  const item = fileItem();
  const ins = item.inspection as Item;
  assert.equal(ins.status, 'ok');
  assert.equal(ins.format, 'fits');
  assert.equal(ins.hasLocation, true);
  assert.equal(ins.hasObserver, true);
  assert.deepEqual((ins.properties as Item).exposureS, 120);
  assert.equal(item.inspectedAt, new Date(NOW).toISOString());
  // Against the request: Ha isn't among its filters, 120 s is over its 60 s; location and name are present.
  assert.deepEqual(codes(item), ['filter-not-requested', 'exposure-too-long', 'location-present', 'observer-present']);
  // Only the header was read, by range.
  const total = reads().reduce((n, c) => {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(String(c.input.Range))!;
    return n + Number(b) - Number(a) + 1;
  }, 0);
  assert.ok(total <= 2 * 2880 * 20 && total < bytes.length / 10, `read ${total} bytes`);
  const stored = JSON.stringify(db.tables.responses);
  for (const secret of [SECRET_LAT, SECRET_LON, SECRET_NAME]) assert.ok(!stored.includes(secret), 'no header value stored');
  const text = logs.join('\n');
  assert.doesNotMatch(text, /f1\.fits|responses\/|WASP|Ha|Zebulon|51\.47/);
  assert.match(text, new RegExp(`"responseId":"${REQ}\\.${RESP}"`));
});

test('every format: FITS .fz, XISF, SER, ADV, DSLR raw, AVI, zip and text', async () => {
  const cases: [string, Uint8Array, string, string, string][] = [
    ['f.fits.fz', fzFits([['DATE-OBS', '2026-12-20T22:00:00']], [['FILTER', 'R'], ['IMAGETYP', 'Light']]), 'fits', 'science', 'WASP-12/R'],
    ['f.xisf', xisf(xisfDoc('<FITSKeyword name="FILTER" value="\'R\'" comment=""/>')), 'xisf', 'dark', '60s'],
    ['v.ser', ser({ frames: 5, utcTicks: ticks('2026-12-20T22:00:00Z'), trailer: true }), 'ser', 'science', 'WASP-12'],
    ['v.adv', concat(new Uint8Array([0x46, 0x53, 0x54, 0x46, 2]), zeros(100)), 'adv', 'science', 'WASP-12'],
    ['i.cr2', concat(new TextEncoder().encode('II*\0\x10\0\0\0CR\x02\0'), zeros(100)), 'raw', 'science', 'WASP-12'],
    ['v.avi', concat(new TextEncoder().encode('RIFF\0\0\0\0AVI LIST'), zeros(100)), 'avi', 'science', 'WASP-12'],
    ['notes.txt', new TextEncoder().encode('clouds after midnight'), 'text', 'other', ''],
  ];
  let n = 0;
  for (const [name, bytes, format, category, group] of cases) {
    const fileId = `cccccccc-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const key = seedFile(name, bytes, category, group, fileId);
    await inspect(inspectDeps(), event(key));
    const ins = fileItem(fileId).inspection as Item;
    assert.equal(ins.status, 'ok', `${name}: ${JSON.stringify(ins)}`);
    assert.equal(ins.format, format, name);
  }
  // XISF says Dark and it was uploaded as a dark: no type warning. SER timestamps were seen.
  assert.equal((fileItem('cccccccc-0000-4000-8000-000000000003').inspection as Item).timestamps, true);
  // The text file was never read: there is nothing to inspect in it.
  assert.ok(!reads().some((c) => String(c.input.Key).endsWith('notes.txt')));
});

test('a corrupt file is recorded as unreadable, with a warning; a raw file that is not one is flagged', async () => {
  const key = seedFile('broken.fits', new TextEncoder().encode('this is not a FITS file at all'.padEnd(4000, '!')));
  await inspect(inspectDeps(), event(key));
  const item = fileItem();
  assert.equal((item.inspection as Item).status, 'error');
  assert.equal((item.inspection as Item).format, 'fits');
  assert.deepEqual(codes(item), ['unreadable']);
  const raw = seedFile('fake.nef', new TextEncoder().encode('GIF89a'.padEnd(64)), 'science', 'WASP-12', 'cccccccc-0000-4000-8000-000000000002');
  await inspect(inspectDeps(), event(raw));
  assert.equal((fileItem('cccccccc-0000-4000-8000-000000000002').inspection as Item).code, 'format-mismatch');
});

test('a type mismatch: a "dark" whose header says Light', async () => {
  const key = seedFile('d.fits', simpleFits([['IMAGETYP', 'Light Frame'], ['DATE-OBS', '2026-12-20T22:00:00']]), 'dark', '60s');
  await inspect(inspectDeps(), event(key));
  assert.deepEqual(codes(fileItem()), ['type-mismatch']);
});

test('the read budget: inspection never reads more than MAX_READ_BYTES of an object', async () => {
  const key = seedFile('archive.zip', zip([{ name: 'a.fits', compressed: 10, uncompressed: 10 }]), 'archive', '');
  const before = reads().length;
  await inspect(inspectDeps(), event(key));
  for (const c of reads().slice(before)) {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(String(c.input.Range))!;
    assert.ok(Number(b) - Number(a) + 1 <= MAX_READ_BYTES);
  }
});

// ------------------------------------------------------------ through the API: uploads, completion, submit

function apiDeps(): ResponsesDeps {
  return {
    db: db.client,
    tables: { responses: 'responses', requests: 'requests', profile: 'profiles', applications: 'applications', authz: 'authz' },
    s3,
    presign: (command, options) => getSignedUrl(signer, command as PutObjectCommand, options),
    bucket: BUCKET,
    mailer: { client: { send: async () => ({}) }, from: 'ObservatoryGrid <no-reply@example.test>', configurationSet: 'cfg', siteOrigin: 'https://example.test' }, // email isn't under test here (T-073)
    analysis: { configured: false, start: async () => 'unconfigured', stop: async () => {} }, // analysis isn't under test here (T-082)
    clock: () => NOW,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  };
}
const handler = api(responsesRoutes(apiDeps));

async function call(routeKey: string, params: Record<string, string>, body?: unknown) {
  const result = await handler({
    routeKey, headers: {}, pathParameters: params, body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false,
    requestContext: { authorizer: { lambda: { sub: OBS, username: 'u', permissions: 'authenticated observer', features: 'responses requests' } } },
  } as unknown as APIGatewayProxyEventV2);
  return { status: result.statusCode, body: JSON.parse(String(result.body)) as Item };
}

/** A licensed response (zip or frames) through the API; returns its API id. */
async function licensed(mode: 'zip' | 'frames'): Promise<string> {
  const created = await call('POST /api/requests/{id}/responses', { id: REQ }, { night: { kind: 'window', index: 0 }, mode });
  assert.equal(created.status, 201);
  const id = String((created.body.response as Item).id);
  assert.equal((await call('POST /api/responses/{id}/license', { id }, { version: OBSERVATION_LICENSE.version })).status, 200);
  return id;
}

/** Starts an upload and "the browser" puts its bytes (multipart: one part, completed by S3 on the API's call). */
async function upload(id: string, input: Item, bytes: Uint8Array): Promise<{ uid: string; key: string; parts?: Item[] }> {
  const started = await call('POST /api/responses/{id}/uploads', { id }, { ...input, bytes: bytes.length });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const u = started.body.upload as Item;
  const item = db.tables.responses.find((r) => r.id === u.id)!;
  const key = String(item.s3Key);
  if (u.kind === 'multipart') {
    const etag = s3.putPart(String(item.s3UploadId), 1, bytes.length);
    return { uid: String(u.id), key, parts: [{ partNumber: 1, etag }] };
  }
  s3.putBytes(key, bytes);
  return { uid: String(u.id), key };
}

test('a zip with an executable: flagged on arrival, and submit is refused', async () => {
  const id = await licensed('zip');
  const bytes = zip([{ name: 'frames/a.fits', compressed: 1000, uncompressed: 2000 }, { name: 'tools/run.exe', compressed: 10, uncompressed: 10 }]);
  const { uid, key, parts } = await upload(id, { category: 'archive', group: '', name: 'night.zip' }, bytes);
  const done = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, { parts });
  assert.equal(done.status, 201);
  s3.bodies.set(key, bytes);
  await inspect(inspectDeps(), event(key));
  const file = db.tables.responses.find((r) => String(r.sk).startsWith('FILE#'))!;
  const ins = file.inspection as Item;
  assert.equal(ins.format, 'zip');
  assert.deepEqual((ins.zip as Item).flags, ['executable']);
  assert.deepEqual((file.warnings as Item[]).map((w) => [w.code, w.blocking]), [['zip-executable', true]]);
  // The entry name is kept (it is the observer's archive, shown to them), but never logged.
  assert.doesNotMatch(logs.join('\n'), /run\.exe|night\.zip/);
  const submit = await call('POST /api/responses/{id}/submit', { id });
  assert.equal(submit.status, 409);
  assert.equal(submit.body.error, 'cannot_submit');
  assert.match(JSON.stringify(submit.body), /programs or scripts/);
});

test('a safe zip passes, and submit is then allowed', async () => {
  const id = await licensed('zip');
  const bytes = zip([{ name: 'frames/a.fits', compressed: 1000, uncompressed: 2000 }]);
  const { uid, key, parts } = await upload(id, { category: 'archive', group: '', name: 'night.zip' }, bytes);
  assert.equal((await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, { parts })).status, 201);
  // Before inspection the zip can't be shown to be safe.
  assert.equal((await call('POST /api/responses/{id}/submit', { id })).status, 409);
  s3.bodies.set(key, bytes);
  await inspect(inspectDeps(), event(key));
  assert.equal((await call('POST /api/responses/{id}/submit', { id })).status, 200);
});

test('an object that arrives before completion: the result waits on the upload and moves to the file', async () => {
  const id = await licensed('frames');
  const bytes = simpleFits([['IMAGETYP', 'Light'], ['FILTER', 'R'], ['SITELAT', SECRET_LAT]]);
  const { uid, key } = await upload(id, { category: 'science', group: 'WASP-12/R', name: 'a.fits' }, bytes);
  const result = await inspect(inspectDeps(), event(key));
  assert.deepEqual(result.outcomes, { 'inspected-upload': 1 });
  const pending = db.tables.responses.find((r) => String(r.sk).startsWith('UPLOAD#'))!;
  assert.equal((pending.inspection as Item).hasLocation, true);
  const done = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, {});
  assert.equal(done.status, 201);
  const file = db.tables.responses.find((r) => String(r.sk).startsWith('FILE#'))!;
  assert.equal((file.inspection as Item).hasLocation, true);
  assert.deepEqual(codes(file), ['location-present']);
  assert.equal(file.inspectedAt, pending.inspectedAt);
  assert.equal(db.tables.responses.filter((r) => String(r.sk).startsWith('UPLOAD#')).length, 0);
  // The API shows it, with its warnings.
  const view = await call('GET /api/responses/{id}', { id });
  assert.match(JSON.stringify(view.body), /location-present/);
});

test('completion racing inspection: a result written between the read and the transaction is not lost', async () => {
  const id = await licensed('frames');
  const bytes = simpleFits([['IMAGETYP', 'Light'], ['OBSERVER', SECRET_NAME]]);
  const { uid, key } = await upload(id, { category: 'science', group: 'WASP-12', name: 'a.fits' }, bytes);
  // Inspection runs right before completion's transaction (it already read the upload without a result).
  let raced = false;
  db.before = (name) => {
    if (name !== 'TransactWriteCommand' || raced) return;
    raced = true;
    const pending = db.tables.responses.find((r) => String(r.sk).startsWith('UPLOAD#'))!;
    Object.assign(pending, { inspection: { status: 'ok', format: 'fits', properties: {}, hasLocation: false, hasObserver: true }, warnings: [], inspectedAt: 'then' });
  };
  const done = await call('POST /api/responses/{id}/uploads/{uid}/complete', { id, uid }, {});
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.ok(raced);
  const file = db.tables.responses.find((r) => String(r.sk).startsWith('FILE#'))!;
  assert.equal((file.inspection as Item).hasObserver, true);
  assert.equal(file.inspectedAt, 'then');
  // The counters moved once.
  const response = db.tables.responses.find((r) => String(r.sk).startsWith('RESP#'))!;
  assert.equal(response.fileCount, 1);
  assert.equal(response.uploads, 0);
  // And inspection arriving now writes to the file.
  db.before = undefined;
  assert.deepEqual((await inspect(inspectDeps(), event(key))).outcomes, { inspected: 1 });
});

test('deleted and unknown objects: nothing read for an aborted upload, a gone object ends quietly, other keys are ignored', async () => {
  // No file or upload holds it (aborted, or the file deleted): not even read.
  const key = `responses/${REQ}/${RESP}/science/WASP-12/cccccccc-0000-4000-8000-000000000009-x.fits`;
  s3.putBytes(key, simpleFits([]));
  assert.deepEqual((await inspect(inspectDeps(), event(key))).outcomes, { orphan: 1 });
  assert.equal(reads().length, 0);
  // The item is there but the object was deleted meanwhile.
  const gone = seedFile('g.fits', simpleFits([]));
  s3.objects.delete(gone);
  assert.deepEqual((await inspect(inspectDeps(), event(gone, 5760))).outcomes, { gone: 1 });
  assert.equal(fileItem().inspection, undefined);
  // The analysis archive, another bucket, a malformed record.
  assert.deepEqual((await inspect(inspectDeps(), event(`responses/${REQ}/${RESP}/archive.tar`, 10))).outcomes, { ignored: 1 });
  assert.deepEqual((await inspect(inspectDeps(), event(gone, 10, 'another-bucket'))).outcomes, { ignored: 1 });
  assert.deepEqual(await inspect(inspectDeps(), { Records: [null, {}] }), { received: 2, outcomes: { ignored: 2 } });
  assert.deepEqual(await inspect(inspectDeps(), {}), { received: 0, outcomes: {} });
  assert.doesNotMatch(logs.join('\n'), /x\.fits|g\.fits|archive\.tar|another-bucket/);
});

test('idempotent: a duplicated or retried event stores the same result', async () => {
  const key = seedFile('f.fits', simpleFits([['IMAGETYP', 'Light'], ['FILTER', 'R']]));
  await inspect(inspectDeps(), event(key));
  const first = structuredClone(fileItem());
  await inspect(inspectDeps(), event(key));
  assert.deepEqual(fileItem(), first);
  // An AWS failure is thrown, for Lambda to retry the event.
  const failing = { ...inspectDeps(), s3: { send: async (cmd: unknown) => { if (cmd instanceof GetObjectCommand) throw Object.assign(new Error('x'), { name: 'SlowDown' }); return s3.send(cmd); } } };
  await assert.rejects(inspect(failing, event(key)), /x/);
});
