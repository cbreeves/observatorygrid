// SPDX-License-Identifier: Apache-2.0
// The analysis-ready email (T-082, docs/design/frame-analysis.md §7) and the Step Functions runner (§6): the request's
// owner gets one email per response, a link only, only once the response is analyzed; a failed send gives the claim
// back for the state machine's retry. Executions are named after the response id; a duplicate start is a no-op.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { StartExecutionCommand, StopExecutionCommand } from '@aws-sdk/client-sfn';
import { FakeDb, awsError, type Item } from './responses-fakes.ts';
import { notifyAnalysisReady, type AnalysisReadyDeps } from '../src/handlers/analysis-ready.ts';
import { executionArn, executionName, stepFunctionsRunner } from '../src/lib/analysis-runner.ts';

const REQ = 'aaaaaaaa-0000-4000-8000-000000000001';
const KEY = 'bbbbbbbb-0000-4000-8000-000000000002';
const OWNER = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';
const NOW = Date.parse('2026-12-21T12:00:00.000Z');

let db: FakeDb;
let sent: { to: string; subject: string; text: string }[];
let mailFails: boolean;
let logs: string[];
const original = { log: console.log, error: console.error };

beforeEach(() => {
  db = new FakeDb();
  sent = [];
  mailFails = false;
  logs = [];
  console.log = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  console.error = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  db.tables.requests.push({
    pk: `REQ#${REQ}`, sk: 'META', id: REQ, ownerSub: OWNER, publishedAt: '2026-12-01T00:00:00.000Z',
    data: {
      title: 'Secret title', targets: [{ name: 'M 57', raDeg: 283.396, decDeg: 33.029 }],
      time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T20:00:00Z', endUtc: '2026-12-20T21:00:00Z' }] },
      constraints: { darkness: 'any' }, requirements: [{ key: 'maxExposure', value: { s: 30 }, strength: 'hard' }],
    },
  });
  db.tables.profiles.push({ sub: OWNER, email: 'ada@example.org', givenName: 'Ada' });
  db.tables.responses.push({
    pk: `REQ#${REQ}`, sk: `RESP#${KEY}`, id: KEY, requestId: REQ, status: 'analyzed', observerName: 'Grace Hopper',
    night: { kind: 'window', index: 0 },
  });
});

afterEach(() => {
  console.log = original.log;
  console.error = original.error;
});

function deps(): AnalysisReadyDeps {
  return {
    db: db.client,
    tables: { responses: 'responses', requests: 'requests', profile: 'profiles' },
    mailer: {
      client: {
        send: async (cmd: unknown) => {
          if (mailFails) throw awsError('MessageRejected');
          const input = (cmd as { input: { Destination: { ToAddresses: string[] }; Content: { Simple: { Subject: { Data: string }; Body: { Text: { Data: string } } } } } }).input;
          sent.push({ to: input.Destination.ToAddresses[0], subject: input.Content.Simple.Subject.Data, text: input.Content.Simple.Body.Text.Data });
          return {};
        },
      },
      from: 'ObservatoryGrid <no-reply@example.test>',
      configurationSet: 'cfg',
      siteOrigin: 'https://example.test',
    },
    clock: () => NOW,
  };
}

const response = () => db.find('responses', { pk: `REQ#${REQ}`, sk: `RESP#${KEY}` })!;
const input = { requestId: REQ, responseId: KEY };

test('the request owner gets one email, a link only, once the response is analyzed', async () => {
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'sent', report: 'stored' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ada@example.org');
  assert.match(sent[0].text, new RegExp(`https://example\\.test/responses/${REQ}\\.${KEY}`));
  for (const secret of ['Grace', 'Secret title', 'Ada']) assert.ok(!sent[0].text.includes(secret) && !sent[0].subject.includes(secret), secret);
  assert.equal(response().analysisNotifiedAt, new Date(NOW).toISOString());
  // Again (a retried state, a re-run that reaches analyzed again): no second email.
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'already-sent', report: 'stored' });
  assert.equal(sent.length, 1);
  assert.ok(!logs.join('\n').includes('example.org'));
});

test('no email unless analyzed, and none for input that is not a response id', async () => {
  for (const status of ['analyzing', 'analysis-failed', 'removed', 'submitted']) {
    response().status = status;
    assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'not-analyzed' }, status);
  }
  assert.deepEqual(await notifyAnalysisReady(deps(), { requestId: REQ, responseId: 'cccccccc-0000-4000-8000-000000000003' }), { outcome: 'not-analyzed' });
  for (const bad of [undefined, {}, { requestId: REQ }, { requestId: '../x', responseId: KEY }, { requestId: REQ, responseId: 5 }]) {
    assert.deepEqual(await notifyAnalysisReady(deps(), bad), { outcome: 'invalid-input' });
  }
  assert.equal(sent.length, 0);
});

