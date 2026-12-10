// SPDX-License-Identifier: Apache-2.0
// What remains of the placeholder handlers' tests (T-071): the responses API (T-072) answers unknown routes 404,
// and inspection (T-074; full tests in responses-inspect.test.ts) never logs an object key or other event field.
// The sweep's placeholder test ("does nothing yet") gave way to responses-retention.test.ts.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { setUsageWriter } from '../src/lib/usage.ts';
import { handler as responses, routes } from '../src/handlers/responses.ts';
import { inspect } from '../src/handlers/observation-inspect.ts';

const logs: string[] = [];
const originalLog = console.log;
const originalError = console.error;

beforeEach(() => {
  logs.length = 0;
  setUsageWriter(async () => {});
  console.log = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
});

afterEach(() => {
  setUsageWriter(undefined);
  console.log = originalLog;
  console.error = originalError;
});

test('the responses function answers 404 to a route it does not serve', async () => {
  // Its routes arrived with T-072 (test/responses.test.ts); anything else is unknown.
  assert.ok(Object.keys(routes).length > 0);
  const event = {
    routeKey: 'GET /api/responses/{id}/download',
    headers: {},
    pathParameters: { id: 'r1' },
    isBase64Encoded: false,
    requestContext: {},
  } as unknown as APIGatewayProxyEventV2;
  const result = await responses(event);
  assert.equal(result.statusCode, 404);
});

test('inspection logs no object key or other event field', async () => {
  const key = 'responses/r1/s1/science/M+57%2FR/f1-SITE_Home.fits';
  const fail = async () => { throw new Error('nothing to read for a key that is not a response file'); };
  const deps = { db: { send: fail }, s3: { send: fail }, tables: { responses: 'responses', requests: 'requests' }, bucket: 'b', clock: () => 0 };
  const result = await inspect(deps, { Records: [{ s3: { bucket: { name: 'b' }, object: { key, size: 10 } } }] });
  assert.deepEqual(result, { received: 1, outcomes: { ignored: 1 } });
  const text = logs.join('\n');
  assert.doesNotMatch(text, /responses\/|SITE_Home|\bb\b"/);
  assert.match(text, /"outcome":"ignored"/);
  assert.deepEqual(await inspect(deps, {}), { received: 0, outcomes: {} });
});
