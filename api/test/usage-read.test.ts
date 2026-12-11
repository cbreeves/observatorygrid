import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { GetMetricDataCommandInput, GetMetricDataCommandOutput } from '@aws-sdk/client-cloudwatch';
import { bucketStart, handler, routes, setDeps, summarize, type CounterItem } from '../src/handlers/usage-read.ts';
import { setUsageWriter } from '../src/lib/usage.ts';

process.env.USAGE_TABLE = 'usage';
process.env.FUNCTION_NAMES = JSON.stringify({
  auth: 'og-api-AuthFunction-abc', authorizer: 'og-api-AuthorizerFunction-def',
  profile: 'og-api-ProfileFunction-ghi', 'usage-collect': 'og-api-UsageCollectFunction-jkl',
});
process.env.AWS_LAMBDA_FUNCTION_NAME = 'og-api-UsageReadFunction-mno';
// Running "in Lambda" turns the origin check on (lib/origin.ts): requests come through CloudFront.
const ORIGIN = 'test-origin-verify-value-0123456789abcdef';
process.env.ORIGIN_VERIFY = ORIGIN;

const NOW = Date.parse('2026-12-09T12:00:00Z');
const reader = { sub: 'sub-1', username: 'u', permissions: 'usage:read' };
const realLog = console.log;
const realError = console.error;
let queried: { table: string; pk: string }[] = [];
let metricCalls: GetMetricDataCommandInput[] = [];
let dayItems: Record<string, CounterItem[]> = {};
let metricPages: Partial<GetMetricDataCommandOutput>[] = [];

beforeEach(() => {
  queried = [];
  metricCalls = [];
  dayItems = {};
  metricPages = [{ MetricDataResults: [] }];
  setUsageWriter(async () => undefined);
  console.log = () => undefined;
  console.error = () => undefined;
  setDeps({
    now: () => NOW,
    queryDay: async (table, pk) => {
      queried.push({ table, pk });
      return dayItems[pk.slice(4)] ?? [];
    },
    getMetricData: async (input) => {
      metricCalls.push(structuredClone(input));
      return (metricPages[metricCalls.length - 1] ?? { MetricDataResults: [] }) as GetMetricDataCommandOutput;
    },
  });
});
afterEach(() => {
  setDeps(undefined);
  setUsageWriter(undefined);
  console.log = realLog;
  console.error = realError;
});

function get(path: 'counters' | 'lambda', query: Record<string, string>, lambda: Record<string, unknown> | null = reader) {
  return handler({
    routeKey: `GET /api/usage/${path}`,
    headers: { 'x-og-origin-verify': ORIGIN },
    queryStringParameters: query,
    requestContext: { authorizer: lambda ? { lambda } : undefined },
  } as unknown as APIGatewayProxyEventV2);
}
const body = (r: { body?: string }) => JSON.parse(r.body ?? '{}');

// ------------------------------------------------------------ usage:read

test('both routes require usage:read in code, not only in the authorizer route map', async () => {
  for (const def of Object.values(routes)) assert.equal(def.require, 'usage:read');
  const noPerm = { ...reader, permissions: 'admin' };
  const c = await get('counters', { from: '2026-12-01', to: '2026-12-02' }, noPerm);
  const l = await get('lambda', { from: '2026-12-09T11:00:00Z', to: '2026-12-09T12:00:00Z', period: '60' }, noPerm);
  assert.equal(c.statusCode, 403);
  assert.equal(l.statusCode, 403);
  assert.equal(queried.length + metricCalls.length, 0, 'nothing is read');
});

test('a request without authorizer context is refused', async () => {
  const r = await get('counters', { from: '2026-12-01', to: '2026-12-02' }, null);
  assert.equal(r.statusCode, 500);
  assert.equal(queried.length, 0);
});

// ------------------------------------------------------------ counters

