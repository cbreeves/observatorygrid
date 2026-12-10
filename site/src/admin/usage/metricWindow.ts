// SPDX-License-Identifier: Apache-2.0
// A copy of api/src/lib/metric-window.ts (docs/design/usage-counting.md §4.1): which CloudWatch window
// and bucket size the API accepts. Keep the two in step; usage.test.ts checks them against each other.
//
// Rules:
// - the period is one of PERIODS (Lambda publishes at 1-minute resolution, nothing finer);
// - `from` < `to`, and `to` is no further in the future than one period;
// - CloudWatch keeps 1-minute data for 15 days, 5-minute data for 63 days and 1-hour data
//   for 455 days: a window that starts further back needs at least that period, and one
//   that starts more than 455 days back is refused;
// - at most MAX_POINTS buckets per series, counted over the window aligned to the period
//   (`from` rounded down, `to` rounded up), which is what the API requests.

export const PERIODS = [60, 300, 900, 1800, 3600, 21600, 86400] as const;
export const MAX_POINTS = 1440;
const DAY_MS = 86_400_000;
/** Window-start age (days) at or above which a minimum period applies. */
const RETENTION: readonly { ageDays: number; minPeriod: number }[] = [
  { ageDays: 63, minPeriod: 3600 },
  { ageDays: 15, minPeriod: 300 },
];
export const MAX_AGE_DAYS = 455;

export type RefusalRule = 'period' | 'order' | 'future' | 'retention' | 'too_old' | 'points';
export interface Refusal {
  rule: RefusalRule;
  reason: string;
}
export interface WindowCheck {
  ok: boolean;
  refusals: Refusal[];
  /** The smallest period that would make this window valid; null if none would. */
  smallestPeriod: number | null;
}

/** All times are milliseconds since the epoch; `period` is in seconds. */
export interface WindowInput {
  from: number;
  to: number;
  period: number;
  now: number;
}

/** The window rounded out to whole periods (UTC; every period divides a day). */
export function alignWindow(from: number, to: number, period: number): { from: number; to: number } {
  const p = period * 1000;
  return { from: Math.floor(from / p) * p, to: Math.ceil(to / p) * p };
}

/** The minimum period for a window starting at `from`, or null if it starts too far back. */
export function minPeriodForStart(from: number, now: number): number | null {
  const ageDays = (now - from) / DAY_MS;
  if (ageDays > MAX_AGE_DAYS) return null;
  return RETENTION.find((r) => ageDays >= r.ageDays)?.minPeriod ?? 60;
}

export function label(period: number): string {
  if (period % 86400 === 0) return period === 86400 ? '1 day' : `${period / 86400} days`;
  if (period % 3600 === 0) return period === 3600 ? '1 hour' : `${period / 3600} hours`;
  return `${period / 60} min`;
}

function refusals({ from, to, period, now }: WindowInput): Refusal[] {
  const out: Refusal[] = [];
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    return [{ rule: 'order', reason: 'The start and end must be valid times.' }];
  }
  if (!(PERIODS as readonly number[]).includes(period)) {
    out.push({ rule: 'period', reason: `The bucket size must be one of ${PERIODS.map(label).join(', ')}.` });
  }
  if (from >= to) out.push({ rule: 'order', reason: 'The start must be before the end.' });
  if (out.some((r) => r.rule === 'period')) return out;
  if (to > now + period * 1000) {
    out.push({ rule: 'future', reason: `The end is more than one bucket (${label(period)}) in the future.` });
  }
  const min = minPeriodForStart(from, now);
  if (min === null) {
    out.push({ rule: 'too_old', reason: `CloudWatch keeps Lambda metrics for ${MAX_AGE_DAYS} days; the start is further back.` });
  } else if (period < min) {
    const days = RETENTION.find((r) => r.minPeriod === min)!.ageDays;
    out.push({
      rule: 'retention',
      reason: `A window that starts ${days} or more days ago needs buckets of at least ${label(min)}: CloudWatch keeps ${label(period)} data for less than that.`,
    });
  }
  if (from < to) {
    const aligned = alignWindow(from, to, period);
    const points = (aligned.to - aligned.from) / (period * 1000);
    if (points > MAX_POINTS) {
      out.push({ rule: 'points', reason: `That is ${points} buckets; at most ${MAX_POINTS} are allowed. Choose a larger bucket or a shorter window.` });
    }
  }
  return out;
}

/** Checks a window and period; lists every rule it breaks and the smallest period that works. */
export function checkWindow(input: WindowInput): WindowCheck {
  const found = refusals(input);
  const smallestPeriod = PERIODS.find((p) => refusals({ ...input, period: p }).length === 0) ?? null;
  return { ok: found.length === 0, refusals: found, smallestPeriod };
}
