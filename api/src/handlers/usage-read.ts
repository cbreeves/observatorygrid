// Usage reader (docs/design/usage-counting.md §4, §4.1): the daily counters from UsageTable,
// and the API's Lambda execution metrics read live from CloudWatch. Both routes need
// `usage:read`, in the authorizer's route map and here.
import { CloudWatchClient, GetMetricDataCommand, type GetMetricDataCommandInput, type GetMetricDataCommandOutput } from '@aws-sdk/client-cloudwatch';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { config } from '../lib/config.ts';
import { HttpError, json, type Result } from '../lib/http.ts';
import { alignWindow, checkWindow } from '../lib/metric-window.ts';
import { api, type Routes } from '../lib/middleware.ts';

// ------------------------------------------------------------ dependencies (stubbed in tests)

export interface CounterItem {
  sk: string;
  n: number;
}
export interface Deps {
  /** Every counter item stored under `pk` (all pages). */
  queryDay: (table: string, pk: string) => Promise<CounterItem[]>;
  getMetricData: (input: GetMetricDataCommandInput) => Promise<GetMetricDataCommandOutput>;
  now: () => number;
}

let doc: DynamoDBDocumentClient | undefined;
let cw: CloudWatchClient | undefined;

const defaultDeps: Deps = {
  async queryDay(table, pk) {
    doc ??= DynamoDBDocumentClient.from(new DynamoDBClient({}));
    const items: CounterItem[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const out = await doc.send(new QueryCommand({
        TableName: table,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': pk },
        ExclusiveStartKey: start,
      }));
      for (const it of out.Items ?? []) items.push({ sk: String(it.sk), n: Number(it.n ?? 0) });
      start = out.LastEvaluatedKey;
    } while (start);
    return items;
  },
  getMetricData(input) {
    cw ??= new CloudWatchClient({});
    return cw.send(new GetMetricDataCommand(input));
  },
  now: () => Date.now(),
};

let deps: Deps = defaultDeps;
/** Replaces the AWS clients and clock; for tests. Pass undefined to restore the defaults. */
export function setDeps(d: Partial<Deps> | undefined): void {
  deps = d ? { ...defaultDeps, ...d } : defaultDeps;
}

function param(event: APIGatewayProxyEventV2, name: string): string | undefined {
  const v = event.queryStringParameters?.[name];
  return v === undefined || v === '' ? undefined : v;
}

function bad(code: string, message: string, extra: Record<string, unknown> = {}): Result {
  return json(400, { error: code, message, ...extra });
}

// ------------------------------------------------------------ counters

const DAY_MS = 86_400_000;
export const MAX_DAYS = 366;
const TOP = 100;
const QUERY_CONCURRENCY = 32;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export type Bucket = 'day' | 'week' | 'month';

function parseDate(value: string | undefined, name: string): number {
  const t = value && DATE.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, 'invalid_' + name, `${name} must be a date, YYYY-MM-DD (UTC).`);
  }
  return t;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The first day (YYYY-MM-DD, UTC) of the bucket holding `day`: weeks are ISO weeks starting Monday. */
export function bucketStart(day: string, bucket: Bucket): string {
  if (bucket === 'day') return day;
  if (bucket === 'month') return `${day.slice(0, 7)}-01`;
  const t = Date.parse(`${day}T00:00:00Z`);
  const sinceMonday = (new Date(t).getUTCDay() + 6) % 7;
  return isoDay(t - sinceMonday * DAY_MS);
}