test('a failed send gives the claim back and fails, so the retry sends it; errors are logged by name only', async () => {
  mailFails = true;
  await assert.rejects(notifyAnalysisReady(deps(), input));
  assert.equal(response().analysisNotifiedAt, undefined);
  assert.ok(logs.some((l) => l.includes('MessageRejected')));
  mailFails = false;
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'sent', report: 'stored' });
  assert.equal(sent.length, 1);
});

test('concurrent invocations send one email', async () => {
  const outcomes = await Promise.all([notifyAnalysisReady(deps(), input), notifyAnalysisReady(deps(), input)]);
  assert.deepEqual(outcomes.map((o) => o.outcome).sort(), ['already-sent', 'sent']);
  assert.equal(sent.length, 1);
});

test('an owner without an address is skipped quietly', async () => {
  db.tables.profiles = [];
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'no-address', report: 'stored' });
  assert.equal(sent.length, 0);
});

// ------------------------------------------------------------ the request-fit report (T-100)

const FILE = 'dddddddd-0000-4000-8000-000000000004';
/** One file per frame (frames mode). */
const fileOf = (n: number) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** An analysis row as the analyze task writes it (analysis/frame_analysis/task.py). */
function analysisRow(row: Item) {
  db.tables.responses.push({
    pk: `REQ#${REQ}`, sk: `ANALYSIS#${KEY}#${row.fileId}#000000#0000`, responseId: KEY, fileId: row.fileId,
    rowStatus: row.status, frameType: row.frameType, final: true, row: JSON.stringify(row),
  });
}

function light(i: number, exposure: number): Item {
  const at = new Date(Date.parse('2026-12-20T20:00:00Z') + i * 60_000).toISOString();
  return {
    schemaVersion: 3, fileId: fileOf(i), entry: null, part: null, index: null, format: 'fits', conversion: null, name: `light_${String(i).padStart(3, '0')}.fits`,
    group: 'M 57/R', status: 'analyzed', reason: null, frameType: 'science', typeMethod: 'category', sha256: null,
    image: { width: 10, height: 10, sampleType: 'uint16', saturationAdu: 65535, median: 1000, mean: 1000, std: 10, min: 0, max: 9000 },
    science: { starCount: 50, fwhmPx: 3, fwhmArcsec: 3.6, hfrPx: 1.5, eccentricity: 0.2, backgroundMedian: 900, backgroundNoise: 9, medianSnr: 30, brightStarFlux: 1e5,
      elongationAngleDeg: null, trails: 0, saturatedFraction: 0,
      solve: { status: 'not-solved', reason: null, hintSource: null, raDeg: null, decDeg: null, rotationDeg: null, scaleArcsecPerPx: null, fovWidthDeg: null, fovHeightDeg: null, targetInField: null } },
    bias: null, dark: null, flat: null,
    headerHints: { dateObs: at, exposureSeconds: exposure, filter: null, imageType: null, wcs: false, sensorTemperatureC: null, binning: null },
    color: null, channels: null, stack: null, video: null, quality: null, flags: [],
  };
}

const storedReport = () => JSON.parse(String(response().analysisReport)) as { outcome: string; checks: { key: string; outcome: string; reason: string }[]; consistency: { code: string }[] };

test('the request-fit report is stored on the response from every analysis row (paged), before the email', async () => {
  for (let i = 0; i < 60; i++) analysisRow(light(i, i === 10 ? 120 : 20));
  // Another response's rows in the same partition are not read.
  db.tables.responses.push({ pk: `REQ#${REQ}`, sk: `ANALYSIS#cccccccc-0000-4000-8000-000000000003#${FILE}#000000#0000`, row: JSON.stringify(light(0, 999)) });
  db.tables.responses.push({ pk: `REQ#${REQ}`, sk: `ANALYSIS#${KEY}#${FILE}#000099#0000`, row: '{not json' });
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'sent', report: 'stored' });
  const report = storedReport();
  const byKey = Object.fromEntries(report.checks.map((c) => [c.key, c]));
  assert.equal(byKey.frames.reason, '60 usable frames of M 57.');
  assert.equal(byKey.coverage.outcome, 'pass', byKey.coverage.reason);
  assert.equal(byKey.maxExposure.outcome, 'fail');
  assert.match(byKey.maxExposure.reason, /1 frame is longer \(up to 120 s/);
  // light_010's 120 s exposure overlaps the next frames: a header inconsistency.
  assert.deepEqual(report.consistency.map((f) => f.code), ['time-overlap']);
  assert.equal(report.outcome, 'fail');
  // The rows were read by Query in pages, consistently, before the email's claim.
  const names = db.calls.map((c) => c.name);
  assert.ok(names.filter((n) => n === 'QueryCommand').length > 1);
  assert.ok(names.lastIndexOf('QueryCommand') < names.indexOf('UpdateCommand'));
  const write = db.calls.find((c) => c.name === 'UpdateCommand')!;
  assert.match(String(write.input.UpdateExpression), /^SET analysisReport = :report$/);
  // Nothing about the rows reaches the logs.
  assert.ok(!logs.join('\n').includes('light_'));
});

