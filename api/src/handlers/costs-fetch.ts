// Platform costs fetch (docs/design/platform-costs.md §3): once a day (EventBridge, 07:00 UTC;
// also invoked by hand) reads the bill from Cost Explorer, the user pool's estimated user count
// and the month's visits, and stores a snapshot in CostsTable: the dated copy (400-day TTL),
// then LATEST. On any error nothing is written, and only error names and counts are logged:
// Cost Explorer and IAM error messages can quote the account ID and role ARN.
import { CognitoIdentityProviderClient, DescribeUserPoolCommand } from '@aws-sdk/client-cognito-identity-provider';
import {
  CostExplorerClient,
  GetCostAndUsageCommand,
  type GetCostAndUsageCommandInput,
  type GetCostAndUsageCommandOutput,
} from '@aws-sdk/client-cost-explorer';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { config } from '../lib/config.ts';
import {
  buildSnapshot,
  dayRange,
  type CostPage,
  isoDay,
  LATEST_SK,
  parseSnapshot,
  periods,
  type Snapshot,
  SNAPSHOT_PK,
  SNAPSHOT_TTL_DAYS,
} from '../lib/costs.ts';

// ------------------------------------------------------------ dependencies (stubbed in tests)

export interface FetchDeps {
  getCostAndUsage: (input: GetCostAndUsageCommandInput) => Promise<GetCostAndUsageCommandOutput>;
  /** The user pool's EstimatedNumberOfUsers. */
  estimatedUsers: () => Promise<number | null>;
  /** Visits counted on one day (UsageTable `DAY#<day>`, `visit#*` counters). */
  visitsOn: (day: string) => Promise<number>;
  getItem: (sk: string) => Promise<Record<string, unknown> | undefined>;
  putItem: (item: Record<string, unknown>) => Promise<void>;
  now: () => number;
}

let doc: DynamoDBDocumentClient | undefined;
let ce: CostExplorerClient | undefined;
let cognito: CognitoIdentityProviderClient | undefined;
const ddb = () => (doc ??= DynamoDBDocumentClient.from(new DynamoDBClient({})));

const defaultDeps: FetchDeps = {
  getCostAndUsage(input) {
    // Cost Explorer has one endpoint, in us-east-1, whatever region the function runs in.
    ce ??= new CostExplorerClient({ region: 'us-east-1' });
    return ce.send(new GetCostAndUsageCommand(input));
  },
  async estimatedUsers() {
    cognito ??= new CognitoIdentityProviderClient({});
    const out = await cognito.send(new DescribeUserPoolCommand({ UserPoolId: config.userPoolId }));
    const n = out.UserPool?.EstimatedNumberOfUsers;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  },
  async visitsOn(day) {
    let total = 0;
    let start: Record<string, unknown> | undefined;
    do {
      const out = await ddb().send(new QueryCommand({
        TableName: config.usageTable,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :visit)',
        ExpressionAttributeValues: { ':pk': `DAY#${day}`, ':visit': 'visit#' },
        ProjectionExpression: 'n',
        ExclusiveStartKey: start,
      }));
      for (const it of out.Items ?? []) {
        const n = Number(it.n ?? 0);
        if (Number.isFinite(n) && n > 0) total += n;
      }
      start = out.LastEvaluatedKey;
    } while (start);
    return total;
  },
  async getItem(sk) {
    const out = await ddb().send(new GetCommand({ TableName: config.costsTable, Key: { pk: SNAPSHOT_PK, sk } }));
    return out.Item;
  },
  async putItem(item) {
    await ddb().send(new PutCommand({ TableName: config.costsTable, Item: item }));
  },
  now: () => Date.now(),
};

// ------------------------------------------------------------ fetch

const QUERY_CONCURRENCY = 16;
const MAX_PAGES = 50;

/** Every page of one Cost Explorer query, following NextPageToken. */
export async function allPages(deps: FetchDeps, input: GetCostAndUsageCommandInput): Promise<CostPage[]> {
  const pages: CostPage[] = [];
  let token: string | undefined;
  do {
    const out = await deps.getCostAndUsage({ ...input, NextPageToken: token });
    // Keep only what the mapping reads.
    pages.push({ ResultsByTime: out.ResultsByTime });
    token = out.NextPageToken;
    if (pages.length >= MAX_PAGES && token) throw Object.assign(new Error('too many pages'), { name: 'TooManyPages' });
  } while (token);
  return pages;
}

