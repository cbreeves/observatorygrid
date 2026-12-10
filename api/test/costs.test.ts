// SPDX-License-Identifier: Apache-2.0
// Platform costs (docs/design/platform-costs.md §3–§5): the daily fetch (Cost Explorer queries and
// pagination, the snapshot mapping that drops everything account-specific, failure without
// overwriting LATEST) and GET /api/costs (Other grouping, record-type lines, net totals, per-user
// figures, the flag, signed-out callers). Cost Explorer, Cognito and DynamoDB are stubbed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { APIGatewayProxyEventV2, APIGatewayRequestAuthorizerEventV2 } from 'aws-lambda';
import type { GetCostAndUsageCommandInput, GetCostAndUsageCommandOutput } from '@aws-sdk/client-cost-explorer';
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { AuthzStore, type DocClient } from '../src/lib/authz.ts';
import { FLAG_NAMES } from '../src/lib/flags.ts';
import { setUsageWriter } from '../src/lib/usage.ts';
import {
  buildSnapshot,
  costsView,
  groupOther,
  monthView,
  perHead,
  periods,
  safeName,
  type Snapshot,
  type SnapshotMonth,
} from '../src/lib/costs.ts';
import { createHandler as createFetchHandler, fetchCosts, type FetchDeps, queries } from '../src/handlers/costs-fetch.ts';
import { createHandler as createCostsHandler, type CostsDeps } from '../src/handlers/costs.ts';
import { createHandler as createAuthorizer } from '../src/handlers/authorizer.ts';

type Item = Record<string, unknown>;

// 2026-12-09 07:00 UTC: this month to date is 1–8 December; the 13 months are 2025-12 … 2026-12.
const NOW = Date.parse('2026-12-09T07:00:00.000Z');
const ACCOUNT = '123456789012';
const ARN = `arn:aws:iam::${ACCOUNT}:role/og-api-CostsFetchRole-XYZ`;

// ------------------------------------------------------------ Cost Explorer fixtures

const money = (amount: number) => ({ UnblendedCost: { Amount: String(amount), Unit: 'USD' } });
type Ce = GetCostAndUsageCommandOutput;

/**
 * A response as Cost Explorer returns it, with what must never be stored: the account ID in
 * DimensionValueAttributes, usage types, and group keys that are an account ID or an ARN.
 */
function monthlyServicesPages(): Partial<Ce>[] {
  return [
    {
      GroupDefinitions: [{ Type: 'DIMENSION', Key: 'SERVICE' }],
      DimensionValueAttributes: [{ Value: ACCOUNT, Attributes: { description: 'observatorygrid-prod', usageType: 'USE2-TimedStorage-ByteHrs' } }],
      ResultsByTime: [
        {
          TimePeriod: { Start: '2026-11-01', End: '2026-12-01' },
          Estimated: false,
          Total: {},
          Groups: [
            { Keys: ['AWS Lambda'], Metrics: money(6) },
            { Keys: ['Amazon DynamoDB'], Metrics: money(3) },
            { Keys: ['Amazon Simple Storage Service'], Metrics: money(0.5) },
            { Keys: ['AWS Key Management Service'], Metrics: money(0.05) }, // 0.5 % -> Other
            { Keys: ['Amazon Route 53'], Metrics: money(0.04) }, // 0.4 % -> Other
            { Keys: [ACCOUNT], Metrics: money(0.2) }, // an account ID as a key: renamed
            { Keys: ['USE2-BoxUsage:t3.micro'], Metrics: money(0.21) }, // a usage type: kept only as a name check allows
          ],
        },
      ],
      NextPageToken: 'page-2',
    },
    {
      ResultsByTime: [
        {
          TimePeriod: { Start: '2026-12-01', End: '2026-12-09' },
          Estimated: true,
          Total: {},
          Groups: [
            { Keys: ['AWS Lambda'], Metrics: money(2) },
            { Keys: ['Amazon DynamoDB'], Metrics: money(1) },
            { Keys: [ARN], Metrics: money(0.01) },
          ],
        },
      ],
    },
  ];
}