test('the report is computed again on every invocation (a re-run replaces it), even once the email has gone', async () => {
  analysisRow(light(0, 20));
  await notifyAnalysisReady(deps(), input);
  assert.match(storedReport().checks[0]!.reason, /^1 usable frame of M 57\.$/);
  analysisRow(light(1, 20));
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'already-sent', report: 'stored' });
  assert.match(storedReport().checks.find((c) => c.key === 'frames')!.reason, /^2 usable frames of M 57\.$/);
  assert.equal(sent.length, 1);
});

test('a report that cannot be stored still lets the email go, then fails so the retry stores it; no second email', async () => {
  analysisRow(light(0, 20));
  db.before = (name) => {
    if (name === 'QueryCommand') throw awsError('ProvisionedThroughputExceededException');
  };
  await assert.rejects(notifyAnalysisReady(deps(), input), /request-fit report was not stored/);
  assert.equal(sent.length, 1);
  assert.equal(response().analysisReport, undefined);
  assert.ok(logs.some((l) => l.includes('ProvisionedThroughputExceededException') && l.includes('"report":"error"')));
  db.before = undefined;
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'already-sent', report: 'stored' });
  assert.equal(sent.length, 1);
  assert.ok(response().analysisReport);
});

test('no report without the request, and none when the status changes meanwhile; the email is unaffected', async () => {
  analysisRow(light(0, 20));
  db.before = (name, cmd) => {
    // The response is removed between the read and the report's write.
    if (name === 'UpdateCommand' && String(cmd.UpdateExpression).includes('analysisReport')) response().status = 'removed';
  };
  const changed = await notifyAnalysisReady(deps(), input);
  assert.deepEqual(changed, { outcome: 'already-sent', report: 'status-changed' });
  assert.equal(response().analysisReport, undefined);
  db.before = undefined;
  response().status = 'analyzed';
  db.tables.requests = [];
  // The request is gone: nothing to fit against, and no owner to email (the claim stays, as before T-100).
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'no-address', report: 'no-request' });
  assert.equal(response().analysisReport, undefined);
  assert.equal(sent.length, 0);
});

// ------------------------------------------------------------ the runner

const SM = 'arn:aws:states:eu-west-2:123456789012:stateMachine:observatorygrid-analysis';

test('execution names: the response id, then .r<n> for re-runs, within 80 characters', () => {
  assert.equal(executionName(REQ, KEY, 1), `${REQ}.${KEY}`);
  assert.equal(executionName(REQ, KEY, 2), `${REQ}.${KEY}.r2`);
  assert.ok(executionName(REQ, KEY, 99999).length <= 80);
  assert.throws(() => executionName(REQ, KEY, 999999));
  assert.equal(executionArn(SM, 'n'), 'arn:aws:states:eu-west-2:123456789012:execution:observatorygrid-analysis:n');
  assert.throws(() => executionArn('arn:aws:states:eu-west-2:123456789012:activity:x', 'n'));
});

test('the runner starts and stops through Step Functions; a duplicate start and a missing execution are no-ops', async () => {
  const calls: { name: string; input: Item }[] = [];
  let fail: string | undefined;
  const client = {
    send: async (cmd: unknown) => {
      calls.push({ name: (cmd as object).constructor.name, input: (cmd as { input: Item }).input });
      if (fail) throw awsError(fail);
      return {};
    },
  };
  const runner = stepFunctionsRunner(client, SM);
  assert.equal(runner.configured, true);
  assert.equal(await runner.start('n1', { requestId: REQ, responseId: KEY }), 'started');
  assert.ok(calls[0].name === StartExecutionCommand.name);
  assert.deepEqual(calls[0].input, { stateMachineArn: SM, name: 'n1', input: JSON.stringify({ requestId: REQ, responseId: KEY }) });
  fail = 'ExecutionAlreadyExists';
  assert.equal(await runner.start('n1', { requestId: REQ, responseId: KEY }), 'exists');
  fail = 'ExecutionLimitExceeded';
  await assert.rejects(runner.start('n2', { requestId: REQ, responseId: KEY }));
  fail = 'ExecutionDoesNotExist';
  await runner.stop('n1');
  assert.equal(calls.at(-1)!.name, StopExecutionCommand.name);
  assert.equal(calls.at(-1)!.input.executionArn, executionArn(SM, 'n1'));
  fail = 'ServiceUnavailable';
  await assert.rejects(runner.stop('n1'));
  const none = stepFunctionsRunner(client, '');
  const before = calls.length;
  assert.equal(none.configured, false);
  assert.equal(await none.start('n', { requestId: REQ, responseId: KEY }), 'unconfigured');
  await none.stop('n');
  assert.equal(calls.length, before);
});
