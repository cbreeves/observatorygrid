// Platform costs (docs/design/platform-costs.md §3, §5): the snapshot CostsFetchFunction stores
// and the shape GET /api/costs returns. No I/O here; the handlers do that.
//
// The mapping keeps only service names, record types, amounts, dates, the Estimated flag and
// user and visit counts. Everything else Cost Explorer returns (DimensionValueAttributes with
// the account ID, usage types, ARNs, resource IDs, ...) is dropped by construction: nothing is
// copied from a response except those fields.
import type { GetCostAndUsageCommandOutput } from '@aws-sdk/client-cost-explorer';

/** One Cost Explorer response page, as far as the mapping reads it. */
export type CostPage = Pick<GetCostAndUsageCommandOutput, 'ResultsByTime'>;

export interface Amount {
  name: string;
  amount: number;
}

export interface SnapshotMonth {
  /** YYYY-MM (UTC). */
  month: string;
  estimated: boolean;
  /** Usage cost (RECORD_TYPE = Usage) by service, largest first. */
  services: Amount[];
  /** Every record type (Usage, Credit, Refund, Tax, ...), largest first; their sum is the net billed. */
  recordTypes: Amount[];
  /** Registered users recorded for the month (the user pool's estimate at fetch time); null if never recorded. */
  users: number | null;
  /** Visits counted for the month (UsageTable); null if not available. */
  visits: number | null;
}

export interface SnapshotDay {
  /** YYYY-MM-DD (UTC). */
  day: string;
  services: Amount[];
}

export interface Snapshot {
  version: 1;
  fetchedAt: string;
  /** True when any figure is still an estimate (Cost Explorer's Estimated flag). */
  estimated: boolean;
  currency: string;
  /** Oldest first: 12 full months and this month. */
  months: SnapshotMonth[];
  /** This month, day by day, oldest first. */
  daily: SnapshotDay[];
}

export const SNAPSHOT_PK = 'SNAPSHOT';
export const LATEST_SK = 'LATEST';
export const SNAPSHOT_TTL_DAYS = 400;
export const HISTORY_MONTHS = 12;
/** Services below this share of a month's usage total are grouped as Other (§3). */
export const OTHER_SHARE = 0.01;
export const OTHER = 'Other';
/** Stands in for a group key that is not a plain service or record type name. */
export const UNNAMED = 'Unnamed';

// ------------------------------------------------------------ dates

const DAY_MS = 86_400_000;
export const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** First day (YYYY-MM-DD) of the month `offset` months from the one holding `t`. */
export function monthStart(t: number, offset = 0): string {
  const d = new Date(t);
  return isoDay(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
}

/** The Cost Explorer periods for a fetch at `now` (§3). End dates are exclusive. */
export function periods(now: number) {
  const today = isoDay(now);
  const thisMonth = monthStart(now);
  return {
    /** The 13 months, oldest first, as YYYY-MM. */
    months: Array.from({ length: HISTORY_MONTHS + 1 }, (_, i) => monthStart(now, i - HISTORY_MONTHS).slice(0, 7)),
    // Through yesterday: today's figures are only partial.
    monthly: { Start: monthStart(now, -HISTORY_MONTHS), End: today },
    // Undefined on the 1st, when this month has no complete day yet.
    daily: thisMonth < today ? { Start: thisMonth, End: today } : undefined,
    /** The days of this month before today. */
    days: dayRange(thisMonth, today),
  };
}

/** Days from `start` (inclusive) to `end` (exclusive), YYYY-MM-DD. */
export function dayRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); isoDay(t) < end; t += DAY_MS) out.push(isoDay(t));
  return out;
}

// ------------------------------------------------------------ mapping (fetch)

