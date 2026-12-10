// SPDX-License-Identifier: Apache-2.0
// The Usage tab's selections (kept in the URL query) and the pure transformations of API data.
import { checkWindow, label, PERIODS, type WindowCheck } from './metricWindow';

const HOUR = 3_600_000;
const DAY = 86_400_000;

// ------------------------------------------------------------ Lambda window

export const LAMBDA_PRESETS = [
  { id: '1h', label: 'Last 1 hour', ms: HOUR },
  { id: '3h', label: 'Last 3 hours', ms: 3 * HOUR },
  { id: '12h', label: 'Last 12 hours', ms: 12 * HOUR },
  { id: '24h', label: 'Last 24 hours', ms: 24 * HOUR },
  { id: '7d', label: 'Last 7 days', ms: 7 * DAY },
  { id: '30d', label: 'Last 30 days', ms: 30 * DAY },
] as const;

export interface LambdaSel {
  /** A preset id, or 'custom'. */
  win: string;
  /** Custom start and end, ISO 8601 UTC. */
  from: string;
  to: string;
  /** Bucket size in seconds. */
  period: number;
  /** One function's label, or '' for all. */
  fn: string;
}

export const DEFAULT_LAMBDA: LambdaSel = { win: '24h', from: '', to: '', period: 300, fn: '' };

/** The window in epoch ms; null while a custom window is incomplete or unreadable. */
export function lambdaRange(sel: LambdaSel, now: number): { from: number; to: number } | null {
  const preset = LAMBDA_PRESETS.find((p) => p.id === sel.win);
  if (preset) return { from: now - preset.ms, to: now };
  const from = Date.parse(sel.from);
  const to = Date.parse(sel.to);
  return Number.isFinite(from) && Number.isFinite(to) ? { from, to } : null;
}

/** For each bucket size: null when it can be used with this window, else why not (the tooltip). */
export function periodReasons(range: { from: number; to: number } | null, now: number): Map<number, string | null> {
  const out = new Map<number, string | null>();
  for (const period of PERIODS) {
    if (!range) {
      out.set(period, 'Choose a start and end first.');
      continue;
    }
    const check = checkWindow({ ...range, period, now });
    out.set(period, check.ok ? null : check.refusals.map((r) => r.reason).join(' '));
  }
  return out;
}

/**
 * The selection after the window changed: the bucket stays if it is still valid, otherwise it
 * becomes the smallest valid one, with a notice saying so.
 */
export function afterWindowChange(sel: LambdaSel, now: number): { sel: LambdaSel; notice: string | null; check: WindowCheck | null } {
  const range = lambdaRange(sel, now);
  if (!range) return { sel, notice: null, check: null };
  const check = checkWindow({ ...range, period: sel.period, now });
  if (check.ok) return { sel, notice: null, check };
  if (check.smallestPeriod === null) return { sel, notice: null, check };
  const reason = check.refusals.map((r) => r.reason).join(' ');
  return {
    sel: { ...sel, period: check.smallestPeriod },
    notice: `Bucket size changed from ${label(sel.period)} to ${label(check.smallestPeriod)}, the smallest that works for this window. ${reason}`,
    check,
  };
}

// ------------------------------------------------------------ counters window

export const COUNTER_PRESETS = [7, 30, 90, 365] as const;
export const COUNTER_BUCKETS = ['day', 'week', 'month'] as const;
export type CounterBucket = (typeof COUNTER_BUCKETS)[number];
export const MAX_COUNTER_DAYS = 366;

export interface CounterSel {
  /** '7' | '30' | '90' | '365' | 'custom' */
  win: string;
  /** Custom dates, YYYY-MM-DD (UTC). */
  from: string;
  to: string;
  bucket: CounterBucket;
}

