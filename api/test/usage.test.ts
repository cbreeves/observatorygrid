import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { json } from '../src/lib/http.ts';
import { api } from '../src/lib/middleware.ts';
import { count, flush, setUsageWriter, statusClass } from '../src/lib/usage.ts';
import { createHandler } from '../src/handlers/usage-collect.ts';
import type { FlagStates } from '../src/lib/flags.ts';
import { pageParts } from '../src/lib/usage-pages.ts';

process.env.SITE_ORIGIN = 'https://example.test';
process.env.USAGE_TABLE = 'usage';

type Write = { table: string; pk: string; sk: string; n: number };
let writes: Write[] = [];
let logs: string[] = [];
const realLog = console.log;
const realError = console.error;
beforeEach(() => {
  writes = [];
  logs = [];
  setUsageWriter(async (w) => void writes.push(w));
  console.log = (...a: unknown[]) => void logs.push(a.join(' '));
  console.error = (...a: unknown[]) => void logs.push(a.join(' '));
});
afterEach(() => {
  console.log = realLog;
  console.error = realError;
  setUsageWriter(undefined);
  process.env.USAGE_TABLE = 'usage';
});

const everyone: FlagStates = new Map([['usage-counting', { state: 'everyone' as const, roles: [] }]]);
const handler = createHandler(async () => everyone);

const UA = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/200.0';
function view(body: unknown, headers: Record<string, string> = {}, raw?: string): APIGatewayProxyEventV2 {
  return {
    routeKey: 'POST /api/usage/view',
    headers: { 'x-og-request': '1', 'user-agent': UA, ...headers },
    body: raw ?? JSON.stringify(body),
    isBase64Encoded: false,
    cookies: ['__Host-og_session=secretcookie'],
    requestContext: { http: { sourceIp: '203.0.113.9' } },
  } as unknown as APIGatewayProxyEventV2;
}
const keys = () => writes.filter((w) => !w.sk.startsWith('api#')).map((w) => w.sk).sort();

test('count and flush: one ADD per distinct counter under today\'s UTC day', async () => {
  count('event', 'a');
  count('event', 'a');
  count('view', '/x');
  await flush();
  const day = `DAY#${new Date().toISOString().slice(0, 10)}`;
  assert.deepEqual(writes.map((w) => [w.pk, w.sk, w.n]).sort(), [[day, 'event#a', 2], [day, 'view#/x', 1]]);
  writes = [];
  await flush();
  assert.deepEqual(writes, [], 'buffer is emptied by flush');
});

test('without USAGE_TABLE counting is a no-op', async () => {
  delete process.env.USAGE_TABLE;
  count('event', 'a');
  await flush();
  process.env.USAGE_TABLE = 'usage';
  await flush();
  assert.deepEqual(writes, []);
});

test('statusClass', () => {
  assert.equal(statusClass(204), '2xx');
  assert.equal(statusClass(404), '4xx');
  assert.equal(statusClass(503), '5xx');
});

test('a failing write is logged by name only and does not throw or stop other writes', async () => {
  setUsageWriter(async (w) => {
    if (w.sk === 'event#bad') throw Object.assign(new Error('table usage secret detail'), { name: 'ProvisionedThroughputExceededException' });
    writes.push(w);
  });
  count('event', 'bad');
  count('event', 'good');
  await flush();
  assert.deepEqual(writes.map((w) => w.sk), ['event#good']);
  assert.ok(logs.some((l) => l.includes('ProvisionedThroughputExceededException')));
  assert.ok(!logs.join('').includes('secret detail'));
});

test('a write failure does not fail the request', async () => {
  setUsageWriter(async () => { throw new Error('boom'); });
  const h = api({ 'GET /a': { handle: () => json(200, {}) } });
  const r = await h({ routeKey: 'GET /a', headers: {}, requestContext: {} } as unknown as APIGatewayProxyEventV2);
  assert.equal(r.statusCode, 200);
});

test('middleware counts every request by route and status class, including 404s and errors', async () => {
  const h = api({
    'GET /ok': { handle: () => json(200, {}) },
    'GET /bad': { handle: () => json(400, {}) },
    'GET /boom': { handle: () => { throw new Error('x'); } },
  });
  for (const routeKey of ['GET /ok', 'GET /ok', 'GET /bad', 'GET /boom', 'GET /nope']) {
    await h({ routeKey, headers: {}, requestContext: {} } as unknown as APIGatewayProxyEventV2);
  }
  const got: Record<string, number> = {};
  for (const w of writes) got[w.sk] = (got[w.sk] ?? 0) + w.n; // one flush per request
  assert.deepEqual(got, { 'api#GET /ok#2xx': 2, 'api#GET /bad#4xx': 1, 'api#GET /boom#5xx': 1, 'api#GET /nope#4xx': 1 });
});

test('pageParts: allow-list, slug rules and the other fallback', () => {
  assert.deepEqual(pageParts('/', undefined), ['/']);
  for (const page of ['/help', '/help/:id', '/contact', '/requests/mine', '/requests/new', '/requests/:id/edit', '/requests/:id/commitments', '/requests/:id/responses']) {
    assert.deepEqual(pageParts(page, undefined), [page]);
    assert.deepEqual(pageParts(page, 'some-slug'), [page]);
  }
  assert.deepEqual(pageParts('/blog/:slug', 'my-post-1'), ['/blog/:slug', 'my-post-1']);
  assert.deepEqual(pageParts('/blog/:slug', undefined), ['/blog/:slug']);
  assert.deepEqual(pageParts('/blog/:slug', 'Bad Slug'), ['other']);
  assert.deepEqual(pageParts('/blog/:slug', 'a'.repeat(81)), ['other']);
  assert.deepEqual(pageParts('/researcher', 'someone-private'), ['/researcher'], '/researcher is counted, slug ignored');
  assert.deepEqual(pageParts('/profile', 'someone-private'), ['/profile'], 'slug ignored on non-public pages');
  assert.deepEqual(pageParts('/users/123', undefined), ['other']);
  assert.deepEqual(pageParts('/?token=abc', undefined), ['other']);
  assert.deepEqual(pageParts(42, undefined), ['other']);
});