function monthlyRecordTypePages(): Partial<Ce>[] {
  return [{
    DimensionValueAttributes: [{ Value: ACCOUNT, Attributes: { description: 'observatorygrid-prod' } }],
    ResultsByTime: [
      {
        TimePeriod: { Start: '2026-11-01', End: '2026-12-01' },
        Estimated: false,
        Groups: [
          { Keys: ['Usage'], Metrics: money(10) },
          { Keys: ['Credit'], Metrics: money(-4) },
          { Keys: ['Tax'], Metrics: money(0.8) },
          { Keys: ['Refund'], Metrics: money(-0.3) },
          { Keys: ['Support'], Metrics: money(0) }, // zero: dropped
        ],
      },
      {
        TimePeriod: { Start: '2026-12-01', End: '2026-12-09' },
        Estimated: true,
        Groups: [{ Keys: ['Usage'], Metrics: money(3.01) }],
      },
    ],
  }];
}

function dailyPages(): Partial<Ce>[] {
  return [{
    ResultsByTime: [
      {
        TimePeriod: { Start: '2026-12-01', End: '2026-12-02' },
        Estimated: true,
        Groups: [
          { Keys: ['AWS Lambda'], Metrics: money(0.3) },
          { Keys: ['Amazon DynamoDB'], Metrics: money(0.1) },
          { Keys: ['Amazon Route 53'], Metrics: money(0.001) },
        ],
      },
      {
        TimePeriod: { Start: '2026-12-02', End: '2026-12-03' },
        Estimated: true,
        Groups: [{ Keys: ['AWS Lambda'], Metrics: money(0.2) }],
      },
    ],
  }];
}

// ------------------------------------------------------------ fetch stubs

interface Stub {
  deps: FetchDeps;
  ceCalls: GetCostAndUsageCommandInput[];
  puts: Item[];
  store: Map<string, Item>;
  visitDays: string[];
}

function stub(over: Partial<FetchDeps> = {}, now = NOW): Stub {
  const ceCalls: GetCostAndUsageCommandInput[] = [];
  const puts: Item[] = [];
  const store = new Map<string, Item>();
  const visitDays: string[] = [];
  const deps: FetchDeps = {
    async getCostAndUsage(input) {
      ceCalls.push(input);
      const key = input.GroupBy?.[0]?.Key;
      const pages = input.Granularity === 'DAILY' ? dailyPages() : key === 'RECORD_TYPE' ? monthlyRecordTypePages() : monthlyServicesPages();
      const i = input.NextPageToken ? Number(String(input.NextPageToken).split('-')[1]) - 1 : 0;
      return pages[i] as Ce;
    },
    estimatedUsers: async () => 40,
    async visitsOn(day) {
      visitDays.push(day);
      // 10 visits a day in December, 100 on one November day, none before.
      if (day.startsWith('2026-12')) return 10;
      return day === '2026-11-15' ? 100 : 0;
    },
    getItem: async (sk) => store.get(sk),
    async putItem(item) {
      puts.push(structuredClone(item));
      store.set(String(item.sk), item);
    },
    now: () => now,
    ...over,
  };
  return { deps, ceCalls, puts, store, visitDays };
}

let logs: string[] = [];
const original = { log: console.log, error: console.error };
beforeEach(() => {
  logs = [];
  console.log = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  setUsageWriter(async () => undefined);
});
afterEach(() => {
  console.log = original.log;
  console.error = original.error;
  setUsageWriter(undefined);
});

// ------------------------------------------------------------ fetch: queries

