// SPDX-License-Identifier: Apache-2.0
// Origin verification (lib/origin.ts, docs/design/authorization.md §13): requests that bypass
// CloudFront are refused, including during and after a secret rotation.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { json } from '../src/lib/http.ts';
import { api } from '../src/lib/middleware.ts';
import { ORIGIN_HEADER, checkOrigin, originSecrets } from '../src/lib/origin.ts';

process.env.SITE_ORIGIN = 'https://example.test';

// Test values only (not secrets): 40 characters each.
const V1 = 'v1-rotated-out-aaaaaaaaaaaaaaaaaaaaaaaaa';
const V2 = 'v2-previous-bbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const V3 = 'v3-current-cccccccccccccccccccccccccccccc';

const ENV_KEYS = ['ORIGIN_VERIFY', 'ORIGIN_VERIFY_PREVIOUS', 'AWS_LAMBDA_FUNCTION_NAME'] as const;
let saved: Record<string, string | undefined> = {};
let lines: string[] = [];
const real = { log: console.log, warn: console.warn, error: console.error };

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  lines = [];
  const capture = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  console.log = capture;
  console.warn = capture;
  console.error = capture;
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  Object.assign(console, real);
});

function deployed(current: string, previous = '') {
  process.env.AWS_LAMBDA_FUNCTION_NAME = 'observatorygrid-test';
  process.env.ORIGIN_VERIFY = current;
  process.env.ORIGIN_VERIFY_PREVIOUS = previous;
}

let calls = 0;
const handler = api({
  'GET /open': { handle: () => { calls++; return json(200, { ok: true }); } },
  'POST /api/contact': { handle: () => { calls++; return json(200, { ref: 'r' }); } },
});

function event(routeKey: string, headers: Record<string, string> = {}) {
  return {
    routeKey,
    headers: { 'x-forwarded-for': '203.0.113.9', ...headers },
    isBase64Encoded: false,
    requestContext: { http: { sourceIp: '198.51.100.1' } },
  } as unknown as APIGatewayProxyEventV2;
}

async function call(routeKey: string, headers: Record<string, string> = {}) {
  calls = 0;
  const r = await handler(event(routeKey, headers));
  return { status: r.statusCode, body: JSON.parse(r.body ?? '{}'), reached: calls > 0 };
}

const refused = (r: { status?: number; body: unknown; reached: boolean }) => {
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, { error: 'forbidden', message: 'You do not have permission to do that.' });
  assert.equal(r.reached, false, 'the handler must not run');
};

test('a request through CloudFront (current secret) reaches the handler', async () => {
  deployed(V3, '');
  const r = await call('POST /api/contact', { [ORIGIN_HEADER]: V3 });
  assert.equal(r.status, 200);
  assert.equal(r.reached, true);
});

test('missing header (direct execute-api call) is refused before the handler, with a forged X-Forwarded-For', async () => {
  deployed(V3, '');
  refused(await call('POST /api/contact', { 'x-forwarded-for': '192.0.2.77, 203.0.113.9' }));
  assert.ok(lines.some((l) => l.includes('origin not verified') && l.includes('"reason":"missing"')));
});

test('an empty header is refused as missing', async () => {
  deployed(V3, '');
  refused(await call('GET /open', { [ORIGIN_HEADER]: '' }));
});

test('wrong header is refused, and neither the sent value nor the secret is logged', async () => {
  deployed(V3, V2);
  const guess = 'guess-dddddddddddddddddddddddddddddddddd';
  refused(await call('GET /open', { [ORIGIN_HEADER]: guess }));
  assert.ok(lines.some((l) => l.includes('"reason":"mismatch"')));
  const all = lines.join('\n');
  for (const s of [guess, V3, V2]) assert.ok(!all.includes(s), 'a header value was logged');
});

test('a prefix or extension of the secret is refused', async () => {
  deployed(V3, '');
  refused(await call('GET /open', { [ORIGIN_HEADER]: V3.slice(0, -1) }));
  refused(await call('GET /open', { [ORIGIN_HEADER]: V3 + 'x' }));
});

test('during a rotation both the new and the previous secret are accepted', async () => {
  deployed(V3, V2);
  assert.equal((await call('GET /open', { [ORIGIN_HEADER]: V3 })).status, 200);
  assert.equal((await call('GET /open', { [ORIGIN_HEADER]: V2 })).status, 200);
});

test('a rotated-out secret is refused', async () => {
  // Two rotations later: V1 is neither current nor previous.
  deployed(V3, V2);
  refused(await call('GET /open', { [ORIGIN_HEADER]: V1 }));
  // After the rotation completes (previous cleared), V2 is rotated out too.
  deployed(V3, '');
  refused(await call('GET /open', { [ORIGIN_HEADER]: V2 }));
});

test('unknown routes are refused the same way, so a direct caller cannot map the routes', async () => {
  deployed(V3, '');
  const r = await call('GET /nope');
  assert.equal(r.status, 403);
});

test('in Lambda without a secret, every request is refused (fail closed)', async () => {
  process.env.AWS_LAMBDA_FUNCTION_NAME = 'observatorygrid-test';
  refused(await call('GET /open', { [ORIGIN_HEADER]: V3 }));
  refused(await call('GET /open'));
  assert.ok(lines.some((l) => l.includes('"reason":"unconfigured"')));
  process.env.ORIGIN_VERIFY = '';
  refused(await call('GET /open', { [ORIGIN_HEADER]: '' }));
});

test('a secret shorter than the minimum is treated as misconfigured', () => {
  assert.equal(originSecrets({ AWS_LAMBDA_FUNCTION_NAME: 'f', ORIGIN_VERIFY: 'short' }), null);
  assert.equal(originSecrets({ ORIGIN_VERIFY: 'short' }), null);
  assert.equal(originSecrets({ AWS_LAMBDA_FUNCTION_NAME: 'f', ORIGIN_VERIFY: V3, ORIGIN_VERIFY_PREVIOUS: 'short' }), null);
  assert.equal(checkOrigin({ [ORIGIN_HEADER]: 'short' }, null), 'unconfigured');
});

test('originSecrets: current, current + previous, duplicate previous, off outside Lambda', () => {
  assert.deepEqual(originSecrets({ ORIGIN_VERIFY: V3 }), [V3]);
  assert.deepEqual(originSecrets({ ORIGIN_VERIFY: V3, ORIGIN_VERIFY_PREVIOUS: V2 }), [V3, V2]);
  assert.deepEqual(originSecrets({ ORIGIN_VERIFY: V3, ORIGIN_VERIFY_PREVIOUS: V3 }), [V3]);
  assert.equal(originSecrets({}), undefined);
  assert.equal(originSecrets({ AWS_LAMBDA_FUNCTION_NAME: 'f' }), null);
});

test('checkOrigin verdicts', () => {
  assert.equal(checkOrigin(undefined, [V3]), 'missing');
  assert.equal(checkOrigin({}, [V3]), 'missing');
  assert.equal(checkOrigin({ [ORIGIN_HEADER]: V1 }, [V3, V2]), 'mismatch');
  assert.equal(checkOrigin({ [ORIGIN_HEADER]: V2 }, [V3, V2]), 'ok');
  assert.equal(checkOrigin({ [ORIGIN_HEADER]: V3 }, []), 'unconfigured');
  assert.equal(checkOrigin({}, undefined), 'off');
});