test('bucketStart: UTC days, ISO weeks from Monday, calendar months', () => {
  assert.equal(bucketStart('2026-12-09', 'day'), '2026-12-09');
  assert.equal(bucketStart('2026-12-07', 'week'), '2026-12-07', 'a Monday starts its own week');
  assert.equal(bucketStart('2026-12-13', 'week'), '2026-12-07', 'Sunday belongs to the week before');
  assert.equal(bucketStart('2026-12-14', 'week'), '2026-12-14');
  assert.equal(bucketStart('2027-01-01', 'week'), '2026-12-28', 'a week across the year end');
  assert.equal(bucketStart('2024-03-01', 'week'), '2024-02-26', 'across a leap day');
  assert.equal(bucketStart('2026-12-31', 'month'), '2026-12-01');
  assert.equal(bucketStart('2027-01-01', 'month'), '2027-01-01');
  assert.equal(bucketStart('2024-02-29', 'month'), '2024-02-01');
});

test('counters: one Query per UTC day, summed into weeks', async () => {
  dayItems = {
    '2026-12-06': [{ sk: 'view#/', n: 1 }], // Sunday
    '2026-12-07': [{ sk: 'view#/', n: 2 }, { sk: 'visit#/', n: 1 }], // Monday
    '2026-12-13': [{ sk: 'view#/blog/:slug#hello', n: 4 }, { sk: 'view-signed-in#/blog/:slug#hello', n: 1 }], // Sunday
    '2026-12-14': [{ sk: 'view#/', n: 8 }],
  };
  const r = await get('counters', { from: '2026-12-06', to: '2026-12-14', bucket: 'week' });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(queried.map((q) => q.pk), [
    'DAY#2026-12-06', 'DAY#2026-12-07', 'DAY#2026-12-08', 'DAY#2026-12-09', 'DAY#2026-12-10',
    'DAY#2026-12-11', 'DAY#2026-12-12', 'DAY#2026-12-13', 'DAY#2026-12-14',
  ]);
  assert.ok(queried.every((q) => q.table === 'usage'));
  const b = body(r);
  assert.deepEqual(b.series, [
    { start: '2026-11-30', views: 1, visits: 0, signedInViews: 0 },
    { start: '2026-12-07', views: 6, visits: 1, signedInViews: 1 },
    { start: '2026-12-14', views: 8, visits: 0, signedInViews: 0 },
  ]);
  assert.deepEqual(b.totals, { views: 15, visits: 1, signedInViews: 1 });
  assert.equal(b.bucket, 'week');
});

test('counters: month buckets split at calendar months; empty buckets are zero', async () => {
  dayItems = { '2026-11-30': [{ sk: 'view#/', n: 3 }], '2027-01-01': [{ sk: 'view#/', n: 5 }] };
  const b = body(await get('counters', { from: '2026-11-30', to: '2027-01-01', bucket: 'month' }));
  assert.deepEqual(b.series.map((s: { start: string; views: number }) => [s.start, s.views]), [
    ['2026-11-01', 3], ['2026-12-01', 0], ['2027-01-01', 5],
  ]);
  assert.equal(queried.length, 33);
});