test('the three Cost Explorer queries of §3: monthly by service (usage), monthly by record type, daily by service (usage)', () => {
  const q = queries(NOW);
  const usage = { Dimensions: { Key: 'RECORD_TYPE', Values: ['Usage'] } };
  assert.deepEqual(q.servicesMonthly, {
    TimePeriod: { Start: '2025-12-01', End: '2026-12-09' }, Granularity: 'MONTHLY', Metrics: ['UnblendedCost'],
    GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }], Filter: usage,
  });
  assert.deepEqual(q.recordTypesMonthly, {
    TimePeriod: { Start: '2025-12-01', End: '2026-12-09' }, Granularity: 'MONTHLY', Metrics: ['UnblendedCost'],
    GroupBy: [{ Type: 'DIMENSION', Key: 'RECORD_TYPE' }],
  });
  assert.deepEqual(q.servicesDaily, {
    TimePeriod: { Start: '2026-12-01', End: '2026-12-09' }, Granularity: 'DAILY', Metrics: ['UnblendedCost'],
    GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }], Filter: usage,
  });
});

test('on the 1st of a month there is no daily query (no complete day yet), and January reaches back a year', () => {
  const first = Date.parse('2027-01-01T07:00:00Z');
  const q = queries(first);
  assert.equal(q.servicesDaily, undefined);
  assert.deepEqual(q.servicesMonthly.TimePeriod, { Start: '2026-01-01', End: '2027-01-01' });
  const p = periods(first);
  assert.equal(p.months.length, 13);
  assert.equal(p.months[0], '2026-01');
  assert.equal(p.months[12], '2027-01');
  assert.deepEqual(p.days, []);
});

test('fetch follows NextPageToken and stores the dated copy (400-day TTL), then LATEST', async () => {
  const s = stub();
  const result = await fetchCosts(s.deps);
  assert.equal(result.ok, true);
  const services = s.ceCalls.filter((c) => c.Granularity === 'MONTHLY' && c.GroupBy?.[0]?.Key === 'SERVICE');
  assert.deepEqual(services.map((c) => c.NextPageToken), [undefined, 'page-2']);
  assert.equal(s.ceCalls.length, 4);
  assert.deepEqual(s.puts.map((p) => [p.pk, p.sk]), [['SNAPSHOT', '2026-12-09'], ['SNAPSHOT', 'LATEST']]);
  assert.equal(s.puts[0].expiresAt, Math.floor(NOW / 1000) + 400 * 86_400);
  assert.equal(s.puts[1].expiresAt, undefined);
  const { expiresAt: _ttl, sk: _sk, ...dated } = s.puts[0];
  const { sk: _latest, ...latest } = s.puts[1];
  assert.deepEqual(dated, latest);
  // Visits: one query per day from the first day of the oldest month through today.
  assert.equal(s.visitDays[0], '2025-12-01');
  assert.equal(s.visitDays.at(-1), '2026-12-09');
  assert.equal(new Set(s.visitDays).size, s.visitDays.length);
});

test('the stored snapshot and the response contain nothing account-specific', async () => {
  const s = stub();
  await fetchCosts(s.deps);
  const view = costsView(s.puts[1] as unknown as Snapshot);
  for (const text of [JSON.stringify(s.puts), JSON.stringify(view), logs.join('\n')]) {
    assert.ok(!text.includes(ACCOUNT), 'account ID');
    assert.ok(!text.includes('arn:'), 'ARN');
    assert.ok(!text.includes('observatorygrid-prod'), 'account name');
    assert.ok(!text.includes('ByteHrs'), 'usage type');
    assert.ok(!/DimensionValueAttributes|GroupDefinitions|TimePeriod|Metrics|UnblendedCost/.test(text), 'raw response fields');
  }
  // Only the snapshot's own fields are stored.
  assert.deepEqual(Object.keys(s.puts[1]).sort(), ['currency', 'daily', 'estimated', 'fetchedAt', 'months', 'pk', 'sk', 'version']);
  for (const m of s.puts[1].months as SnapshotMonth[]) {
    assert.deepEqual(Object.keys(m).sort(), ['estimated', 'month', 'recordTypes', 'services', 'users', 'visits']);
  }
});