export const DEFAULT_COUNTERS: CounterSel = { win: '30', from: '', to: '', bucket: 'day' };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The UTC dates to request, or why they cannot be. */
export function counterRange(sel: CounterSel, now: number): { from: string; to: string } | { error: string } {
  const days = Number(sel.win);
  if (COUNTER_PRESETS.includes(days as (typeof COUNTER_PRESETS)[number])) {
    return { from: isoDay(now - (days - 1) * DAY), to: isoDay(now) };
  }
  if (!DATE.test(sel.from) || !DATE.test(sel.to)) return { error: 'Choose a start and end date.' };
  const a = Date.parse(`${sel.from}T00:00:00Z`);
  const b = Date.parse(`${sel.to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { error: 'The dates are not valid.' };
  if (a > b) return { error: 'The start date must not be after the end date.' };
  if ((b - a) / DAY + 1 > MAX_COUNTER_DAYS) return { error: `At most ${MAX_COUNTER_DAYS} days.` };
  return { from: sel.from, to: sel.to };
}

// ------------------------------------------------------------ URL round trip

export interface UsageSel {
  counters: CounterSel;
  lambda: LambdaSel;
}

export const DEFAULT_SEL: UsageSel = { counters: DEFAULT_COUNTERS, lambda: DEFAULT_LAMBDA };

/** Writes only what differs from the defaults, so the plain tab has a plain URL. */
export function selToParams(sel: UsageSel): URLSearchParams {
  const p = new URLSearchParams();
  const c = sel.counters;
  const l = sel.lambda;
  if (c.win !== DEFAULT_COUNTERS.win) p.set('cw', c.win);
  if (c.win === 'custom') {
    p.set('cfrom', c.from);
    p.set('cto', c.to);
  }
  if (c.bucket !== DEFAULT_COUNTERS.bucket) p.set('cb', c.bucket);
  if (l.win !== DEFAULT_LAMBDA.win) p.set('lw', l.win);
  if (l.win === 'custom') {
    p.set('lfrom', l.from);
    p.set('lto', l.to);
  }
  if (l.period !== DEFAULT_LAMBDA.period) p.set('lp', String(l.period));
  if (l.fn) p.set('lf', l.fn);
  return p;
}

/** Reads selections from a query; anything unknown or malformed falls back to the default. */
export function paramsToSel(p: URLSearchParams): UsageSel {
  const cw = p.get('cw') ?? '';
  const cb = p.get('cb') ?? '';
  const lw = p.get('lw') ?? '';
  const lp = Number(p.get('lp'));
  const cwOk = cw === 'custom' || COUNTER_PRESETS.some((d) => String(d) === cw);
  const lwOk = lw === 'custom' || LAMBDA_PRESETS.some((w) => w.id === lw);
  const iso = (v: string | null) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : '');
  const day = (v: string | null) => (v && DATE.test(v) ? v : '');
  return {
    counters: {
      win: cwOk ? cw : DEFAULT_COUNTERS.win,
      from: day(p.get('cfrom')),
      to: day(p.get('cto')),
      bucket: (COUNTER_BUCKETS as readonly string[]).includes(cb) ? (cb as CounterBucket) : DEFAULT_COUNTERS.bucket,
    },
    lambda: {
      win: lwOk ? lw : DEFAULT_LAMBDA.win,
      from: iso(p.get('lfrom')),
      to: iso(p.get('lto')),
      period: (PERIODS as readonly number[]).includes(lp) ? lp : DEFAULT_LAMBDA.period,
      fn: p.get('lf') ?? '',
    },
  };
}

// ------------------------------------------------------------ data

export interface LambdaFunctionData {
  label: string;
  invocations: (number | null)[];
  errors: (number | null)[];
  durationAvg: (number | null)[];
  durationP50: (number | null)[];
  durationMax: (number | null)[];
}
export interface LambdaResponse {
  from: string;
  to: string;
  period: number;
  timestamps: string[];
  functions: LambdaFunctionData[];
}

/** Epoch seconds, which is what uPlot takes. */
export const toSeconds = (iso: string) => Date.parse(iso) / 1000;

/**
 * One function's series for the charts. Empty buckets: invocations and errors are 0 (a missing
 * value is no calls); durations stay null, which the chart draws as a gap, never as 0.
 */
export function lambdaSeries(res: LambdaResponse, f: LambdaFunctionData) {
  const zero = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const gap = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    time: res.timestamps.map(toSeconds),
    invocations: f.invocations.map(zero),
    errors: f.errors.map(zero),
    avg: f.durationAvg.map(gap),
    p50: f.durationP50.map(gap),
    max: f.durationMax.map(gap),
  };
}

export const totalInvocations = (f: LambdaFunctionData) => f.invocations.reduce<number>((s, v) => s + (v ?? 0), 0);

/** The browser's time zone, e.g. `Europe/Berlin`, for naming on the axis. */
export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';

/** A time as the reader sees it in `timeZone` (default: the browser's). */
export function formatTime(seconds: number, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(seconds * 1000));
}

/** `<input type="datetime-local">` value (browser time) for an instant, and back. */
export function toLocalInput(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t - new Date(t).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}
export function fromLocalInput(value: string): string {
  const t = Date.parse(value); // no zone in the text: read as browser time
  return Number.isFinite(t) ? new Date(t).toISOString() : '';
}

// ------------------------------------------------------------ counters data

export interface CounterResponse {
  from: string;
  to: string;
  bucket: string;
  series: { start: string; views: number; visits: number; signedInViews: number }[];
  totals: { views: number; visits: number; signedInViews: number };
  topPages: { page: string; slug?: string; views: number; visits: number; signedInViews: number }[];
  topReferrers: { host: string; visits: number }[];
  api: { route: string; total: number; '2xx': number; '3xx': number; '4xx': number; '5xx': number }[];
  events: { name: string; count: number }[];
}

export const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—');
export const sum = (list: number[]) => list.reduce((s, v) => s + v, 0);