/** Runs `fn` over `items` with at most `limit` in flight. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

interface PageTotal { page: string; slug?: string; views: number; visits: number; signedInViews: number }
interface ApiTotal { route: string; total: number; '2xx': number; '3xx': number; '4xx': number; '5xx': number }

/** Sums daily counter items into buckets and window totals. Exported for tests. */
export function summarize(days: { day: string; items: CounterItem[] }[], bucket: Bucket) {
  const series = new Map<string, { views: number; visits: number; signedInViews: number }>();
  for (const { day } of days) {
    const b = bucketStart(day, bucket);
    if (!series.has(b)) series.set(b, { views: 0, visits: 0, signedInViews: 0 });
  }
  const pages = new Map<string, PageTotal>();
  const referrers = new Map<string, number>();
  const apiCalls = new Map<string, ApiTotal>();
  const events = new Map<string, number>();
  const page = (parts: string[]) => {
    const key = parts.join('#');
    let p = pages.get(key);
    if (!p) {
      p = { page: parts[0], ...(parts[1] ? { slug: parts[1] } : {}), views: 0, visits: 0, signedInViews: 0 };
      pages.set(key, p);
    }
    return p;
  };

  for (const { day, items } of days) {
    const s = series.get(bucketStart(day, bucket))!;
    for (const { sk, n } of items) {
      if (!Number.isFinite(n) || n <= 0) continue;
      const [kind, ...parts] = sk.split('#');
      switch (kind) {
        case 'view': s.views += n; page(parts).views += n; break;
        case 'visit': s.visits += n; page(parts).visits += n; break;
        case 'view-signed-in': s.signedInViews += n; page(parts).signedInViews += n; break;
        case 'ref': referrers.set(parts[0], (referrers.get(parts[0]) ?? 0) + n); break;
        case 'event': events.set(parts[0], (events.get(parts[0]) ?? 0) + n); break;
        case 'api': {
          const [route, cls] = parts;
          let a = apiCalls.get(route);
          if (!a) apiCalls.set(route, (a = { route, total: 0, '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 }));
          a.total += n;
          if (cls === '2xx' || cls === '3xx' || cls === '4xx' || cls === '5xx') a[cls] += n;
          break;
        }
        default: break; // a counter kind this reader does not know yet
      }
    }
  }

  const desc = <T>(key: (t: T) => number) => (a: T, b: T) => key(b) - key(a);
  const seriesList = [...series].sort(([a], [b]) => a.localeCompare(b)).map(([start, v]) => ({ start, ...v }));
  const totals = seriesList.reduce((t, b) => ({
    views: t.views + b.views, visits: t.visits + b.visits, signedInViews: t.signedInViews + b.signedInViews,
  }), { views: 0, visits: 0, signedInViews: 0 });
  return {
    series: seriesList,
    totals,
    topPages: [...pages.values()].sort(desc((p) => p.views)).slice(0, TOP),
    topReferrers: [...referrers].map(([host, visits]) => ({ host, visits })).sort(desc((r) => r.visits)).slice(0, TOP),
    api: [...apiCalls.values()].sort(desc((a) => a.total)),
    events: [...events].map(([name, count]) => ({ name, count })).sort(desc((e) => e.count)),
  };
}

async function counters(event: APIGatewayProxyEventV2): Promise<Result> {
  const from = parseDate(param(event, 'from'), 'from');
  const to = parseDate(param(event, 'to'), 'to');
  const bucket = param(event, 'bucket') ?? 'day';
  if (bucket !== 'day' && bucket !== 'week' && bucket !== 'month') {
    return bad('invalid_bucket', 'bucket must be day, week or month.');
  }
  if (from > to) return bad('invalid_window', 'from must not be after to.');
  const count = (to - from) / DAY_MS + 1;
  if (count > MAX_DAYS) return bad('invalid_window', `At most ${MAX_DAYS} days.`);

  const table = config.usageTable;
  const days = Array.from({ length: count }, (_, i) => isoDay(from + i * DAY_MS));
  const items = await pool(days, QUERY_CONCURRENCY, (day) => deps.queryDay(table, `DAY#${day}`));
  const summary = summarize(days.map((day, i) => ({ day, items: items[i] })), bucket);
  return json(200, { from: isoDay(from), to: isoDay(to), bucket, ...summary });
}

// ------------------------------------------------------------ Lambda metrics

/** The functions this reader may query: label → function name (FUNCTION_NAMES, plus itself). */
export function knownFunctions(): Map<string, string> {
  const known = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(process.env.FUNCTION_NAMES ?? '{}');
  } catch {
    parsed = {};
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [label, name] of Object.entries(parsed)) if (typeof name === 'string' && name) known.set(label, name);
  }
  const self = process.env.AWS_LAMBDA_FUNCTION_NAME;
  if (self) known.set('usage-read', self);
  return known;
}

const STATS = [
  { key: 'invocations', metric: 'Invocations', stat: 'Sum', count: true },
  { key: 'durationAvg', metric: 'Duration', stat: 'Average', count: false },
  { key: 'durationP50', metric: 'Duration', stat: 'p50', count: false },
  { key: 'durationMax', metric: 'Duration', stat: 'Maximum', count: false },
  { key: 'errors', metric: 'Errors', stat: 'Sum', count: true },
] as const;
type StatKey = (typeof STATS)[number]['key'];

function parseTime(value: string | undefined, name: string): number {
  const t = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(t)) throw new HttpError(400, 'invalid_' + name, `${name} must be an ISO 8601 time.`);
  return t;
}

