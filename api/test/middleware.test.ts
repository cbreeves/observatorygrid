import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { HttpError, json } from '../src/lib/http.ts';
import { api, type Routes } from '../src/lib/middleware.ts';

process.env.SITE_ORIGIN = 'https://example.test';

function event(routeKey: string, opts: { lambda?: Record<string, string>; headers?: Record<string, string>; body?: string } = {}) {
  return {
    routeKey,
    headers: opts.headers ?? {},
    body: opts.body,
    isBase64Encoded: false,
    requestContext: { authorizer: opts.lambda ? { lambda: opts.lambda } : undefined },
  } as unknown as APIGatewayProxyEventV2;
}

let logs: string[] = [];
let errors: unknown[][] = [];
const realLog = console.log;
const realError = console.error;
beforeEach(() => {
  logs = [];
  errors = [];
  console.log = (...a: unknown[]) => void logs.push(a.join(' '));
  console.error = (...a: unknown[]) => void errors.push(a);
});
afterEach(() => {
  console.log = realLog;
  console.error = realError;
});

const user = { sub: 'u1', username: 'alice' };
const csrfHeaders = { 'x-og-request': '1' };

const routes: Routes = {
  'GET /open': { handle: ({ principal }) => json(200, { sub: principal?.sub ?? null }) },
  'GET /me': { auth: 'authenticated', handle: ({ principal }) => json(200, { sub: principal.sub, username: principal.username, n: principal.permissions.size }) },
  'GET /admin': { auth: 'admin', handle: () => json(200, { ok: true }) },
  'GET /req': { auth: 'authenticated', require: 'special', handle: () => json(200, { ok: true }) },
  'POST /echo': { csrf: true, handle: ({ body }) => json(200, body) },
  'POST /nobody': { body: false, handle: ({ body }) => json(200, body) },
  'POST /large': { maxBodyBytes: 20_000, handle: ({ body }) => json(200, { size: JSON.stringify(body).length }) },
  'POST /http': { handle: () => { throw new HttpError(409, 'conflict', 'nope'); } },
  'POST /boom': { handle: () => { throw new Error('secret detail'); } },
};
const handler = api(routes);

const parse = (r: { body?: string }) => JSON.parse(r.body ?? '{}');

test('unknown route is 404 not_found', async () => {
  const r = await handler(event('GET /nope'));
  assert.equal(r.statusCode, 404);
  assert.deepEqual(parse(r), { error: 'not_found' });
});

test('principal is built from the authorizer context; no permissions means just authenticated', async () => {
  const r = await handler(event('GET /me', { lambda: user }));
  assert.equal(r.statusCode, 200);
  assert.deepEqual(parse(r), { sub: 'u1', username: 'alice', n: 0 });
});

test('permissions are space separated and has() checks them', async () => {
  const r = await handler(event('GET /admin', { lambda: { ...user, permissions: 'read admin' } }));
  assert.equal(r.statusCode, 200);
});

test('missing permission is 403 forbidden', async () => {
  const r = await handler(event('GET /admin', { lambda: { ...user, permissions: 'read' } }));
  assert.equal(r.statusCode, 403);
  assert.equal(parse(r).error, 'forbidden');
  assert.equal((await handler(event('GET /admin', { lambda: user }))).statusCode, 403);
});

test('route require is checked on top of auth', async () => {
  assert.equal((await handler(event('GET /req', { lambda: user }))).statusCode, 403);
  assert.equal((await handler(event('GET /req', { lambda: { ...user, permissions: 'special' } }))).statusCode, 200);
});

test('options.require applies to every route', async () => {
  const h = api({ 'GET /a': { auth: 'authenticated', handle: () => json(200, {}) } }, { require: 'admin' });
  assert.equal((await h(event('GET /a', { lambda: user }))).statusCode, 403);
  assert.equal((await h(event('GET /a', { lambda: { ...user, permissions: 'admin' } }))).statusCode, 200);
});

test('route declaring auth without authorizer context is a 500 naming the route', async () => {
  const r = await handler(event('GET /me'));
  assert.equal(r.statusCode, 500);
  assert.equal(parse(r).error, 'internal');
  assert.ok(errors.some((e) => e.join(' ').includes('GET /me')));
});