test('group keys that are not plain names (account IDs, ARNs) are stored as Unnamed; service names are kept', () => {
  assert.equal(safeName('Amazon Simple Storage Service'), 'Amazon Simple Storage Service');
  assert.equal(safeName('Amazon Elastic Compute Cloud - Compute'), 'Amazon Elastic Compute Cloud - Compute');
  assert.equal(safeName('Tax'), 'Tax');
  assert.equal(safeName('SavingsPlanCoveredUsage'), 'SavingsPlanCoveredUsage');
  assert.equal(safeName(ACCOUNT), 'Unnamed');
  assert.equal(safeName(ARN), 'Unnamed');
  assert.equal(safeName('Account 123456789012'), 'Unnamed');
  assert.equal(safeName('i-0abc123def4567890'), 'Unnamed');
  assert.equal(safeName(''), 'Unnamed');
  assert.equal(safeName(undefined), 'Unnamed');
  assert.equal(safeName('x'.repeat(101)), 'Unnamed');
});

test('the snapshot: 13 months, record types, estimated flags, users this month, visits per month, this month by day', async () => {
  const s = stub();
  await fetchCosts(s.deps);
  const snap = s.puts[1] as unknown as Snapshot;
  assert.equal(snap.version, 1);
  assert.equal(snap.fetchedAt, '2026-12-09T07:00:00.000Z');
  assert.equal(snap.currency, 'USD');
  assert.equal(snap.estimated, true);
  assert.equal(snap.months.length, 13);
  assert.deepEqual(snap.months.map((m) => m.month).slice(-2), ['2026-11', '2026-12']);
  const [nov, dec] = snap.months.slice(-2);
  assert.equal(nov.estimated, false);
  assert.equal(dec.estimated, true);
  assert.deepEqual(nov.recordTypes, [
    { name: 'Usage', amount: 10 }, { name: 'Tax', amount: 0.8 }, { name: 'Refund', amount: -0.3 }, { name: 'Credit', amount: -4 },
  ]);
  // The usage type key has a ':' and the account ID is a digit run: both become Unnamed (0.2 + 0.21).
  assert.deepEqual(nov.services, [
    { name: 'AWS Lambda', amount: 6 }, { name: 'Amazon DynamoDB', amount: 3 }, { name: 'Amazon Simple Storage Service', amount: 0.5 },
    { name: 'Unnamed', amount: 0.41 }, { name: 'AWS Key Management Service', amount: 0.05 }, { name: 'Amazon Route 53', amount: 0.04 },
  ]);
  assert.equal(dec.users, 40);
  assert.equal(nov.users, null, 'no earlier snapshot recorded November');
  assert.equal(dec.visits, 90);
  assert.equal(nov.visits, 100);
  assert.equal(snap.months[0].visits, 0);
  assert.equal(snap.months[0].services.length, 0);
  assert.equal(snap.daily.length, 8);
  assert.equal(snap.daily[0].day, '2026-12-01');
  assert.deepEqual(snap.daily[0].services.map((a) => a.name), ['AWS Lambda', 'Amazon DynamoDB', 'Amazon Route 53']);
  assert.deepEqual(snap.daily[7], { day: '2026-12-08', services: [] });
});

test('past months keep the user count recorded by an earlier snapshot; this month records the pool now', async () => {
  const s = stub();
  await fetchCosts({ ...s.deps, now: () => Date.parse('2026-11-30T07:00:00Z'), estimatedUsers: async () => 31 });
  const s2 = stub({ getItem: async (sk) => s.store.get(sk), estimatedUsers: async () => 44 });
  await fetchCosts(s2.deps);
  const months = (s2.puts[1] as unknown as Snapshot).months;
  assert.equal(months.find((m) => m.month === '2026-11')!.users, 31);
  assert.equal(months.find((m) => m.month === '2026-12')!.users, 44);
});