async function lambda(event: APIGatewayProxyEventV2): Promise<Result> {
  const now = deps.now();
  const from = parseTime(param(event, 'from'), 'from');
  const to = parseTime(param(event, 'to'), 'to');
  const periodText = param(event, 'period') ?? '';
  const period = /^\d{1,6}$/.test(periodText) ? Number(periodText) : NaN;
  const check = checkWindow({ from, to, period, now });
  if (!check.ok) {
    return bad('invalid_window', check.refusals.map((r) => r.reason).join(' '), {
      refusals: check.refusals, smallestPeriod: check.smallestPeriod,
    });
  }

  const known = knownFunctions();
  const requested = (param(event, 'functions') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const labels = requested.length ? [...new Set(requested)] : [...known.keys()];
  const unknown = labels.filter((l) => !known.has(l));
  if (unknown.length) {
    return bad('invalid_functions', `Unknown function: ${unknown.join(', ')}. Known: ${[...known.keys()].join(', ')}.`);
  }
  if (!labels.length) return bad('invalid_functions', 'No functions are configured.');

  const window = alignWindow(from, to, period);
  const ids = new Map<string, { label: string; key: StatKey }>();
  const queries = labels.flatMap((label, i) => STATS.map((s) => {
    const id = `f${i}_${s.key.toLowerCase()}`;
    ids.set(id, { label, key: s.key });
    return {
      Id: id,
      ReturnData: true,
      MetricStat: {
        Metric: { Namespace: 'AWS/Lambda', MetricName: s.metric, Dimensions: [{ Name: 'FunctionName', Value: known.get(label)! }] },
        Period: period,
        Stat: s.stat,
      },
    };
  }));

  const stepMs = period * 1000;
  const points = (window.to - window.from) / stepMs;
  const series = new Map(labels.map((label) => [label, Object.fromEntries(
    STATS.map((s) => [s.key, new Array<number | null>(points).fill(s.count ? 0 : null)]),
  ) as Record<StatKey, (number | null)[]>]));

  let token: string | undefined;
  do {
    const out = await deps.getMetricData({
      StartTime: new Date(window.from),
      EndTime: new Date(window.to),
      ScanBy: 'TimestampAscending',
      MetricDataQueries: queries,
      NextToken: token,
    });
    for (const r of out.MetricDataResults ?? []) {
      const target = r.Id ? ids.get(r.Id) : undefined;
      if (!target) continue;
      const values = series.get(target.label)![target.key];
      (r.Timestamps ?? []).forEach((ts, j) => {
        const v = r.Values?.[j];
        const i = Math.round((new Date(ts).getTime() - window.from) / stepMs);
        if (v === undefined || !Number.isFinite(v) || i < 0 || i >= points) return;
        values[i] = v;
      });
    }
    token = out.NextToken;
  } while (token);

  return json(200, {
    from: new Date(window.from).toISOString(),
    to: new Date(window.to).toISOString(),
    period,
    timestamps: Array.from({ length: points }, (_, i) => new Date(window.from + i * stepMs).toISOString()),
    functions: labels.map((label) => ({ label, ...series.get(label)! })),
  });
}

export const routes: Routes = {
  'GET /api/usage/counters': { auth: 'authenticated', require: 'usage:read', handle: ({ event }) => counters(event) },
  'GET /api/usage/lambda': { auth: 'authenticated', require: 'usage:read', handle: ({ event }) => lambda(event) },
};

export const handler = api(routes, { require: 'usage:read' });