test('options.require without authorizer context is also a 500', async () => {
  const h = api({ 'GET /a': { handle: () => json(200, {}) } }, { require: 'admin' });
  assert.equal((await h(event('GET /a'))).statusCode, 500);
});

test('public routes work without context', async () => {
  assert.deepEqual(parse(await handler(event('GET /open'))), { sub: null });
});

test('csrf: true enforces assertSameSite', async () => {
  const body = JSON.stringify({ a: 1 });
  const missing = await handler(event('POST /echo', { body }));
  assert.equal(missing.statusCode, 403);
  assert.equal(parse(missing).error, 'csrf');
  const cross = await handler(event('POST /echo', { body, headers: { ...csrfHeaders, origin: 'https://evil.test' } }));
  assert.equal(cross.statusCode, 403);
  const ok = await handler(event('POST /echo', { body, headers: { ...csrfHeaders, origin: 'https://example.test' } }));
  assert.equal(ok.statusCode, 200);
});

test('body is parsed once and passed to the handler', async () => {
  const r = await handler(event('POST /echo', { body: '{"x":"y"}', headers: csrfHeaders }));
  assert.deepEqual(parse(r), { x: 'y' });
  assert.deepEqual(parse(await handler(event('POST /echo', { headers: csrfHeaders }))), {});
});

test('bad and oversized bodies are rejected with an error field', async () => {
  const bad = await handler(event('POST /echo', { body: '[1]', headers: csrfHeaders }));
  assert.equal(bad.statusCode, 400);
  assert.equal(parse(bad).error, 'bad_json');
  const big = await handler(event('POST /echo', { body: JSON.stringify({ a: 'x'.repeat(9000) }), headers: csrfHeaders }));
  assert.equal(big.statusCode, 413);
  assert.equal(parse(big).error, 'too_large');
});

test('a route may accept a larger body, up to its own limit', async () => {
  const mid = await handler(event('POST /large', { body: JSON.stringify({ a: 'x'.repeat(9000) }) }));
  assert.equal(mid.statusCode, 200);
  const big = await handler(event('POST /large', { body: JSON.stringify({ a: 'x'.repeat(20_001) }) }));
  assert.equal(big.statusCode, 413);
  assert.equal(parse(big).error, 'too_large');
});

test('body: false skips parsing', async () => {
  const r = await handler(event('POST /nobody', { body: 'not json' }));
  assert.equal(r.statusCode, 200);
});

test('GET bodies are not parsed', async () => {
  assert.equal((await handler(event('GET /open', { body: 'not json' }))).statusCode, 200);
});

test('HttpError becomes its status with an error field', async () => {
  const r = await handler(event('POST /http'));
  assert.equal(r.statusCode, 409);
  assert.equal(parse(r).error, 'conflict');
});

test('unexpected errors are a generic 500 with an error field and no detail', async () => {
  const r = await handler(event('POST /boom'));
  assert.equal(r.statusCode, 500);
  assert.equal(parse(r).error, 'internal');
  assert.ok(!(r.body ?? '').includes('secret detail'));
});

test('mapError rewrites errors before the response', async () => {
  const h = api(routes, { mapError: (e) => (e instanceof Error && !(e instanceof HttpError) ? new HttpError(400, 'mapped', 'm') : e) });
  assert.equal(parse(await h(event('POST /boom'))).error, 'mapped');
});

test('one log line per request with route, status, duration and sub, nothing sensitive', async () => {
  await handler(event('POST /echo', { body: '{"password":"hunter2"}', headers: { ...csrfHeaders, authorization: 'Bearer tok' }, lambda: user }));
  assert.equal(logs.length, 1);
  const line = JSON.parse(logs[0]);
  assert.equal(line.route, 'POST /echo');
  assert.equal(line.status, 200);
  assert.equal(typeof line.durationMs, 'number');
  assert.equal(line.sub, 'u1');
  assert.ok(!logs[0].includes('hunter2') && !logs[0].includes('tok'));
  await handler(event('GET /open'));
  assert.equal(JSON.parse(logs[1]).sub, undefined);
});