test('a Cost Explorer error writes nothing (LATEST stays), logs only the error name, and fails the invocation without details', async () => {
  const previous = { pk: 'SNAPSHOT', sk: 'LATEST', version: 1, fetchedAt: 'before', months: [], daily: [] };
  const s = stub({
    async getCostAndUsage() {
      throw Object.assign(new Error(`User: ${ARN} is not authorized to perform: ce:GetCostAndUsage`), { name: 'AccessDeniedException' });
    },
  });
  s.store.set('LATEST', previous);
  const result = await fetchCosts(s.deps);
  assert.deepEqual(result, { ok: false, error: 'AccessDeniedException' });
  assert.deepEqual(s.puts, []);
  assert.equal(s.store.get('LATEST'), previous);
  assert.ok(logs.join('\n').includes('AccessDeniedException'));
  assert.ok(!logs.join('\n').includes(ACCOUNT));

  await assert.rejects(createFetchHandler(() => s.deps)(), (err: Error) => {
    assert.equal(err.name, 'CostsFetchFailed');
    assert.equal(err.message, 'costs fetch failed: AccessDeniedException');
    assert.ok(!String(err.stack ?? '').includes(ACCOUNT));
    return true;
  });
});

test('a Cognito or UsageTable error, or a failing dated write, does not overwrite LATEST', async () => {
  for (const over of [
    { estimatedUsers: async () => { throw Object.assign(new Error('x'), { name: 'ResourceNotFoundException' }); } },
    { visitsOn: async () => { throw Object.assign(new Error('x'), { name: 'ProvisionedThroughputExceededException' }); } },
  ] as Partial<FetchDeps>[]) {
    const s = stub(over);
    assert.equal((await fetchCosts(s.deps)).ok, false);
    assert.deepEqual(s.puts, []);
  }
  const s = stub();
  s.deps.putItem = async (item) => {
    if (item.sk !== 'LATEST') throw Object.assign(new Error('x'), { name: 'InternalServerError' });
    s.puts.push(item);
  };
  assert.deepEqual(await fetchCosts(s.deps), { ok: false, error: 'InternalServerError' });
  assert.deepEqual(s.puts, []);
});

test('success logs counts only', async () => {
  const s = stub();
  const result = await fetchCosts(s.deps);
  assert.deepEqual(result, { ok: true, months: 13, services: 6, days: 8 });
  assert.deepEqual(logs.map((l) => JSON.parse(l)), [{ event: 'costs-fetched', estimated: true, months: 13, services: 6, days: 8 }]);
});

// ------------------------------------------------------------ shaping

function month(over: Partial<SnapshotMonth>): SnapshotMonth {
  return { month: '2026-11', estimated: false, services: [], recordTypes: [], users: null, visits: null, ...over };
}

test('Other groups services under 1 % of the month\'s usage, last; shares are fractions', () => {
  const { lines } = groupOther([
    { name: 'AWS Lambda', amount: 60 }, { name: 'Amazon DynamoDB', amount: 39.1 },
    { name: 'AWS KMS', amount: 0.5 }, { name: 'Amazon Route 53', amount: 0.4 },
  ]);
  assert.deepEqual(lines, [
    { service: 'AWS Lambda', amount: 60, share: 0.6 },
    { service: 'Amazon DynamoDB', amount: 39.1, share: 0.391 },
    { service: 'Other', amount: 0.9, share: 0.009, count: 2 },
  ]);
  // Exactly 1 % stays; nothing under 1 %: no Other line.
  assert.deepEqual(groupOther([{ name: 'A', amount: 99 }, { name: 'B', amount: 1 }]).lines.map((l) => l.service), ['A', 'B']);
  // A month with no usage: nothing to divide by, nothing grouped.
  assert.deepEqual(groupOther([]).lines, []);
});