test('a plain page view counts view only', async () => {
  const r = await handler(view({ page: '/privacy', signedIn: false }));
  assert.equal(r.statusCode, 204);
  assert.deepEqual(keys(), ['view#/privacy']);
});

test('entry adds visit and ref; signedIn adds view-signed-in; slug is part of the key', async () => {
  await handler(view({ page: '/blog/:slug', slug: 'hello-world', entry: true, referrerHost: 'Google.COM', signedIn: true }));
  assert.deepEqual(keys(), ['ref#google.com', 'view#/blog/:slug#hello-world', 'view-signed-in#/blog/:slug#hello-world', 'visit#/blog/:slug#hello-world']);
});

test('referrerHost is ignored unless it is a host name of at most 100 characters, and only on entry', async () => {
  for (const bad of ['https://evil.test/path', 'a b.com', 'x'.repeat(101) + '.com', 'nodots', 'a.com/', 'a.com:80', '', 7]) {
    writes = [];
    await handler(view({ page: '/', entry: true, referrerHost: bad, signedIn: false }));
    assert.deepEqual(keys(), ['view#/', 'visit#/'], `referrerHost ${String(bad)}`);
  }
  writes = [];
  await handler(view({ page: '/', referrerHost: 'google.com', signedIn: false }));
  assert.deepEqual(keys(), ['view#/']);
});

test('unknown pages count as other', async () => {
  await handler(view({ page: '/admin/users/42?x=1', entry: true, signedIn: false }));
  assert.deepEqual(keys(), ['view#other', 'visit#other']);
});

test('known bots are dropped without counting (still 204)', async () => {
  for (const ua of ['Googlebot/2.1', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'HeadlessChrome/120', 'curl/8.0', 'python-requests/2.31']) {
    const r = await handler(view({ page: '/', signedIn: false }, { 'user-agent': ua }));
    assert.equal(r.statusCode, 204);
  }
  assert.deepEqual(keys(), []);
});

test('bad requests: oversized, malformed, missing body, missing CSRF header, cross-site', async () => {
  assert.equal((await handler(view({ page: '/', pad: 'x'.repeat(600) }))).statusCode, 413);
  assert.equal((await handler(view(null, {}, 'not json'))).statusCode, 400);
  assert.equal((await handler(view(null, {}, '[1]'))).statusCode, 400);
  assert.equal((await handler({ ...view({ page: '/' }), body: undefined })).statusCode, 400);
  assert.equal((await handler(view({ page: '/' }, { 'x-og-request': '' }))).statusCode, 403);
  assert.equal((await handler(view({ page: '/' }, { origin: 'https://evil.test' }))).statusCode, 403);
  assert.deepEqual(keys(), []);
});

test('nothing but the counted fields reaches a log or a write', async () => {
  const secret = 'TRACKME-12345';
  await handler(view({ page: '/blog/:slug', slug: 'ok-post', entry: true, referrerHost: 'example.org', signedIn: true, extra: secret, userId: secret }, { cookie: `a=${secret}`, authorization: `Bearer ${secret}` }));
  await handler(view({ page: `/${secret}`, extra: secret }, { 'user-agent': `Bot ${secret} bot` }));
  await handler(view(null, {}, `{"page": "/" , "x": "${secret}" `));
  const everything = JSON.stringify({ writes, logs });
  for (const needle of [secret, '203.0.113.9', 'Firefox', 'Mozilla', 'secretcookie', 'Bearer']) {
    assert.ok(!everything.includes(needle), `leaked ${needle}`);
  }
  const requestLine = JSON.parse(logs.find((l) => l.startsWith('{'))!);
  assert.equal(requestLine.sub, undefined);
  assert.deepEqual(Object.keys(requestLine).sort(), ['durationMs', 'route', 'status']);
  assert.ok(writes.every((w) => w.table === 'usage' && /^DAY#\d{4}-\d{2}-\d{2}$/.test(w.pk)));
});

// ------------------------------------------------------------ feature flag (docs/design/feature-flags.md §7)

const stateOf = (state: 'off' | 'roles' | 'everyone'): FlagStates => new Map([['usage-counting', { state, roles: ['beta'] }]]);

test('usage-counting off (or never set): POST /api/usage/view is 404 not_found and counts nothing', async () => {
  for (const states of [undefined, new Map() as FlagStates, stateOf('off')]) {
    writes = [];
    const r = await createHandler(async () => states)(view({ page: '/', entry: true, signedIn: false }));
    assert.equal(r.statusCode, 404);
    assert.deepEqual(JSON.parse(String(r.body)), { error: 'not_found' });
    assert.deepEqual(keys(), []);
  }
});

test('usage-counting for a role only: an anonymous visitor is still 404', async () => {
  const r = await createHandler(async () => stateOf('roles'))(view({ page: '/', signedIn: false }));
  assert.equal(r.statusCode, 404);
  assert.deepEqual(keys(), []);
});

test('usage-counting for everyone: the view is counted', async () => {
  const r = await createHandler(async () => stateOf('everyone'))(view({ page: '/privacy', signedIn: false }));
  assert.equal(r.statusCode, 204);
  assert.deepEqual(keys(), ['view#/privacy']);
});