test('errors and 404s are logged too', async () => {
  await handler(event('GET /nope'));
  assert.equal(JSON.parse(logs[0]).status, 404);
});

// ------------------------------------------------------------ feature flags

const flagged: Routes = {
  'GET /beta': { auth: 'authenticated', flag: 'researchers', handle: () => json(200, { ok: true }) },
  'GET /beta/admin': { auth: 'admin', flag: 'researchers', handle: () => json(200, { ok: true }) },
  'POST /public': { flag: 'usage-counting', handle: () => json(200, { ok: true }) },
  'POST /public/csrf': { csrf: true, flag: 'usage-counting', handle: () => json(200, { ok: true }) },
};

test('flag: an authorizer route reads features from the context; off is 404 not_found', async () => {
  const h = api(flagged, { flags: async () => { throw new Error('authorizer routes must not read flag states'); } });
  const off = await h(event('GET /beta', { lambda: { ...user, features: 'usage-counting' } }));
  assert.equal(off.statusCode, 404);
  assert.deepEqual(parse(off), { error: 'not_found' });
  assert.equal((await h(event('GET /beta', { lambda: user }))).statusCode, 404);
  const on = await h(event('GET /beta', { lambda: { ...user, features: 'researchers usage-counting' } }));
  assert.equal(on.statusCode, 200);
});

test('flag: the 404 comes before the permission check (no 403 reveals the feature)', async () => {
  const h = api(flagged, { flags: async () => new Map() });
  const off = await h(event('GET /beta/admin', { lambda: { ...user, permissions: 'read' } }));
  assert.equal(off.statusCode, 404);
  assert.deepEqual(parse(off), { error: 'not_found' });
  const on = await h(event('GET /beta/admin', { lambda: { ...user, permissions: 'read', features: 'researchers' } }));
  assert.equal(on.statusCode, 403);
  const allowed = await h(event('GET /beta/admin', { lambda: { ...user, permissions: 'admin', features: 'researchers' } }));
  assert.equal(allowed.statusCode, 200);
});

test('flag: a public route evaluates as an anonymous caller through the flag reader', async () => {
  let state: 'off' | 'roles' | 'everyone' = 'off';
  let reads = 0;
  const h = api(flagged, {
    flags: async () => {
      reads++;
      return new Map([['usage-counting', { state, roles: ['beta'] }]]);
    },
  });
  assert.equal((await h(event('POST /public'))).statusCode, 404);
  // Roles never apply to an anonymous caller.
  state = 'roles';
  assert.equal((await h(event('POST /public'))).statusCode, 404);
  state = 'everyone';
  assert.equal((await h(event('POST /public'))).statusCode, 200);
  assert.equal(reads, 3);
  // Unflagged routes never read flag states.
  await h(event('GET /nope'));
  assert.equal(reads, 3);
});

test('flag: a public route whose flag states cannot be loaded is off (fail closed)', async () => {
  const h = api(flagged, { flags: async () => undefined });
  assert.equal((await h(event('POST /public'))).statusCode, 404);
});

test('flag: off is 404 before the CSRF check too', async () => {
  const h = api(flagged, { flags: async () => new Map() });
  assert.equal((await h(event('POST /public/csrf'))).statusCode, 404);
  const on = api(flagged, { flags: async () => new Map([['usage-counting', { state: 'everyone' as const, roles: [] }]]) });
  assert.equal((await on(event('POST /public/csrf'))).statusCode, 403);
});

test('principal carries features and groups from the context', async () => {
  const h = api({
    'GET /who': { auth: 'authenticated', handle: ({ principal }) => json(200, { f: [...principal.features], g: principal.groups }) },
  });
  const r = await h(event('GET /who', { lambda: { ...user, features: 'researchers  usage-counting', groups: 'beta staff' } }));
  assert.deepEqual(parse(r), { f: ['researchers', 'usage-counting'], g: ['beta', 'staff'] });
  assert.deepEqual(parse(await h(event('GET /who', { lambda: user }))), { f: [], g: [] });
});