test('record-type lines: usage, then credits, refunds, tax, support, others; net is the sum of every record type', () => {
  const v = monthView(month({
    services: [{ name: 'AWS Lambda', amount: 8 }, { name: 'Amazon DynamoDB', amount: 2 }],
    recordTypes: [
      { name: 'Usage', amount: 10 }, { name: 'Tax', amount: 0.8 }, { name: 'SavingsPlanNegation', amount: -0.1 },
      { name: 'Support', amount: 1 }, { name: 'Refund', amount: -0.3 }, { name: 'Credit', amount: -4 },
    ],
  }));
  assert.equal(v.usage, 10);
  assert.deepEqual(v.adjustments.map((a) => a.name), ['Credit', 'Refund', 'Tax', 'Support', 'SavingsPlanNegation']);
  assert.equal(v.net, 7.4);
});

test('per user and per 1,000 visits; zero or unknown users and visits give null, never Infinity', () => {
  assert.deepEqual(perHead(7.4, 37, 1850), { perUser: 0.2, perThousandVisits: 4 });
  assert.deepEqual(perHead(7.4, 0, 0), { perUser: null, perThousandVisits: null });
  assert.deepEqual(perHead(7.4, null, null), { perUser: null, perThousandVisits: null });
  assert.deepEqual(perHead(0, 10, 1000), { perUser: 0, perThousandVisits: 0 });
  const v = monthView(month({ recordTypes: [{ name: 'Usage', amount: 5 }], users: 0, visits: 0 }));
  assert.equal(v.perUser, null);
  assert.equal(v.perThousandVisits, null);
  assert.ok(!JSON.stringify(v).includes('Infinity') && !JSON.stringify(v).includes('NaN'));
});

test('the response: last month, this month, daily with this month\'s Other grouping, 13 months, fetchedAt, estimated', async () => {
  const s = stub();
  await fetchCosts(s.deps);
  const view = costsView(s.puts[1] as unknown as Snapshot);
  assert.equal(view.fetchedAt, '2026-12-09T07:00:00.000Z');
  assert.equal(view.estimated, true);
  assert.equal(view.months.length, 13);
  assert.equal(view.lastMonth!.month, '2026-11');
  assert.equal(view.thisMonth!.month, '2026-12');
  assert.equal(view.lastMonth!.net, 6.5);
  assert.equal(view.lastMonth!.services.at(-1)!.service, 'Other');
  assert.equal(view.lastMonth!.perThousandVisits, 65);
  assert.equal(view.thisMonth!.perUser, round(3.01 / 40));
  // Route 53 is under 1 % of December's usage (it has none there), so it is Other in the chart.
  assert.deepEqual(view.daily[0].services, [
    { service: 'AWS Lambda', amount: 0.3 }, { service: 'Amazon DynamoDB', amount: 0.1 }, { service: 'Other', amount: 0.001 },
  ]);
});

function round(n: number) {
  return Math.round(n * 1e6) / 1e6;
}

test('buildSnapshot ignores malformed results instead of storing them', () => {
  const snap = buildSnapshot({
    now: NOW,
    servicesMonthly: [{ ResultsByTime: [
      { TimePeriod: { Start: ARN, End: 'x' }, Groups: [{ Keys: ['AWS Lambda'], Metrics: money(1) }] },
      { TimePeriod: { Start: '2026-11-01', End: '2026-12-01' }, Groups: [{ Keys: ['AWS Lambda'], Metrics: { UnblendedCost: { Amount: 'NaN' } } }] },
    ] }],
    recordTypesMonthly: [],
    servicesDaily: [],
    users: null,
    visits: new Map(),
  });
  assert.ok(!JSON.stringify(snap).includes('arn:'));
  assert.ok(snap.months.every((m) => m.services.length === 0));
});

// ------------------------------------------------------------ GET /api/costs

const SUB = '0f1e2d3c-aaaa-4bbb-8ccc-111111111111';

