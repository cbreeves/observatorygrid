// SPDX-License-Identifier: Apache-2.0
// Retention of responses' files (docs/design/request-responses.md §2 decision 5, §4, §7, §8; T-074): the close hook
// (close, cancel, expiry on read and in the sweep, and its self-healing retry), a response created on an ended
// request, and the daily sweep: the warning sent once per request 30 days before, deletion by prefix (paginated) at
// the end with the quota released and the record kept, unsubmitted and removed responses, and stale reservations.
// In-memory tables, bucket and mailer; no AWS.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { PutObjectCommand } from '@aws-sdk/client-s3';
import { SendEmailCommand } from '@aws-sdk/client-sesv2';
import { awsError, BUCKET, FakeDb, FakeS3, signer, type Item } from './responses-fakes.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import { api } from '../src/lib/middleware.ts';
import { expireIfDue, type RequestsDeps, type StoredRequest } from '../src/lib/requests-store.ts';
import { requestsRoutes, sweepExpired } from '../src/handlers/requests.ts';
import { responsesRoutes, type ResponsesDeps } from '../src/handlers/responses.ts';
import { monthsBetween, retentionOf, setResponsesRetention, uploadRetentionOf } from '../src/lib/response-retention.ts';
import { deletePrefix, retentionWarningEmail, sweep, type SweepDeps } from '../src/handlers/responses-sweep.ts';

const OWNER = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const OBS = '7d7d7d7d-bbbb-4ccc-8ddd-444444444444';
const REQ = 'aaaaaaaa-0000-4000-8000-000000000001';
const REQ2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-21T12:00:00.000Z');

let db: FakeDb;
let s3: FakeS3;
let logs: string[];
let mails: Item[];
let failMail: boolean;
let clock: number;
let ids: number;
const original = { log: console.log, error: console.error };

beforeEach(() => {
  db = new FakeDb();
  s3 = new FakeS3();
  logs = [];
  mails = [];
  failMail = false;
  clock = NOW;
  ids = 0;
  process.env.USAGE_TABLE = 'usage';
  setUsageWriter(async () => {});
  console.log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  db.tables.profiles.push({ sub: OWNER, givenName: 'Ada', familyName: 'Lovelace', email: 'ada@example.org' });
});

afterEach(() => {
  console.log = original.log;
  console.error = original.error;
  setUsageWriter(undefined);
  delete process.env.USAGE_TABLE;
});

function request(id: string, status: string, extra: Item = {}): Item {
  return {
    pk: `REQ#${id}`, sk: 'META', id, ownerSub: OWNER, status, version: 1,
    data: { title: 'Transit', time: { mode: 'windows', windows: [{ startUtc: '2027-01-10T21:00:00Z', endUtc: '2027-01-11T01:00:00Z' }] }, requirements: [], targets: [{ name: 'WASP-12' }] },
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', publishedAt: '2026-12-01T00:00:00.000Z', ...extra,
  };
}

function response(id: string, status: string, extra: Item = {}, requestId = REQ): Item {
  return {
    pk: `REQ#${requestId}`, sk: `RESP#${id}`, id, requestId, observerSub: OBS, observerName: 'Grace', night: { kind: 'window', index: 0 },
    mode: 'frames', status, bytes: 0, fileCount: 0, reservedBytes: 0, uploads: 0, usedBytes: 0, note: '', externalLinks: [],
    createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z', ...extra,
  };
}

const rid = (n: number) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fid = (n: number) => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
const responseItem = (id: string, requestId = REQ) => db.find('responses', { pk: `REQ#${requestId}`, sk: `RESP#${id}` });
const quota = () => db.find('responses', { pk: `OBS#${OBS}`, sk: 'QUOTA' })!;

function requestsDeps(): RequestsDeps {
  return {
    db: db.client, table: 'requests', store: { writeWithAudit: async () => assert.fail('no audit') } as unknown as RequestsDeps['store'],
    clock: () => clock, newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    equipmentTable: 'equipment', profileTable: 'profiles', applicationsTable: 'applications',
    kms: { send: async () => assert.fail('no kms') }, dataKeyId: 'k', responsesTable: 'responses',
  };
}

function event(routeKey: string, id: string, sub: string, permissions: string, body?: unknown) {
  return {
    routeKey, headers: {}, pathParameters: { id }, body: body === undefined ? undefined : JSON.stringify(body), isBase64Encoded: false,
    requestContext: { authorizer: { lambda: { sub, username: 'u', permissions, features: 'responses requests' } } },
  } as unknown as APIGatewayProxyEventV2;
}

// ------------------------------------------------------------ dates