/** The three queries of §3, in UnblendedCost (USD). */
export function queries(now: number): { servicesMonthly: GetCostAndUsageCommandInput; recordTypesMonthly: GetCostAndUsageCommandInput; servicesDaily?: GetCostAndUsageCommandInput } {
  const p = periods(now);
  const usageOnly = { Dimensions: { Key: 'RECORD_TYPE' as const, Values: ['Usage'] } };
  const metrics = ['UnblendedCost'];
  return {
    servicesMonthly: {
      TimePeriod: p.monthly, Granularity: 'MONTHLY', Metrics: metrics,
      GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }], Filter: usageOnly,
    },
    recordTypesMonthly: {
      TimePeriod: p.monthly, Granularity: 'MONTHLY', Metrics: metrics,
      GroupBy: [{ Type: 'DIMENSION', Key: 'RECORD_TYPE' }],
    },
    ...(p.daily ? {
      servicesDaily: {
        TimePeriod: p.daily, Granularity: 'DAILY', Metrics: metrics,
        GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }], Filter: usageOnly,
      } satisfies GetCostAndUsageCommandInput,
    } : {}),
  };
}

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

/** Visits per month (YYYY-MM) for the 13 months, from the first day of the oldest through today. */
async function monthlyVisits(deps: FetchDeps, now: number): Promise<Map<string, number>> {
  const p = periods(now);
  const days = dayRange(`${p.months[0]}-01`, isoDay(now + 86_400_000));
  const counts = await pool(days, QUERY_CONCURRENCY, (day) => deps.visitsOn(day));
  const visits = new Map<string, number>(p.months.map((m) => [m, 0]));
  days.forEach((day, i) => visits.set(day.slice(0, 7), (visits.get(day.slice(0, 7)) ?? 0) + counts[i]));
  return visits;
}

export interface FetchResult {
  ok: boolean;
  months?: number;
  services?: number;
  days?: number;
  /** Error name only. */
  error?: string;
}

/** Fetches and stores one snapshot. Writes nothing unless every read succeeded. */
export async function fetchCosts(deps: FetchDeps): Promise<FetchResult> {
  const now = deps.now();
  let snapshot: Snapshot;
  try {
    const q = queries(now);
    const [servicesMonthly, recordTypesMonthly, servicesDaily, users, visits, previous] = await Promise.all([
      allPages(deps, q.servicesMonthly),
      allPages(deps, q.recordTypesMonthly),
      q.servicesDaily ? allPages(deps, q.servicesDaily) : Promise.resolve([]),
      deps.estimatedUsers(),
      monthlyVisits(deps, now),
      deps.getItem(LATEST_SK),
    ]);
    snapshot = buildSnapshot({
      now, servicesMonthly, recordTypesMonthly, servicesDaily, users, visits, previous: parseSnapshot(previous),
    });
    const ttl = Math.floor(now / 1000) + SNAPSHOT_TTL_DAYS * 86_400;
    await deps.putItem({ pk: SNAPSHOT_PK, sk: isoDay(now), ...snapshot, expiresAt: ttl });
    await deps.putItem({ pk: SNAPSHOT_PK, sk: LATEST_SK, ...snapshot });
  } catch (err) {
    const name = err instanceof Error ? err.name : 'unknown';
    // The name only: messages can quote the account ID or the role's ARN.
    console.error(JSON.stringify({ event: 'costs-fetch-failed', error: name }));
    return { ok: false, error: name };
  }
  const counts = {
    months: snapshot.months.length,
    services: new Set(snapshot.months.flatMap((m) => m.services.map((s) => s.name))).size,
    days: snapshot.daily.length,
  };
  console.log(JSON.stringify({ event: 'costs-fetched', estimated: snapshot.estimated, ...counts }));
  return { ok: true, ...counts };
}

/** Invoked by the schedule or by hand; the event's content is ignored. */
export function createHandler(deps: () => FetchDeps) {
  return async (): Promise<FetchResult> => {
    const result = await fetchCosts(deps());
    // Fail the invocation (so it shows in the function's Errors metric) without an error
    // message that could carry anything account-specific.
    if (!result.ok) throw Object.assign(new Error(`costs fetch failed: ${result.error}`), { name: 'CostsFetchFailed', stack: undefined });
    return result;
  };
}

export const handler = createHandler(() => defaultDeps);