async function get(latest: CostsDeps['latest'], opts: { features?: string; signedOut?: boolean } = {}) {
  const event = {
    routeKey: 'GET /api/costs',
    headers: {},
    isBase64Encoded: false,
    requestContext: opts.signedOut ? {} : {
      authorizer: { lambda: { sub: SUB, username: 'ada', permissions: 'authenticated observer', features: opts.features ?? 'costs' } },
    },
  } as unknown as APIGatewayProxyEventV2;
  let reads = 0;
  const res = await createCostsHandler(() => ({ latest: () => { reads += 1; return latest(); } }), async () => undefined)(event);
  return { status: res.statusCode, body: JSON.parse(String(res.body)) as Item, reads };
}

test('GET /api/costs returns the shaped latest snapshot to a signed-in user', async () => {
  const s = stub();
  await fetchCosts(s.deps);
  const r = await get(async () => s.store.get('LATEST'));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, JSON.parse(JSON.stringify(costsView(s.store.get('LATEST') as unknown as Snapshot))));
  assert.ok(!JSON.stringify(r.body).includes(ACCOUNT));
});

test('before the first fetch: 503 not_yet_available', async () => {
  const r = await get(async () => undefined);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'not_yet_available');
  const malformed = await get(async () => ({ pk: 'SNAPSHOT', sk: 'LATEST', version: 2 }));
  assert.equal(malformed.status, 503);
});

test('with the costs flag off the route is 404 and nothing is read', async () => {
  const r = await get(async () => ({}), { features: 'requests observers' });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'not_found');
  assert.equal(r.reads, 0);
});

test('signed out: the authorizer refuses GET /api/costs, and the function alone never serves it', async () => {
  // The function behind the authorizer, reached without its context, fails closed.
  const direct = await get(async () => { throw new Error('must not be read'); }, { signedOut: true });
  assert.equal(direct.status, 500);
  assert.equal(direct.reads, 0);

  // The authorizer (API Gateway answers 401/403 when it refuses): no token, a tampered one.
  const items: Item[] = [
    { pk: 'CONFIG', sk: 'VERSION', version: 1 },
    { pk: 'ROUTE#GET /api/costs', sk: 'META', permissions: new Set(['authenticated']) },
    { pk: 'FLAG#costs', sk: 'META', state: 'everyone' },
  ];
  const db = {
    async send(cmd: unknown) {
      const { input } = cmd as { input: Item };
      if (cmd instanceof GetCommand) {
        const key = input.Key as Item;
        return { Item: items.find((i) => i.pk === key.pk && i.sk === key.sk) };
      }
      if (cmd instanceof QueryCommand) {
        const v = input.ExpressionAttributeValues as Record<string, string>;
        if (input.IndexName === 'by-perm') {
          const sk = v[':meta'] ?? v[':perm'];
          const prefix = v[':prefix'] ?? v[':role'];
          return { Items: items.filter((i) => i.sk === sk && String(i.pk).startsWith(prefix)) };
        }
        return { Items: items.filter((i) => i.pk === v[':pk']) };
      }
      throw new Error('unexpected command');
    },
  } as unknown as DocClient;
  const authorize = createAuthorizer({
    verify: async (jwe) => {
      if (jwe !== 'good.token') throw Object.assign(new Error('bad'), { name: 'JweError' });
      return { sub: SUB, username: 'ada', iat: Math.floor(NOW / 1000) };
    },
    store: new AuthzStore({ db, table: 'authz', flagNames: FLAG_NAMES, logError: () => {} }),
    mfaEnabled: async () => false,
    logDenial: () => {},
  });
  const run = (authorization?: string) =>
    authorize({ routeKey: 'GET /api/costs', headers: authorization ? { authorization } : {} } as unknown as APIGatewayRequestAuthorizerEventV2);
  assert.deepEqual(await run(), { isAuthorized: false });
  assert.deepEqual(await run('Bearer tampered.token'), { isAuthorized: false });
  const ok = await run('Bearer good.token');
  assert.equal(ok.isAuthorized, true);
  assert.match(String((ok as { context?: Item }).context?.features), /\bcosts\b/);
});
