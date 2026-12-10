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
  db.tables.requests.push({ pk: `REQ#${REQ}`, sk: 'META', id: REQ, ownerSub: OWNER, data: { title: 'Secret title' } });
  db.tables.profiles.push({ sub: OWNER, email: 'ada@example.org', givenName: 'Ada' });
  db.tables.responses.push({ pk: `REQ#${REQ}`, sk: `RESP#${KEY}`, id: KEY, requestId: REQ, status: 'analyzed', observerName: 'Grace Hopper' });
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
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'sent' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ada@example.org');
  assert.match(sent[0].text, new RegExp(`https://example\\.test/responses/${REQ}\\.${KEY}`));
  for (const secret of ['Grace', 'Secret title', 'Ada']) assert.ok(!sent[0].text.includes(secret) && !sent[0].subject.includes(secret), secret);
  assert.equal(response().analysisNotifiedAt, new Date(NOW).toISOString());
  // Again (a retried state, a re-run that reaches analyzed again): no second email.
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'already-sent' });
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
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'sent' });
  assert.equal(sent.length, 1);
});

test('concurrent invocations send one email', async () => {
  const outcomes = await Promise.all([notifyAnalysisReady(deps(), input), notifyAnalysisReady(deps(), input)]);
  assert.deepEqual(outcomes.map((o) => o.outcome).sort(), ['already-sent', 'sent']);
  assert.equal(sent.length, 1);
});

test('an owner without an address is skipped quietly', async () => {
  db.tables.profiles = [];
  assert.deepEqual(await notifyAnalysisReady(deps(), input), { outcome: 'no-address' });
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
