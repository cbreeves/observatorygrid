import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { handler, setFlagSource } from '../src/handlers/profile.ts';
import type { FlagStates } from '../src/lib/flags.ts';

process.env.SITE_ORIGIN = 'https://example.test';

function event(lambda?: Record<string, string>, routeKey = 'GET /api/me', headers: Record<string, string> = {}) {
  return {
    routeKey,
    headers,
    isBase64Encoded: false,
    requestContext: { authorizer: lambda ? { lambda } : undefined },
  } as unknown as APIGatewayProxyEventV2;
}

test('GET /api/me returns the sub and sorted permissions from the authorizer context', async () => {
  const res = await handler(event({ sub: 'u-1', username: 'x', permissions: 'observations.write admin authenticated' }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body as string), { sub: 'u-1', permissions: ['admin', 'authenticated', 'observations.write'], features: [] });
});

test('GET /api/me with no permissions gives an empty list', async () => {
  const res = await handler(event({ sub: 'u-2', username: 'x', permissions: '' }));
  assert.deepEqual(JSON.parse(res.body as string), { sub: 'u-2', permissions: [], features: [] });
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

test('GET /api/me returns the features the authorizer enabled for the caller, sorted', async () => {
  const res = await handler(event({ sub: 'u-3', username: 'x', permissions: 'authenticated', features: 'usage-counting researchers', groups: 'beta' }));
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body as string), { sub: 'u-3', permissions: ['authenticated'], features: ['researchers', 'usage-counting'] });
});

// ------------------------------------------------------------ GET /api/features

const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const origLog = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = origLog;
  }
};

const stored: FlagStates = new Map([
  ['usage-counting', { state: 'everyone', roles: [] }],
  ['researchers', { state: 'roles', roles: ['beta'] }],
  ['retired-flag', { state: 'everyone', roles: [] }],
]);

test('GET /api/features lists only the declared flags on for everyone, publicly cacheable, with no cookies', async () => {
  setFlagSource(async () => stored);
  try {
    const res = await quiet(() => handler(event(undefined, 'GET /api/features')));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body as string), { features: ['usage-counting'] });
    assert.equal(res.headers?.['cache-control'], 'public, max-age=30');
    assert.equal(res.cookies, undefined);
    assert.ok(!Object.keys(res.headers ?? {}).some((h) => h.toLowerCase() === 'set-cookie'));
  } finally {
    setFlagSource(undefined);
  }
});

test('GET /api/features does not vary by caller: cookies, tokens or a beta role change nothing', async () => {
  setFlagSource(async () => stored);
  try {
    const anonymous = await quiet(() => handler(event(undefined, 'GET /api/features')));
    const withCookie = await quiet(() =>
      handler(event(undefined, 'GET /api/features', { cookie: '__Host-og_session=abc', authorization: 'Bearer x' })),
    );
    // Even if an authorizer context were present, the answer is the everyone list.
    const betaUser = await quiet(() =>
      handler(event({ sub: 'u-4', username: 'x', permissions: 'authenticated', features: 'researchers usage-counting', groups: 'beta' }, 'GET /api/features')),
    );
    for (const res of [withCookie, betaUser]) {
      assert.equal(res.statusCode, anonymous.statusCode);
      assert.equal(res.body, anonymous.body);
      assert.deepEqual(res.headers, anonymous.headers);
      assert.equal(res.cookies, undefined);
    }
  } finally {
    setFlagSource(undefined);
  }
});

test('GET /api/features with no flag states loaded lists nothing and is not cached', async () => {
  setFlagSource(async () => undefined);
  try {
    const res = await quiet(() => handler(event(undefined, 'GET /api/features')));
    assert.equal(res.statusCode, 200);
    assert.deepEqual(JSON.parse(res.body as string), { features: [] });
    assert.equal(res.headers?.['cache-control'], 'no-store');
  } finally {
    setFlagSource(undefined);
  }
});