test('retention dates: the end + 365 days, bucketed by month; reservations stale after 8 days; the months between', () => {
  assert.deepEqual(retentionOf('2026-12-21T12:00:00.000Z'), { retainUntil: '2027-12-21T12:00:00.000Z', retainBucket: '2027-12' });
  // 2028 is a leap year: 365 days, not "the same date next year".
  assert.deepEqual(retentionOf('2027-03-01T00:00:00.000Z'), { retainUntil: '2028-02-29T00:00:00.000Z', retainBucket: '2028-02' });
  assert.deepEqual(uploadRetentionOf('2026-12-21T12:00:00.000Z'), { retainUntil: '2026-12-29T12:00:00.000Z', retainBucket: 'UPLOAD' });
  assert.deepEqual(monthsBetween(Date.parse('2026-11-30T00:00:00Z'), Date.parse('2027-02-01T00:00:00Z')), ['2026-11', '2026-12', '2027-01', '2027-02']);
});

// ------------------------------------------------------------ the close hook

test('closing or cancelling a request sets its responses\' retention once; publishing does not', async () => {
  db.tables.requests.push(request(REQ, 'published'), request(REQ2, 'draft'));
  db.tables.responses.push(response(rid(1), 'submitted'), response(rid(2), 'draft'), response(rid(3), 'submitted', { retainUntil: '2027-06-01T00:00:00.000Z', retainBucket: '2027-06' }));
  const routes = api(requestsRoutes(requestsDeps));
  const r = await routes(event('POST /api/requests/{id}/close', REQ, OWNER, 'authenticated requests:create'));
  assert.equal(r.statusCode, 200, String(r.body));
  const expected = retentionOf(new Date(NOW).toISOString());
  for (const n of [1, 2]) {
    assert.equal(responseItem(rid(n))!.retainUntil, expected.retainUntil);
    assert.equal(responseItem(rid(n))!.retainBucket, expected.retainBucket);
  }
  // One that had a retention keeps it.
  assert.equal(responseItem(rid(3))!.retainUntil, '2027-06-01T00:00:00.000Z');
  assert.equal(db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' })!.retentionSetAt, new Date(NOW).toISOString());
  // Publish starts nothing; cancelling the (now published) second request does.
  await routes(event('POST /api/requests/{id}/publish', REQ2, OWNER, 'authenticated requests:create'));
  db.tables.responses.push(response(rid(4), 'submitted', {}, REQ2));
  assert.equal(responseItem(rid(4), REQ2)!.retainUntil, undefined);
  clock = NOW + DAY;
  assert.equal((await routes(event('POST /api/requests/{id}/cancel', REQ2, OWNER, 'authenticated requests:create'))).statusCode, 200);
  assert.equal(responseItem(rid(4), REQ2)!.retainUntil, retentionOf(new Date(NOW + DAY).toISOString()).retainUntil);
});

test('expiry (on read, and in the daily sweep) sets the retention; a failed hook never fails the request and is retried by the sweep', async () => {
  const past = { data: { ...request(REQ, 'published').data as Item, time: { mode: 'windows', windows: [{ startUtc: '2026-12-01T21:00:00Z', endUtc: '2026-12-02T01:00:00Z' }] } } };
  db.tables.requests.push(request(REQ, 'published', past), request(REQ2, 'published', past));
  db.tables.responses.push(response(rid(1), 'submitted'), response(rid(2), 'submitted', {}, REQ2));
  // Expiry on read.
  const expired = await expireIfDue(requestsDeps(), db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' }) as unknown as StoredRequest);
  assert.equal(expired.status, 'expired');
  assert.equal(responseItem(rid(1))!.retainUntil, retentionOf(new Date(NOW).toISOString()).retainUntil);
  // The second one's hook fails (ResponsesTable unavailable): the expiry stands, nothing is thrown.
  const failing = { ...requestsDeps(), db: { send: async (cmd: unknown) => {
    if ((cmd as { input: Item }).input.TableName === 'responses') throw awsError('ProvisionedThroughputExceededException');
    return db.client.send(cmd as never);
  } } as unknown as RequestsDeps['db'] };
  const second = await expireIfDue(failing, db.find('requests', { pk: `REQ#${REQ2}`, sk: 'META' }) as unknown as StoredRequest);
  assert.equal(second.status, 'expired');
  assert.equal(responseItem(rid(2), REQ2)!.retainUntil, undefined);
  assert.equal(db.find('requests', { pk: `REQ#${REQ2}`, sk: 'META' })!.retentionSetAt, undefined);
  assert.ok(logs.some((l) => l.includes('requests-retention-hook-failed')));
  // The next daily sweep finds the ended request without the stamp and finishes the job, from the expiry time.
  clock = NOW + DAY;
  const result = await sweepExpired(requestsDeps());
  assert.deepEqual(result, { checked: 0, expired: 0, retained: 1 });
  assert.equal(responseItem(rid(2), REQ2)!.retainUntil, retentionOf(new Date(NOW).toISOString()).retainUntil);
  assert.deepEqual(await sweepExpired(requestsDeps()), { checked: 0, expired: 0, retained: 0 });
});

test('the hook is idempotent and only writes retention', async () => {
  db.tables.responses.push(response(rid(1), 'submitted'));
  const before = structuredClone(responseItem(rid(1))!);
  assert.equal(await setResponsesRetention(db.client as never, 'responses', REQ, '2026-12-21T00:00:00.000Z'), 1);
  assert.equal(await setResponsesRetention(db.client as never, 'responses', REQ, '2026-12-25T00:00:00.000Z'), 0);
  const after = responseItem(rid(1))!;
  assert.deepEqual(Object.keys(after).filter((k) => !(k in before)).sort(), ['retainBucket', 'retainUntil']);
  assert.equal(after.retainUntil, '2027-12-21T00:00:00.000Z');
  const query = db.calls.find((c) => c.name === 'QueryCommand')!.input;
  assert.equal(query.ProjectionExpression, 'pk, sk, retainUntil');
  assert.equal(query.Select, 'SPECIFIC_ATTRIBUTES');
});

// ------------------------------------------------------------ responses created on an ended request

function responsesApi() {
  const deps = (): ResponsesDeps => ({
    db: db.client,
    tables: { responses: 'responses', requests: 'requests', profile: 'profiles', applications: 'applications', authz: 'authz' },
    s3, presign: (command, options) => getSignedUrl(signer, command as PutObjectCommand, options), bucket: BUCKET,
    mailer: { client: { send: async () => ({}) }, from: 'ObservatoryGrid <no-reply@example.test>', configurationSet: 'cfg', siteOrigin: 'https://example.test' }, // email isn't under test here (T-073)
    analysis: { configured: false, start: async () => 'unconfigured', stop: async () => {} }, // analysis isn't under test here (T-082)
    clock: () => clock, newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  });
  return api(responsesRoutes(deps));
}

function commitment(id: string): Item {
  return { pk: `REQ#${id}`, sk: `COMMIT#${OBS}`, requestId: id, observerSub: OBS, displayName: 'Grace', status: 'committed', summary: {}, location: { lat: 50, lon: -4 }, committedAt: '2026-12-02T00:00:00.000Z', responses: 0 };
}

test('a response created on a closed request is retained from the close; one created as the request closes too', async () => {
  db.tables.requests.push(request(REQ, 'closed', { closedAt: '2026-12-15T00:00:00.000Z' }), commitment(REQ), request(REQ2, 'published'), commitment(REQ2));
  const call = responsesApi();
  const body = { night: { kind: 'window', index: 0 }, mode: 'frames' };
  const r = await call(event('POST /api/requests/{id}/responses', REQ, OBS, 'authenticated observer', body));
  assert.equal(r.statusCode, 201, String(r.body));
  const created = db.tables.responses.find((i) => i.requestId === REQ)!;
  assert.deepEqual([created.retainUntil, created.retainBucket], ['2026-12-15T00:00:00.000Z'.replace('2026', '2027'), '2027-12']);
  // The request closes while the response is being written (after the close hook listed the responses).
  db.before = (name, input) => {
    if (name !== 'PutCommand' || input.TableName !== 'responses') return;
    Object.assign(db.find('requests', { pk: `REQ#${REQ2}`, sk: 'META' })!, { status: 'closed', closedAt: '2026-12-21T11:59:00.000Z' });
  };
  const raced = await call(event('POST /api/requests/{id}/responses', REQ2, OBS, 'authenticated observer', body));
  assert.equal(raced.statusCode, 201, String(raced.body));
  const second = db.tables.responses.find((i) => i.requestId === REQ2)!;
  assert.equal(second.retainUntil, '2027-12-21T11:59:00.000Z');
  assert.equal(JSON.parse(String(raced.body)).response.retainUntil, '2027-12-21T11:59:00.000Z');
});

test('an upload reservation is in the retention index as stale after 8 days', async () => {
  db.tables.requests.push(request(REQ, 'published'), commitment(REQ));
  const call = responsesApi();
  const r = await call(event('POST /api/requests/{id}/responses', REQ, OBS, 'authenticated observer', { night: { kind: 'window', index: 0 }, mode: 'frames' }));
  const id = JSON.parse(String(r.body)).response.id as string;
  const { version } = (await import('../../shared/legal/observationLicense.ts')).OBSERVATION_LICENSE;
  await call(event('POST /api/responses/{id}/license', id, OBS, 'authenticated observer', { version }));
  const u = await call(event('POST /api/responses/{id}/uploads', id, OBS, 'authenticated observer', { category: 'science', group: 'WASP-12', name: 'a.fits', bytes: 1000 }));
  assert.equal(u.statusCode, 201, String(u.body));
  const upload = db.tables.responses.find((i) => String(i.sk).startsWith('UPLOAD#'))!;
  assert.deepEqual([upload.retainBucket, upload.retainUntil], ['UPLOAD', new Date(NOW + 8 * DAY).toISOString()]);
  // Not exposed by the API.
  assert.doesNotMatch(String(u.body), /retainBucket|UPLOAD/);
});

// ------------------------------------------------------------ the sweep

function sweepDeps(): SweepDeps {
  return {
    db: db.client,
    s3,
    mailer: {
      client: { send: async (cmd: unknown) => {
        assert.ok(cmd instanceof SendEmailCommand);
        if (failMail) throw awsError('MessageRejected');
        mails.push(structuredClone(cmd.input as unknown as Item));
        return {};
      } },
      from: 'ObservatoryGrid <no-reply@example.org>', configurationSet: 'cs', siteOrigin: 'https://observatorygrid.example',
    },
    tables: { responses: 'responses', requests: 'requests', profile: 'profiles' },
    bucket: BUCKET,
    clock: () => clock,
  };
}

const retained = (until: number) => ({ retainUntil: new Date(until).toISOString(), retainBucket: new Date(until).toISOString().slice(0, 7) });

/** A submitted response with `files` files (and objects) of 100 bytes each, counted in the observer's quota. */
function submittedWithFiles(n: number, files: number, until: number, status = 'analyzed', requestId = REQ): string {
  const id = rid(n);
  db.tables.responses.push(response(id, status, { ...retained(until), bytes: files * 100, fileCount: files, usedBytes: files * 100, submittedAt: '2026-12-11T00:00:00.000Z' }, requestId));
  for (let i = 1; i <= files; i++) {
    const key = `responses/${requestId}/${id}/science/WASP-12/${fid(n * 100 + i)}-f${i}.fits`;
    db.tables.responses.push({ pk: `REQ#${requestId}`, sk: `FILE#${id}#${fid(n * 100 + i)}`, id: fid(n * 100 + i), responseId: id, category: 'science', group: 'WASP-12', name: `f${i}.fits`, bytes: 100, s3Key: key, uploadedAt: '2026-12-10T00:00:00.000Z' });
    s3.put(key, 100);
  }
  const q = db.find('responses', { pk: `OBS#${OBS}`, sk: 'QUOTA' });
  if (q) {
    q.usedBytes = Number(q.usedBytes) + files * 100;
    q.storedBytes = Number(q.storedBytes) + files * 100;
  } else {
    db.tables.responses.push({ pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: files * 100, storedBytes: files * 100, reservedBytes: 0 });
  }
  return id;
}

test('the warning: 30 days before, once per request for its submitted responses, with only a link and the date', async () => {
  db.tables.requests.push(request(REQ, 'closed'), request(REQ2, 'closed'));
  const until = NOW + 20 * DAY;
  const a = submittedWithFiles(1, 1, until);
  const b = submittedWithFiles(2, 1, until, 'submitted');
  // Not warned: a draft (the researcher never sees it), one already warned, one due in 40 days, a removed one.
  db.tables.responses.push(response(rid(3), 'draft', retained(until)), response(rid(4), 'analyzed', { ...retained(until), retentionWarnedAt: 'earlier' }));
  submittedWithFiles(5, 1, NOW + 40 * DAY);
  db.tables.responses.push(response(rid(6), 'removed', retained(until), REQ2));
  const result = await sweep(sweepDeps());
  assert.equal(result.warned, 1);
  assert.equal(mails.length, 1);
  const mail = mails[0]!;
  assert.deepEqual((mail.Destination as Item).ToAddresses, ['ada@example.org']);
  assert.equal(mail.ConfigurationSetName, 'cs');
  const text = String(((mail.Content as Item).Simple as Item).Body && (((mail.Content as Item).Simple as Item).Body as Item).Text && ((((mail.Content as Item).Simple as Item).Body as Item).Text as Item).Data);
  assert.match(text, /files of 2 responses/);
  assert.match(text, new RegExp(new Date(until).toISOString().slice(0, 10)));
  assert.match(text, /https:\/\/observatorygrid\.example\/requests\/mine/);
  assert.doesNotMatch(text, /f1\.fits|WASP|Grace|responses\//);
  for (const id of [a, b]) assert.equal(responseItem(id)!.retentionWarnedAt, new Date(NOW).toISOString());
  assert.equal(responseItem(rid(3))!.retentionWarnedAt, undefined);
  // Once: the next days send nothing more.
  clock = NOW + DAY;
  assert.equal((await sweep(sweepDeps())).warned, 0);
  clock = NOW + 5 * DAY;
  assert.equal((await sweep(sweepDeps())).warned, 0);
  assert.equal(mails.length, 1);
  assert.doesNotMatch(logs.join('\n'), /ada@example\.org|responses\/|f1\.fits/);
});

test('a failed send gives the warning back to the next run', async () => {
  db.tables.requests.push(request(REQ, 'closed'));
  const id = submittedWithFiles(1, 1, NOW + 10 * DAY);
  failMail = true;
  const first = await sweep(sweepDeps());
  assert.deepEqual([first.warned, first.failed], [0, 1]);
  assert.equal(responseItem(id)!.retentionWarnedAt, undefined);
  failMail = false;
  clock = NOW + DAY;
  assert.equal((await sweep(sweepDeps())).warned, 1);
  assert.equal(mails.length, 1);
});

test('expiry: every object under the prefix goes (paginated), file items and their quota go, the record stays as files-expired', async () => {
  db.tables.requests.push(request(REQ, 'closed'));
  const id = submittedWithFiles(1, 3, NOW - DAY);
  // A stray object (a delete that failed earlier) and the analysis archive, under the same prefix.
  s3.put(`responses/${REQ}/${id}/science/WASP-12/${fid(999)}-stray.fits`, 7);
  s3.put(`responses/${REQ}/${id}/archive.tar`, 9);
  // Another response's objects stay.
  const other = submittedWithFiles(2, 1, NOW + 100 * DAY);
  db.tables.responses.push({ pk: `REQ#${REQ}`, sk: `CMT#${id}#2026-12-12T00:00:00.000Z#c1`, id: 'c1', text: 'thanks' });
  s3.listPage = 2;
  const result = await sweep(sweepDeps());
  assert.deepEqual({ ...result }, { warned: 0, expired: 1, released: 0, objects: 5, quotasChecked: 0, quotasRepaired: 0, failed: 0 });
  assert.deepEqual([...s3.objects.keys()].filter((k) => k.includes(id)), []);
  assert.equal([...s3.objects.keys()].filter((k) => k.includes(other)).length, 1);
  // Three pages of two keys, three DeleteObjects calls.
  assert.equal(s3.calls.filter((c) => c.name === 'ListObjectsV2Command').length, 3);
  assert.equal(s3.calls.filter((c) => c.name === 'DeleteObjectsCommand').length, 3);
  assert.equal(s3.calls.filter((c) => c.name === 'DeleteObjectCommand').length, 0);
  const r = responseItem(id)!;
  assert.equal(r.status, 'files-expired');
  assert.equal(r.filesExpiredAt, new Date(NOW).toISOString());
  assert.equal(r.retainBucket, undefined, 'out of the index');
  assert.equal(r.retainUntil, new Date(NOW - DAY).toISOString());
  assert.deepEqual([r.bytes, r.fileCount], [300, 3], 'the totals stay as a record');
  assert.equal(db.tables.responses.filter((i) => String(i.sk).startsWith(`FILE#${id}#`)).length, 0);
  assert.ok(db.find('responses', { pk: `REQ#${REQ}`, sk: `CMT#${id}#2026-12-12T00:00:00.000Z#c1` }), 'comments stay');
  assert.deepEqual([quota().usedBytes, quota().storedBytes], [100, 100]);
  // Nothing left to do.
  clock = NOW + DAY;
  assert.deepEqual(await sweep(sweepDeps()), { warned: 0, expired: 0, released: 0, objects: 0, quotasChecked: 0, quotasRepaired: 0, failed: 0 });
  assert.deepEqual([quota().usedBytes, quota().storedBytes], [100, 100]);
});

test('expiry of an archived response (T-083) deletes its archive objects; the file items go and the record stays', async () => {
  db.tables.requests.push(request(REQ, 'closed'));
  const id = submittedWithFiles(1, 2, NOW - DAY, 'archived');
  // As the archive task leaves a frames-mode response: the originals gone, the tar under the prefix.
  for (const key of [...s3.objects.keys()]) s3.objects.delete(key);
  s3.put(`responses/${REQ}/${id}/archive.tar`, 2048);
  // A zip-mode response: its zip at the file's key (in Glacier IR) and the side files beside it.
  const zipped = submittedWithFiles(2, 1, NOW - DAY, 'archived');
  for (const name of ['analysis.csv', 'analysis.json', 'LICENSE.txt', 'manifest.json']) s3.put(`responses/${REQ}/${zipped}/${name}`, 10);
  const result = await sweep(sweepDeps());
  assert.deepEqual({ ...result }, { warned: 0, expired: 2, released: 0, objects: 6, quotasChecked: 0, quotasRepaired: 0, failed: 0 });
  assert.equal(s3.objects.size, 0);
  for (const r of [id, zipped]) assert.equal(responseItem(r)!.status, 'files-expired');
  assert.equal(db.tables.responses.filter((i) => String(i.sk).startsWith('FILE#')).length, 0);
  assert.deepEqual([quota().usedBytes, quota().storedBytes], [0, 0]);
});

test('a run that fails part-way is finished by the next, and nothing is counted twice', async () => {
  db.tables.requests.push(request(REQ, 'closed'));
  const id = submittedWithFiles(1, 2, NOW - DAY);
  // The status update fails after the objects and file items went.
  let broken = true;
  db.before = (name, input) => {
    if (broken && name === 'UpdateCommand' && String(input.UpdateExpression).includes(':expired')) throw awsError('InternalServerError');
  };
  assert.equal((await sweep(sweepDeps())).failed, 1);
  assert.equal(responseItem(id)!.status, 'analyzed');
  broken = false;
  const result = await sweep(sweepDeps());
  assert.deepEqual([result.expired, result.failed], [1, 0]);
  assert.equal(responseItem(id)!.status, 'files-expired');
  assert.deepEqual([quota().usedBytes, quota().storedBytes], [0, 0]);
});

test('expiry of an unsubmitted response deletes it whole; a removed one keeps its status and leaves the index', async () => {
  db.tables.requests.push(request(REQ, 'closed'));
  db.tables.responses.push(response(rid(1), 'licensed', { ...retained(NOW - DAY), bytes: 100, fileCount: 1, usedBytes: 100 }));
  db.tables.responses.push({ pk: `REQ#${REQ}`, sk: `FILE#${rid(1)}#${fid(1)}`, id: fid(1), responseId: rid(1), bytes: 100, s3Key: `responses/${REQ}/${rid(1)}/other/_/${fid(1)}-n.txt` });
  db.tables.responses.push({ pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: 100, storedBytes: 100, reservedBytes: 0 });
  s3.put(`responses/${REQ}/${rid(1)}/other/_/${fid(1)}-n.txt`, 100);
  db.tables.responses.push(response(rid(2), 'removed', { ...retained(NOW - DAY), removal: { reason: 'spam', at: '2026-12-12T00:00:00.000Z' } }));
  const result = await sweep(sweepDeps());
  assert.equal(result.expired, 1);
  assert.equal(responseItem(rid(1)), undefined);
  assert.equal(s3.objects.size, 0);
  assert.deepEqual([quota().usedBytes, quota().storedBytes], [0, 0]);
  const removed = responseItem(rid(2))!;
  assert.equal(removed.status, 'removed');
  assert.equal(removed.retainBucket, undefined);
});

test('stale upload reservations (older than 8 days) are released: multipart aborted, quota and response settled', async () => {
  db.tables.requests.push(request(REQ, 'published'));
  db.tables.responses.push(response(rid(1), 'licensed', { reservedBytes: 3000, uploads: 2, usedBytes: 3000 }));
  db.tables.responses.push({ pk: `OBS#${OBS}`, sk: 'QUOTA', usedBytes: 3000, storedBytes: 0, reservedBytes: 3000 });
  const staleKey = `responses/${REQ}/${rid(1)}/science/WASP-12/${fid(1)}-a.fits`;
  const { UploadId } = (await s3.send(new (await import('@aws-sdk/client-s3')).CreateMultipartUploadCommand({ Bucket: BUCKET, Key: staleKey }))) as { UploadId: string };
  const created = (at: number) => new Date(at).toISOString();
  db.tables.responses.push(
    { pk: `REQ#${REQ}`, sk: `UPLOAD#${rid(1)}#u1`, id: 'u1', responseId: rid(1), fileId: fid(1), bytes: 1000, s3Key: staleKey, kind: 'multipart', s3UploadId: UploadId, createdAt: created(NOW - 9 * DAY), ...uploadRetentionOf(created(NOW - 9 * DAY)) },
    { pk: `REQ#${REQ}`, sk: `UPLOAD#${rid(1)}#u2`, id: 'u2', responseId: rid(1), fileId: fid(2), bytes: 2000, s3Key: `responses/${REQ}/${rid(1)}/science/WASP-12/${fid(2)}-b.fits`, kind: 'put', createdAt: created(NOW - 7 * DAY), ...uploadRetentionOf(created(NOW - 7 * DAY)) },
  );
  const result = await sweep(sweepDeps());
  assert.equal(result.released, 1);
  assert.equal(s3.uploads.size, 0, 'aborted');
  assert.equal(db.find('responses', { pk: `REQ#${REQ}`, sk: `UPLOAD#${rid(1)}#u1` }), undefined);
  assert.ok(db.find('responses', { pk: `REQ#${REQ}`, sk: `UPLOAD#${rid(1)}#u2` }), 'a 7-day-old one stays');
  assert.deepEqual([quota().usedBytes, quota().reservedBytes], [2000, 2000]);
  const r = responseItem(rid(1))!;
  assert.deepEqual([r.usedBytes, r.reservedBytes, r.uploads], [2000, 2000, 1]);
  // Twice is the same as once.
  assert.equal((await sweep(sweepDeps())).released, 0);
  assert.deepEqual([quota().usedBytes, quota().reservedBytes], [2000, 2000]);
});

test('deleting by prefix pages through the listing and never deletes outside the prefix', async () => {
  for (let i = 0; i < 2500; i++) s3.put(`responses/${REQ}/${rid(1)}/science/x/${i}.fits`, 1);
  s3.put(`responses/${REQ}/${rid(10)}/science/x/0.fits`, 1);
  assert.equal(await deletePrefix({ s3, bucket: BUCKET }, `responses/${REQ}/${rid(1)}/`), 2500);
  assert.deepEqual([...s3.objects.keys()], [`responses/${REQ}/${rid(10)}/science/x/0.fits`]);
  const batches = s3.calls.filter((c) => c.name === 'DeleteObjectsCommand').map((c) => ((c.input.Delete as Item).Objects as unknown[]).length);
  assert.deepEqual(batches, [1000, 1000, 500]);
});

test('the warning email names no file, comment or observer', () => {
  const email = retentionWarningEmail({ name: 'Ada Lovelace', responses: 1, deleteOn: '2027-12-21T12:00:00.000Z', siteOrigin: 'https://x.example/' });
  assert.match(email.text, /^Hello Ada Lovelace,/);
  assert.match(email.text, /files of a response .* deleted on 2027-12-21/);
  assert.match(email.text, /https:\/\/x\.example\/requests\/mine/);
  assert.match(email.subject, /30 days/);
});

// ------------------------------------------------------------ quota repair (T-124)

const OBS2 = '6c6c6c6c-bbbb-4ccc-8ddd-555555555555';
const quotaOf = (sub: string) => db.find('responses', { pk: `OBS#${sub}`, sk: 'QUOTA' })!;
const checkDue = (at: number) => ({ retainBucket: 'QUOTA', retainUntil: new Date(at).toISOString() });

test('quota repair: a counter that drifted (a release lost after its item was deleted) is recomputed from the items', async () => {
  db.tables.requests.push(request(REQ, 'published'), request(REQ2, 'published'));
  // Two responses with files (300 + 100 bytes stored), and an upload in progress (50 bytes reserved) on a third.
  submittedWithFiles(1, 3, NOW + 300 * DAY);
  submittedWithFiles(2, 1, NOW + 300 * DAY, 'analyzed', REQ2);
  db.tables.responses.push(response(rid(3), 'licensed', { reservedBytes: 50, uploads: 1, usedBytes: 50 }));
  db.tables.responses.push({ pk: `REQ#${REQ}`, sk: `UPLOAD#${rid(3)}#u1`, id: 'u1', responseId: rid(3), bytes: 50, ...uploadRetentionOf(new Date(NOW).toISOString()) });
  // The counters say more than the items hold: a deleted file (1000 bytes) and an aborted upload (70) never released.
  Object.assign(quotaOf(OBS), { usedBytes: 1520, storedBytes: 1400, reservedBytes: 120, ...checkDue(NOW - 1000) });
  // Another observer's quota, not due yet: untouched (although it is wrong: they have no files).
  db.tables.responses.push({ pk: `OBS#${OBS2}`, sk: 'QUOTA', usedBytes: 5, storedBytes: 5, reservedBytes: 0, ...checkDue(NOW + DAY) });

  const result = await sweep(sweepDeps());
  assert.deepEqual([result.quotasChecked, result.quotasRepaired, result.failed], [1, 1, 0]);
  const q = quotaOf(OBS);
  assert.deepEqual([q.usedBytes, q.storedBytes, q.reservedBytes], [450, 400, 50]);
  // Next check in a week; it stays in the index.
  assert.deepEqual([q.retainBucket, q.retainUntil], ['QUOTA', new Date(NOW + 7 * DAY).toISOString()]);
  assert.deepEqual([quotaOf(OBS2).usedBytes, quotaOf(OBS2).retainUntil], [5, new Date(NOW + DAY).toISOString()]);
  // The log has counts only: no sub.
  assert.ok(logs.every((l) => !l.includes(OBS) && !l.includes(OBS2)));

  // Not due again until next week; then checked and right, while the other observer's, due now, is corrected.
  assert.equal((await sweep(sweepDeps())).quotasChecked, 0);
  clock = NOW + 7 * DAY;
  const later = await sweep(sweepDeps());
  assert.deepEqual([later.quotasChecked, later.quotasRepaired], [2, 1]);
  assert.deepEqual([quotaOf(OBS).usedBytes, quotaOf(OBS).storedBytes, quotaOf(OBS).reservedBytes], [450, 400, 50]);
  assert.deepEqual([quotaOf(OBS2).usedBytes, quotaOf(OBS2).storedBytes], [0, 0]);
});

test('quota repair: a counter too low is raised; an observer with nothing left goes to zero', async () => {
  db.tables.requests.push(request(REQ, 'published'));
  submittedWithFiles(1, 2, NOW + 300 * DAY);
  Object.assign(quotaOf(OBS), { usedBytes: 0, storedBytes: 0, reservedBytes: 0, ...checkDue(NOW) });
  db.tables.responses.push({ pk: `OBS#${OBS2}`, sk: 'QUOTA', usedBytes: 900, storedBytes: 800, reservedBytes: 100, ...checkDue(NOW) });
  const result = await sweep(sweepDeps());
  assert.deepEqual([result.quotasChecked, result.quotasRepaired], [2, 2]);
  assert.deepEqual([quotaOf(OBS).usedBytes, quotaOf(OBS).storedBytes], [200, 200]);
  assert.deepEqual([quotaOf(OBS2).usedBytes, quotaOf(OBS2).storedBytes, quotaOf(OBS2).reservedBytes], [0, 0, 0]);
});

test('quota repair: a quota that changes while it is recomputed is left alone for the next run', async () => {
  db.tables.requests.push(request(REQ, 'published'));
  submittedWithFiles(1, 2, NOW + 300 * DAY);
  Object.assign(quotaOf(OBS), { usedBytes: 999, storedBytes: 999, reservedBytes: 0, ...checkDue(NOW) });
  // An upload starts while the sweep reads the observer's items.
  let raced = false;
  db.before = (name, input) => {
    if (!raced && name === 'QueryCommand' && input.IndexName === 'by-observer') {
      raced = true;
      const q = quotaOf(OBS);
      q.usedBytes = Number(q.usedBytes) + 10;
      q.reservedBytes = Number(q.reservedBytes) + 10;
    }
  };
  const result = await sweep(sweepDeps());
  assert.ok(raced);
  assert.deepEqual([result.quotasChecked, result.quotasRepaired, result.failed], [0, 0, 0]);
  assert.deepEqual([quotaOf(OBS).usedBytes, quotaOf(OBS).retainUntil], [1009, new Date(NOW).toISOString()], 'unchanged, still due');
  db.before = undefined;
  // The next run sees the reservation's item missing (the upload never wrote one here) and corrects everything.
  clock = NOW + DAY;
  const next = await sweep(sweepDeps());
  assert.deepEqual([next.quotasChecked, next.quotasRepaired], [1, 1]);
  assert.deepEqual([quotaOf(OBS).usedBytes, quotaOf(OBS).storedBytes, quotaOf(OBS).reservedBytes], [200, 200, 0]);
});

test('quota repair: an erased observer\'s quota (gone since listed) is skipped; an error is counted and the run goes on', async () => {
  db.tables.requests.push(request(REQ, 'published'));
  submittedWithFiles(1, 1, NOW + 300 * DAY);
  Object.assign(quotaOf(OBS), { usedBytes: 7, storedBytes: 7, reservedBytes: 0, ...checkDue(NOW) });
  db.tables.responses.push({ pk: `OBS#${OBS2}`, sk: 'QUOTA', usedBytes: 1, storedBytes: 1, reservedBytes: 0, ...checkDue(NOW - 1) });
  let failed = false;
  db.before = (name, input) => {
    // The first quota read: deleted meanwhile (erasure).
    if (name === 'GetCommand' && (input.Key as Item).pk === `OBS#${OBS2}`) db.tables.responses = db.tables.responses.filter((i) => i.pk !== `OBS#${OBS2}`);
    if (!failed && name === 'QueryCommand' && input.IndexName === 'by-observer') {
      failed = true;
      throw awsError('ProvisionedThroughputExceededException');
    }
  };
  const result = await sweep(sweepDeps());
  assert.deepEqual([result.quotasChecked, result.failed], [0, 1]);
  assert.equal(db.find('responses', { pk: `OBS#${OBS2}`, sk: 'QUOTA' }), undefined, 'not recreated');
  assert.ok(logs.some((l) => l.includes('"step":"quota"') && l.includes('ProvisionedThroughputExceededException')));
  db.before = undefined;
  const next = await sweep(sweepDeps());
  assert.deepEqual([next.quotasChecked, next.quotasRepaired], [1, 1]);
  assert.equal(quotaOf(OBS).usedBytes, 100);
});

// ------------------------------------------------------------ deleting a request with responses (T-124)

test('a draft request with responses cannot be deleted (409 has_responses); one without can', async () => {
  // REQ was published, got a response, and was unpublished back to draft.
  db.tables.requests.push(request(REQ, 'draft'), request(REQ2, 'draft'));
  db.tables.requests.push({ pk: `REQ#${REQ}`, sk: `COMMIT#${OBS}`, observerSub: OBS, status: 'committed' });
  db.tables.responses.push(response(rid(1), 'draft'));
  const routes = api(requestsRoutes(requestsDeps));
  const refused = await routes(event('DELETE /api/requests/{id}', REQ, OWNER, 'authenticated requests:create'));
  assert.equal(refused.statusCode, 409);
  const body = JSON.parse(String(refused.body)) as Item;
  assert.equal(body.error, 'has_responses');
  assert.match(String(body.message), /Cancel it instead/);
  // Nothing went: the request, its commitment and the response.
  assert.ok(db.find('requests', { pk: `REQ#${REQ}`, sk: 'META' }));
  assert.ok(db.find('requests', { pk: `REQ#${REQ}`, sk: `COMMIT#${OBS}` }));
  assert.ok(responseItem(rid(1)));
  // The check reads keys only, one item: what RequestsRole's ResponsesRetentionRead allows.
  const q = db.calls.find((c) => c.name === 'QueryCommand' && c.input.TableName === 'responses')!;
  assert.deepEqual([q.input.ProjectionExpression, q.input.Select, q.input.Limit, q.input.ConsistentRead], ['pk, sk', 'SPECIFIC_ATTRIBUTES', 1, true]);

  const ok = await routes(event('DELETE /api/requests/{id}', REQ2, OWNER, 'authenticated requests:create'));
  assert.equal(ok.statusCode, 200);
  assert.equal(db.find('requests', { pk: `REQ#${REQ2}`, sk: 'META' }), undefined);
  // Cancelling the first one instead works, and starts its responses' retention.
  const cancelled = await routes(event('POST /api/requests/{id}/cancel', REQ, OWNER, 'authenticated requests:create'));
  assert.equal(cancelled.statusCode, 200);
  assert.equal(responseItem(rid(1))!.retainUntil, retentionOf(new Date(NOW).toISOString()).retainUntil);
});
