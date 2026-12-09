import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { handler } from '../src/handlers/profile.ts';

process.env.SITE_ORIGIN = 'https://example.test';

function event(lambda?: Record<string, string>) {
  return {
    routeKey: 'GET /api/me',
    headers: {},
    isBase64Encoded: false,
    requestContext: { authorizer: lambda ? { lambda } : undefined },
  } as unknown as APIGatewayProxyEventV2;
}

test('GET /api/me returns the sub and sorted permissions from the authorizer context', async () => {
  const res = await handler(event({ sub: 'u-1', username: 'x', permissions: 'observations.write admin authenticated' }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body as string), { sub: 'u-1', permissions: ['admin', 'authenticated', 'observations.write'] });
});

test('GET /api/me with no permissions gives an empty list', async () => {
  const res = await handler(event({ sub: 'u-2', username: 'x', permissions: '' }));
  assert.deepEqual(JSON.parse(res.body as string), { sub: 'u-2', permissions: [] });
});

test('GET /api/me without authorizer context is an internal error, not data', async () => {
  const origError = console.error;
  const origLog = console.log;
  console.error = () => {};
  console.log = () => {};
  try {
    const res = await handler(event());
    assert.equal(res.statusCode, 500);
  } finally {
    console.error = origError;
    console.log = origLog;
  }
});