// Service names and record types are plain words ("Amazon DynamoDB", "AWS Lambda", "Tax").
// Anything else (an ARN, an ID, a long digit run such as an account ID) is not kept as given.
const NAME = /^[A-Za-z][A-Za-z0-9 .,&()/+'-]{0,99}$/;
const LONG_DIGITS = /\d{6,}/;

export function safeName(key: unknown): string {
  return typeof key === 'string' && NAME.test(key) && !LONG_DIGITS.test(key) && !/arn:/i.test(key) ? key : UNNAMED;
}

const round = (n: number, places = 6) => Math.round(n * 10 ** places) / 10 ** places;

interface Grouped {
  /** Period start (YYYY-MM-DD) -> group name -> amount. */
  amounts: Map<string, Map<string, number>>;
  /** Period starts Cost Explorer marked as estimated. */
  estimated: Set<string>;
  currency: string | undefined;
}

/** Sums the groups of every page by period start and (sanitized) group key. */
export function groupPages(pages: CostPage[], metric = 'UnblendedCost'): Grouped {
  const amounts = new Map<string, Map<string, number>>();
  const estimated = new Set<string>();
  let currency: string | undefined;
  for (const page of pages) {
    for (const r of page.ResultsByTime ?? []) {
      const start = r.TimePeriod?.Start;
      if (typeof start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(start)) continue;
      let byName = amounts.get(start);
      if (!byName) amounts.set(start, (byName = new Map()));
      if (r.Estimated) estimated.add(start);
      for (const g of r.Groups ?? []) {
        const m = g.Metrics?.[metric];
        const amount = Number(m?.Amount);
        if (!Number.isFinite(amount)) continue;
        if (currency === undefined && typeof m?.Unit === 'string' && /^[A-Z]{3}$/.test(m.Unit)) currency = m.Unit;
        const name = safeName(g.Keys?.[0]);
        byName.set(name, (byName.get(name) ?? 0) + amount);
      }
    }
  }
  return { amounts, estimated, currency };
}

function amountList(byName: Map<string, number> | undefined): Amount[] {
  return [...(byName ?? [])]
    .map(([name, amount]) => ({ name, amount: round(amount) }))
    .filter((a) => a.amount !== 0)
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

export interface FetchedData {
  now: number;
  /** The three Cost Explorer queries of §3 (all pages of each). */
  servicesMonthly: CostPage[];
  recordTypesMonthly: CostPage[];
  servicesDaily: CostPage[];
  /** The user pool's EstimatedNumberOfUsers now. */
  users: number | null;
  /** Visits per month (YYYY-MM). */
  visits: Map<string, number>;
  /** The snapshot this one replaces: past months keep the user counts recorded then. */
  previous?: Snapshot;
}

/** Builds the snapshot from the fetched data, keeping only the fields listed in §3. */
export function buildSnapshot(d: FetchedData): Snapshot {
  const p = periods(d.now);
  const services = groupPages(d.servicesMonthly);
  const recordTypes = groupPages(d.recordTypesMonthly);
  const daily = groupPages(d.servicesDaily);
  const thisMonth = p.months[p.months.length - 1];
  const previousUsers = new Map((d.previous?.months ?? []).map((m) => [m.month, m.users]));

  const months: SnapshotMonth[] = p.months.map((month) => {
    const start = `${month}-01`;
    const recorded = previousUsers.get(month);
    return {
      month,
      estimated: services.estimated.has(start) || recordTypes.estimated.has(start),
      services: amountList(services.amounts.get(start)),
      recordTypes: amountList(recordTypes.amounts.get(start)),
      users: month === thisMonth ? d.users : typeof recorded === 'number' ? recorded : null,
      visits: d.visits.get(month) ?? null,
    };
  });
  const days: SnapshotDay[] = p.days.map((day) => ({ day, services: amountList(daily.amounts.get(day)) }));
  return {
    version: 1,
    fetchedAt: new Date(d.now).toISOString(),
    estimated: months.some((m) => m.estimated) || daily.estimated.size > 0,
    currency: services.currency ?? recordTypes.currency ?? daily.currency ?? 'USD',
    months,
    daily: days,
  };
}

/** Reads a stored snapshot back; undefined if it is not one. */
export function parseSnapshot(item: Record<string, unknown> | undefined): Snapshot | undefined {
  if (!item || item.version !== 1 || typeof item.fetchedAt !== 'string' || !Array.isArray(item.months) || !Array.isArray(item.daily)) {
    return undefined;
  }
  return item as unknown as Snapshot;
}

// ------------------------------------------------------------ shaping (GET /api/costs)

export interface ServiceLine {
  service: string;
  amount: number;
  /** Fraction of the month's usage total, 0..1. */
  share: number;
  /** For Other: how many services it groups. */
  count?: number;
}

export interface MonthView {
  month: string;
  estimated: boolean;
  /** Usage by service, largest first, services under 1 % grouped as Other (last). */
  services: ServiceLine[];
  usage: number;
  /** The other record types (credits, refunds, tax, support, ...), in that order. */
  adjustments: Amount[];
  net: number;
  users: number | null;
  visits: number | null;
  /** Net divided by registered users; null without users. */
  perUser: number | null;
  /** Net per 1,000 visits; null without visits. */
  perThousandVisits: number | null;
}

export interface CostsView {
  fetchedAt: string;
  estimated: boolean;
  currency: string;
  lastMonth: MonthView | null;
  thisMonth: MonthView | null;
  /** This month by day, with the same Other grouping as thisMonth. */
  daily: { day: string; services: { service: string; amount: number }[] }[];
  /** The 12 full months and this month, oldest first. */
  months: MonthView[];
}

const ADJUSTMENT_ORDER = ['Credit', 'Refund', 'Tax', 'Support'];
const USAGE = 'Usage';

/** Services at or above OTHER_SHARE of `total` keep their name; the rest become Other. */
export function groupOther(services: Amount[]): { lines: ServiceLine[]; kept: Set<string> } {
  const total = services.reduce((s, a) => s + a.amount, 0);
  if (!(total > 0)) return { lines: services.map((a) => ({ service: a.name, amount: a.amount, share: 0 })), kept: new Set(services.map((a) => a.name)) };
  const lines: ServiceLine[] = [];
  const kept = new Set<string>();
  let other = 0;
  let count = 0;
  for (const a of services) {
    if (a.amount / total >= OTHER_SHARE && a.name !== OTHER) {
      lines.push({ service: a.name, amount: a.amount, share: round(a.amount / total, 4) });
      kept.add(a.name);
    } else {
      other += a.amount;
      count += 1;
    }
  }
  lines.sort((x, y) => y.amount - x.amount || x.service.localeCompare(y.service));
  if (count) lines.push({ service: OTHER, amount: round(other), share: round(other / total, 4), count });
  return { lines, kept };
}

/** Net / users and net per 1,000 visits; null when there is nothing to divide by. */
export function perHead(net: number, users: number | null, visits: number | null) {
  return {
    perUser: users && users > 0 ? round(net / users) : null,
    perThousandVisits: visits && visits > 0 ? round((net / visits) * 1000) : null,
  };
}

export function monthView(m: SnapshotMonth): MonthView {
  const usage = round(m.services.reduce((s, a) => s + a.amount, 0));
  const net = round(m.recordTypes.reduce((s, a) => s + a.amount, 0));
  const rank = (name: string) => {
    const i = ADJUSTMENT_ORDER.indexOf(name);
    return i < 0 ? ADJUSTMENT_ORDER.length : i;
  };
  const adjustments = m.recordTypes
    .filter((r) => r.name !== USAGE)
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
  return {
    month: m.month,
    estimated: m.estimated,
    services: groupOther(m.services).lines,
    usage,
    adjustments,
    net,
    users: m.users,
    visits: m.visits,
    ...perHead(net, m.users, m.visits),
  };
}

/** The response of GET /api/costs for a stored snapshot (§5). */
export function costsView(s: Snapshot): CostsView {
  const months = s.months.map(monthView);
  const current = s.months[s.months.length - 1];
  const kept = current ? groupOther(current.services).kept : new Set<string>();
  const daily = s.daily.map(({ day, services }) => {
    const out = new Map<string, number>();
    for (const a of services) {
      const name = kept.has(a.name) ? a.name : OTHER;
      out.set(name, (out.get(name) ?? 0) + a.amount);
    }
    return {
      day,
      services: [...out].map(([service, amount]) => ({ service, amount: round(amount) }))
        .sort((a, b) => (a.service === OTHER ? 1 : b.service === OTHER ? -1 : b.amount - a.amount || a.service.localeCompare(b.service))),
    };
  });
  return {
    fetchedAt: s.fetchedAt,
    estimated: s.estimated,
    currency: s.currency,
    lastMonth: months.length >= 2 ? months[months.length - 2] : null,
    thisMonth: months.length >= 1 ? months[months.length - 1] : null,
    daily,
    months,
  };
}
