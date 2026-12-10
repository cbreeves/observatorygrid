// SPDX-License-Identifier: Apache-2.0
// The placeholder handlers deployed with the observations storage (T-071): the responses API serves
// no route yet, inspection only counts records and never logs a key, the sweep does nothing.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { setUsageWriter } from '../src/lib/usage.ts';
import { handler as responses, routes } from '../src/handlers/responses.ts';
import { handler as inspect } from '../src/handlers/observation-inspect.ts';
import { handler as sweep } from '../src/handlers/responses-sweep.ts';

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

test('the responses function serves no route until T-072: any route is 404', async () => {
  assert.deepEqual(Object.keys(routes), []);
  const event = {
    routeKey: 'POST /api/requests/{rid}/responses',
    headers: {},
    pathParameters: { rid: 'r1' },
    isBase64Encoded: false,
    requestContext: {},
  } as unknown as APIGatewayProxyEventV2;
  const result = await responses(event);
  assert.equal(result.statusCode, 404);
});

test('inspection counts the records and logs no object key or other event field', async () => {
  const key = 'responses/r1/s1/science/M 57%2FR/f1-SITE_Home.fits';
  const result = await inspect({ Records: [{ s3: { bucket: { name: 'b' }, object: { key, size: 10 } } }] });
  assert.deepEqual(result, { received: 1 });
  const text = logs.join('\n');
  assert.doesNotMatch(text, /responses\/|SITE_Home|\bb\b"/);
  assert.match(text, /"received":1/);
  assert.deepEqual(await inspect({}), { received: 0 });
});

test('the sweep does nothing yet', async () => {
  assert.deepEqual(await sweep(), { warned: 0, expired: 0, released: 0 });
});