test('counters: totals for top pages, referrers, API calls by route and status class, events', () => {
  const s = summarize([
    { day: '2026-12-08', items: [
      { sk: 'view#/blog/:slug#a', n: 5 }, { sk: 'view#/', n: 9 }, { sk: 'visit#/', n: 4 },
      { sk: 'ref#google.com', n: 3 }, { sk: 'ref#example.org', n: 1 },
      { sk: 'api#GET /api/profile#2xx', n: 10 }, { sk: 'api#GET /api/profile#4xx', n: 2 },
      { sk: 'api#POST /api/usage/view#5xx', n: 1 }, { sk: 'event#signup.completed', n: 2 },
      { sk: 'unknown-kind#x', n: 100 },
    ] },
    { day: '2026-12-09', items: [{ sk: 'view#/blog/:slug#a', n: 6 }, { sk: 'ref#google.com', n: 1 }, { sk: 'event#signup.completed', n: 1 }] },
  ], 'day');
  assert.deepEqual(s.topPages, [
    { page: '/blog/:slug', slug: 'a', views: 11, visits: 0, signedInViews: 0 },
    { page: '/', views: 9, visits: 4, signedInViews: 0 },
  ]);
  assert.deepEqual(s.topReferrers, [{ host: 'google.com', visits: 4 }, { host: 'example.org', visits: 1 }]);
  assert.deepEqual(s.api, [
    { route: 'GET /api/profile', total: 12, '2xx': 10, '3xx': 0, '4xx': 2, '5xx': 0 },
    { route: 'POST /api/usage/view', total: 1, '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 1 },
  ]);
  assert.deepEqual(s.events, [{ name: 'signup.completed', count: 3 }]);
  assert.deepEqual(s.totals, { views: 20, visits: 4, signedInViews: 0 });
});

test('counters: refuses bad dates, bucket, order and more than 366 days', async () => {
  const cases: [Record<string, string>, string][] = [
    [{ to: '2026-12-01' }, 'invalid_from'],
    [{ from: '2026-12-01', to: '2026-12-1' }, 'invalid_to'],
    [{ from: '2026-02-30', to: '2026-03-01' }, 'invalid_from'],
    [{ from: '2026-12-01', to: '2026-12-02', bucket: 'hour' }, 'invalid_bucket'],
    [{ from: '2026-12-02', to: '2026-12-01' }, 'invalid_window'],
    [{ from: '2025-12-09', to: '2026-12-10' }, 'invalid_window'],
  ];
  for (const [q, code] of cases) {
    const r = await get('counters', q);
    assert.equal(r.statusCode, 400, JSON.stringify(q));
    assert.equal(body(r).error, code, JSON.stringify(q));
  }
  assert.equal(queried.length, 0);
  assert.equal((await get('counters', { from: '2025-12-10', to: '2026-12-10' })).statusCode, 200, '366 days is allowed');
  assert.equal(queried.length, 366);
});

// ------------------------------------------------------------ Lambda metrics

const hour = { from: '2026-12-09T11:00:00Z', to: '2026-12-09T12:00:00Z', period: '300' };

test('lambda: GetMetricData request shape', async () => {
  const r = await get('lambda', { ...hour, functions: 'auth,usage-read' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(metricCalls.length, 1);
  const input = metricCalls[0];
  assert.equal(new Date(input.StartTime!).toISOString(), '2026-12-09T11:00:00.000Z');
  assert.equal(new Date(input.EndTime!).toISOString(), '2026-12-09T12:00:00.000Z');
  const shape = input.MetricDataQueries!.map((q) => [
    q.MetricStat!.Metric!.Namespace, q.MetricStat!.Metric!.MetricName, q.MetricStat!.Stat, q.MetricStat!.Period,
    q.MetricStat!.Metric!.Dimensions,
  ]);
  const dims = (name: string) => [{ Name: 'FunctionName', Value: name }];
  const expected = (name: string) => [
    ['AWS/Lambda', 'Invocations', 'Sum', 300, dims(name)],
    ['AWS/Lambda', 'Duration', 'Average', 300, dims(name)],
    ['AWS/Lambda', 'Duration', 'p50', 300, dims(name)],
    ['AWS/Lambda', 'Duration', 'Maximum', 300, dims(name)],
    ['AWS/Lambda', 'Errors', 'Sum', 300, dims(name)],
  ];
  assert.deepEqual(shape, [...expected('og-api-AuthFunction-abc'), ...expected('og-api-UsageReadFunction-mno')]);
  const ids = input.MetricDataQueries!.map((q) => q.Id!);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[a-z][a-zA-Z0-9_]*$/);
});

test('lambda: no functions parameter means every known function, its own included', async () => {
  const b = body(await get('lambda', hour));
  assert.deepEqual(b.functions.map((f: { label: string }) => f.label), ['auth', 'authorizer', 'profile', 'usage-collect', 'usage-read']);
  const names = new Set(metricCalls[0].MetricDataQueries!.map((q) => q.MetricStat!.Metric!.Dimensions![0].Value));
  assert.equal(names.size, 5);
});

test('lambda: unknown function labels and raw function names are refused', async () => {
  for (const functions of ['auth,billing', 'og-api-AuthFunction-abc', 'arn:aws:lambda:x']) {
    const r = await get('lambda', { ...hour, functions });
    assert.equal(r.statusCode, 400, functions);
    assert.equal(body(r).error, 'invalid_functions');
  }
  assert.equal(metricCalls.length, 0);
});

test('lambda: FUNCTION_NAMES that is not a JSON object yields only the reader itself', async () => {
  const saved = process.env.FUNCTION_NAMES;
  process.env.FUNCTION_NAMES = 'not json';
  try {
    const b = body(await get('lambda', hour));
    assert.deepEqual(b.functions.map((f: { label: string }) => f.label), ['usage-read']);
  } finally {
    process.env.FUNCTION_NAMES = saved;
  }
});

test('lambda: a refused window gives the reasons and the smallest period that works', async () => {
  const r = await get('lambda', { from: '2026-12-08T11:00:00Z', to: '2026-12-09T12:00:00Z', period: '60' });
  assert.equal(r.statusCode, 400);
  const b = body(r);
  assert.equal(b.error, 'invalid_window');
  assert.match(b.message, /at most 1440/);
  assert.deepEqual(b.refusals.map((x: { rule: string }) => x.rule), ['points']);
  assert.equal(b.smallestPeriod, 300);
  for (const q of [{ ...hour, period: '120' }, { ...hour, period: '' }, { ...hour, period: '60.5' }, { ...hour, from: 'yesterday' }]) {
    assert.equal((await get('lambda', q)).statusCode, 400, JSON.stringify(q));
  }
  assert.equal(metricCalls.length, 0);
});

test('lambda: gaps are 0 for counts and null for durations', async () => {
  metricPages = [{ MetricDataResults: [
    { Id: 'f0_invocations', Timestamps: [new Date('2026-12-09T11:10:00Z')], Values: [7] },
    { Id: 'f0_durationavg', Timestamps: [new Date('2026-12-09T11:10:00Z')], Values: [12.5] },
    { Id: 'f0_durationp50', Timestamps: [new Date('2026-12-09T11:10:00Z')], Values: [10] },
    { Id: 'f0_durationmax', Timestamps: [new Date('2026-12-09T11:10:00Z')], Values: [40] },
    { Id: 'f0_errors', Timestamps: [], Values: [] },
    { Id: 'unexpected', Timestamps: [new Date('2026-12-09T11:10:00Z')], Values: [1] },
  ] }];
  const b = body(await get('lambda', { ...hour, functions: 'auth' }));
  assert.equal(b.timestamps.length, 12);
  assert.equal(b.timestamps[0], '2026-12-09T11:00:00.000Z');
  assert.equal(b.timestamps[11], '2026-12-09T11:55:00.000Z');
  const f = b.functions[0];
  assert.equal(f.label, 'auth');
  assert.deepEqual(f.invocations, [0, 0, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(f.errors, new Array(12).fill(0));
  assert.deepEqual(f.durationAvg, [null, null, 12.5, null, null, null, null, null, null, null, null, null]);
  assert.equal(f.durationP50[2], 10);
  assert.equal(f.durationMax[2], 40);
  assert.equal(f.durationMax[3], null);
});

test('lambda: follows NextToken until done and merges the pages', async () => {
  metricPages = [
    { NextToken: 'page-2', MetricDataResults: [{ Id: 'f0_invocations', Timestamps: [new Date('2026-12-09T11:00:00Z')], Values: [1] }] },
    { NextToken: 'page-3', MetricDataResults: [{ Id: 'f0_invocations', Timestamps: [new Date('2026-12-09T11:05:00Z')], Values: [2] }] },
    { MetricDataResults: [{ Id: 'f0_errors', Timestamps: [new Date('2026-12-09T11:55:00Z')], Values: [3] }] },
  ];
  const b = body(await get('lambda', { ...hour, functions: 'auth' }));
  assert.deepEqual(metricCalls.map((c) => c.NextToken), [undefined, 'page-2', 'page-3']);
  assert.deepEqual(b.functions[0].invocations.slice(0, 2), [1, 2]);
  assert.equal(b.functions[0].errors[11], 3);
});

test('lambda: an unaligned window is widened to whole periods', async () => {
  const b = body(await get('lambda', { from: '2026-12-09T11:02:30Z', to: '2026-12-09T11:58:00Z', period: '300', functions: 'auth' }));
  assert.equal(new Date(metricCalls[0].StartTime!).toISOString(), '2026-12-09T11:00:00.000Z');
  assert.equal(new Date(metricCalls[0].EndTime!).toISOString(), '2026-12-09T12:00:00.000Z');
  assert.equal(b.from, '2026-12-09T11:00:00.000Z');
  assert.equal(b.timestamps.length, 12);
});
