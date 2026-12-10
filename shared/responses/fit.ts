// SPDX-License-Identifier: Apache-2.0
// The request-fit report and the header-consistency checks of an analyzed response (docs/design/frame-analysis.md
// §3.3 last bullet, §3.5; T-100). Computed by the API once the analysis has finished (handlers/analysis-ready.ts),
// from the response's analysis rows, the request and the response's night, and stored on the response; both parties
// see it on GET /api/responses/{id}.
//
// Decision 1: header values (DATE-OBS, EXPTIME, FILTER) are hints. The report names them so ("from the headers"), and
// the consistency checks only compare them with each other and with the measurements; they never become results.
//
// **Usable frames** are the analyzed science frames without a quality flag (§3.3: clouds, trail, elongated, drift,
// focus, duplicate); flagged frames are excluded and counted. Stacked lights count as frames of their target but
// not towards integration or coverage (their EXPTIME is often the total, and their time a single instant).
//
// **Targets:** a science group's target (its first part) is the request's target of the same name (compared without
// case, spaces and `_ - .`, as the analyze task's solver hints do); with one target, every group is that target.
//
// **Coverage** of a period (the response's window, the windows its night overlaps, or its night for campaign and
// asap requests): usable frames of a target, each from its DATE-OBS for its EXPTIME (a video for its duration), are
// joined into continuous stretches unless the gap between two exceeds GAP_MIN_SECONDS or the median spacing of the
// frames' starts, whichever is longer. The basis is the time the target is observable in the period under the
// request's constraints, from the response's site region (rounded to 1°: minutes of difference at most), or the
// window itself when the region is unknown or the target isn't observable. Windows and asap: COVERAGE_PASS of the
// basis passes. Campaign nights: the request's own rule (minMinutesPerNight of usable frames, or any usable frame).
//
// **Thresholds** are the request's requirements that the frames can show: filters, mono, imageScale and fovMin
// (from the plate solutions), limitingMag (not measured yet: always unknown), maxExposure (from the headers),
// timing, frameRate and video (from the video files' timestamps). The others (aperture, site, automation, the
// observer's profile) are equipment facts, decided by the matching checklist. The request model has no FWHM or
// SNR thresholds, so the report gives the measured medians per target and filter without a verdict.
import type { Outcome, RequestFilter, RequirementValue, ScienceRequest, Strength, Target } from '../requests/types.ts';
import { formatMinutes, observableRuns } from '../requests/visibility.ts';
import { filterKindsOf, nightPeriod, parseDateObs } from './checks.ts';
import { QUALITY_FLAGS, type AnalysisRow, type QualityFlag } from './analysis.ts';
import type { ResponseNight } from './model.ts';

export const FIT_REPORT_VERSION = 1;

/** Stretches of frames further apart than this (or than the median spacing of their starts, if longer) are gaps. */
export const GAP_MIN_SECONDS = 120;
/** Windows and asap nights: this share of the observable time covered by usable frames passes. */
export const COVERAGE_PASS = 0.9;
/** Exposures and dark levels: allowed slack before frames are called inconsistent. */
export const OVERLAP_TOLERANCE_SECONDS = 0.5;
export const DARK_LEVEL_TOLERANCE_ADU = 2;
/** Dark levels: also allow this fraction of the frames' noise. */
export const DARK_LEVEL_TOLERANCE_NOISE = 0.2;
/** Sensor temperatures within this are compared as one (as the completeness check does). */
export const TEMPERATURE_TOLERANCE_C = 2;
/** Caps that keep the report small (it is stored on the response item). */
export const MAX_REFS = 20;
export const MAX_GAPS = 20;
export const MAX_PERIODS = 50;
export const MAX_INTEGRATION = 100;
export const MAX_COVERAGE = 200;

export const FIT_CHECK_KEYS = [
  'frames', 'target-in-field', 'night', 'start', 'coverage', 'continuous', 'cadence',
  'filters', 'mono', 'imageScale', 'fovMin', 'limitingMag', 'maxExposure', 'timing', 'frameRate', 'video',
] as const;
export type FitCheckKey = (typeof FIT_CHECK_KEYS)[number];

export const CONSISTENCY_CODES = [
  'dark-signal', // a longer dark (or a dark against the bias) is darker than a shorter one
  'time-outside-night', // a light's capture time is outside the response's night or window
  'time-order', // numbered files whose capture times go backwards
  'time-overlap', // a frame starts before the previous one's exposure ends
  'video-time-order', // a video's frame times are not in order
  'filter-group', // the FILTER header and the group name different filters
  'image-type', // IMAGETYP names another type than the one used (row flag image-type-mismatch)
  'header-wcs', // the header's WCS disagrees with our plate solution (row flag header-wcs-mismatch)
] as const;
export type ConsistencyCode = (typeof CONSISTENCY_CODES)[number];

export interface FitCheck {
  key: FitCheckKey;
  /** The request target it is about (its name in the request); null for the whole response. */
  target: string | null;
  /** The request window it is about (0-based); null otherwise. */
  window: number | null;
  /** The requirement's strength; null for checks of the request's targets and time, which always count. */
  strength: Strength | null;
  outcome: Outcome;
  /** A short sentence, in the matching checklist's style ("Needs …; this response …"). */
  reason: string;
}

export interface FitIntegration {
  /** The request target's name, else the group's target as uploaded; null without a group. */
  target: string | null;
  /** The target is one of the request's. */
  requested: boolean;
  /** The FILTER header hint, else the group's second part. */
  filter: string | null;
  /** Against the request's filters requirement; null without one, or when the filter isn't recognized. */
  filterRequested: boolean | null;
  frames: number;
  usableFrames: number;
  excludedFrames: number;
  stackedFrames: number;
  /** Sum of the usable single frames' EXPTIME header hints; null when none has one. */
  integrationSecondsFromHeader: number | null;
  /** Usable single frames whose headers give no exposure (not in the sum). */
  framesWithoutExposure: number;
  medianFwhmArcsec: number | null;
  medianSnr: number | null;
}

export interface FitGap {
  startUtc: string;
  endUtc: string;
  minutes: number;
}

export interface FitCoverage {
  target: string;
  /** The request window (windows mode), or null for the night (campaign, asap). */
  window: number | null;
  startUtc: string;
  endUtc: string;
  /** What the share is of: the target's observable time in the period, or the period itself. */
  basis: 'observable' | 'period';
  basisMinutes: number;
  coveredMinutes: number;
  /** coveredMinutes ÷ basisMinutes; null when there is no basis (a night without the site region). */
  share: number | null;
  longestContinuousMinutes: number;
  frames: number;
  gaps: FitGap[];
  /** More gaps than MAX_GAPS: only the longest are listed. */
  gapsTruncated: boolean;
}

/** A frame a finding is about: the row's file, zip entry and part (HDU or plane), and its name for display. */
export interface FrameRef {
  fileId: string;
  entry: string | null;
  part: string | null;
  name: string;
}

export interface ConsistencyFinding {
  code: ConsistencyCode;
  message: string;
  /** Frames concerned; `frames` lists at most MAX_REFS of them. */
  count: number;
  frames: FrameRef[];
}

export interface AnalysisReport {
  version: typeof FIT_REPORT_VERSION;
  /** ISO instant. */
  computedAt: string;
  /** fail when a check that counts (hard, or the request's targets and time) fails; unknown when one is unknown. */
  outcome: Outcome;
  checks: FitCheck[];
  integration: FitIntegration[];
  coverage: FitCoverage[];
  excluded: { frames: number; byFlag: Record<QualityFlag, number> };
  consistency: ConsistencyFinding[];
}

export interface FitContext {
  request: Pick<ScienceRequest, 'targets' | 'time' | 'constraints' | 'requirements' | 'publishedAt'>;
  night: ResponseNight;
  /** The response's site region (rounded to 1°); without it, observable time isn't computed. */
  siteRegion?: { lat: number; lon: number };
  /** ms; the report's timestamp. */
  now: number;
}

// ------------------------------------------------------------ helpers

const HOUR_MS = 3_600_000;
const n = (x: number, digits = 2) => String(Math.round(x * 10 ** digits) / 10 ** digits);
const pct = (x: number) => `${Math.round(x * 100)} %`;
const fmtUtc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const iso = (ms: number) => new Date(ms).toISOString();
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const list = (xs: string[], word: 'or' | 'and') => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs[xs.length - 1]}`);
const FILTER_LABEL = (f: RequestFilter) => (f === 'clear' ? 'clear (no filter)' : f.startsWith('johnson-') ? `Johnson ${f.slice(8)}` : f.startsWith('sloan-') ? `Sloan ${f.slice(6)}′` : f);
const TIMING_LABEL: Record<string, string> = { 'pc-ntp': 'PC clock with NTP', 'pc-gps-pps': 'GPS PPS timing', 'gps-frames': 'GPS-timestamped frames' };

/** Target names compared as the analyze task's solver hints are (analysis/frame_analysis/task.py `_norm`). */
export const normName = (s: string) => s.replace(/[\s_\-.]+/g, '').toLowerCase();

function median(values: readonly (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

function splitGroup(group: string | null): [string | null, string | null] {
  if (!group) return [null, null];
  const i = group.indexOf('/');
  const t = (i < 0 ? group : group.slice(0, i)).trim();
  const f = i < 0 ? '' : group.slice(i + 1).trim();
  return [t || null, f || null];
}

/** The FILTER hint, else the group's second part (as the summary groups do). */
const filterOf = (r: AnalysisRow) => r.headerHints?.filter || splitGroup(r.group)[1];
const timeOf = (r: AnalysisRow): number | undefined => (r.headerHints?.dateObs ? parseDateObs(r.headerHints.dateObs) : undefined);
const exposureOf = (r: AnalysisRow): number | null => r.headerHints?.exposureSeconds ?? null;
/** How long a frame took: a video's span of timestamps, else its EXPTIME hint. */
const durationOf = (r: AnalysisRow): number | null => (r.video ? r.video.durationSeconds : exposureOf(r));
const hasQualityFlag = (r: AnalysisRow) => r.flags.some((f) => (QUALITY_FLAGS as readonly string[]).includes(f));
const isStacked = (r: AnalysisRow) => r.stack?.kind === 'stacked';
const isScience = (r: AnalysisRow) => r.status === 'analyzed' && r.frameType === 'science';
const ref = (r: AnalysisRow): FrameRef => ({ fileId: r.fileId, entry: r.entry, part: r.part, name: r.entry ?? r.name });
/** One row per file or zip entry: the first image of a multi-image file. */
const fileKey = (r: AnalysisRow) => `${r.fileId}\u0000${r.entry ?? ''}`;

function firstPerFile(rows: readonly AnalysisRow[]): AnalysisRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(fileKey(r)) && (seen.add(fileKey(r)), true));
}

function finding(code: ConsistencyCode, message: string, rows: readonly AnalysisRow[]): ConsistencyFinding {
  return { code, message, count: rows.length, frames: rows.slice(0, MAX_REFS).map(ref) };
}

/** Rows that look like analysis rows (they come from the table as JSON); anything else is left out. */
export function usableRows(raw: readonly unknown[]): AnalysisRow[] {
  return raw.filter((r): r is AnalysisRow => {
    const o = r as Partial<AnalysisRow> | null;
    return !!o && typeof o === 'object' && typeof o.fileId === 'string' && typeof o.name === 'string' &&
      typeof o.status === 'string' && Array.isArray(o.flags);
  });
}

// ------------------------------------------------------------ targets

interface TargetFrames {
  /** The request's target, or undefined for a group that isn't one. */
  target?: Target;
  label: string | null;
  rows: AnalysisRow[];
}

function byTarget(science: readonly AnalysisRow[], targets: readonly Target[]): Map<string, TargetFrames> {
  const out = new Map<string, TargetFrames>();
  for (const t of targets) out.set(`t:${normName(t.name)}`, { target: t, label: t.name, rows: [] });
  for (const r of science) {
    const g = splitGroup(r.group)[0];
    const named = g ? targets.find((t) => normName(t.name) === normName(g)) : undefined;
    const t = named ?? (targets.length === 1 ? targets[0] : undefined);
    const key = t ? `t:${normName(t.name)}` : `g:${g ?? ''}`;
    let entry = out.get(key);
    if (!entry) out.set(key, (entry = { label: g, rows: [] }));
    entry.rows.push(r);
  }
  return out;
}

// ------------------------------------------------------------ coverage

interface Interval { start: number; end: number }

const measure = (xs: readonly Interval[]) => xs.reduce((s, x) => s + Math.max(0, x.end - x.start), 0);

function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const x of a) for (const y of b) {
    const start = Math.max(x.start, y.start), end = Math.min(x.end, y.end);
    if (end > start) out.push({ start, end });
  }
  return out;
}

/** Usable timed frames joined into continuous stretches, and the gap threshold used. */
function stretches(frames: readonly { start: number; end: number }[]): { segments: Interval[]; gapMs: number } {
  const sorted = [...frames].sort((a, b) => a.start - b.start);
  const spacing = median(sorted.slice(1).map((f, i) => f.start - sorted[i]!.start));
  const gapMs = Math.max(GAP_MIN_SECONDS * 1000, spacing ?? 0);
  const segments: Interval[] = [];
  for (const f of sorted) {
    const last = segments[segments.length - 1];
    if (last && f.start - last.end <= gapMs) last.end = Math.max(last.end, f.end);
    else segments.push({ start: f.start, end: f.end });
  }
  return { segments, gapMs };
}

interface Period { window: number | null; start: number; end: number }

/** The periods this response covers: its window, the windows its night overlaps, or its night. */
function periodsOf(ctx: FitContext): { periods: Period[]; check?: Omit<FitCheck, 'key'> } {
  const t = ctx.request.time;
  const night = ctx.night;
  const lon = ctx.siteRegion?.lon;
  if (night.kind === 'window') {
    const w = t.mode === 'windows' ? t.windows[night.index] : undefined;
    if (!w) return { periods: [], check: { target: null, window: null, strength: null, outcome: 'unknown', reason: "This response's window is not one of the request's windows any more." } };
    return { periods: [{ window: night.index, start: Date.parse(w.startUtc), end: Date.parse(w.endUtc) }] };
  }
  const day = /^\d{4}-\d{2}-\d{2}$/.test(night.date) ? Date.parse(`${night.date}T00:00:00Z`) : NaN;
  if (!Number.isFinite(day)) return { periods: [] };
  // The night: local mean noon to noon by the region's longitude; without it, the widest night (nightPeriod).
  const nightSpan = lon !== undefined && Math.abs(lon) <= 180
    ? { start: day + 12 * HOUR_MS - (lon / 15) * HOUR_MS, end: day + 36 * HOUR_MS - (lon / 15) * HOUR_MS }
    : nightPeriod({ request: ctx.request, night, lonDeg: undefined })!;
  if (t.mode === 'windows') {
    const periods = t.windows
      .map((w, i) => ({ window: i, start: Date.parse(w.startUtc), end: Date.parse(w.endUtc) }))
      .filter((p) => p.end > nightSpan.start && p.start < nightSpan.end);
    const check: Omit<FitCheck, 'key'> = periods.length
      ? { target: null, window: null, strength: null, outcome: 'pass', reason: `The night of ${night.date} overlaps ${periods.length === 1 ? `window ${periods[0]!.window + 1}` : `${periods.length} of the request's windows`}.` }
      : { target: null, window: null, strength: null, outcome: 'fail', reason: `The night of ${night.date} doesn't overlap any of the request's windows.` };
    return { periods: periods.slice(0, MAX_PERIODS), check };
  }
  if (t.mode === 'campaign') {
    const inside = night.date >= t.startDate && night.date <= t.endDate;
    return {
      periods: [{ window: null, ...nightSpan }],
      check: {
        target: null, window: null, strength: null, outcome: inside ? 'pass' : 'fail',
        reason: inside ? `The night of ${night.date} is within the campaign (${t.startDate} to ${t.endDate}).`
          : `Needs a night from ${t.startDate} to ${t.endDate}; this response covers the night of ${night.date}.`,
      },
    };
  }
  return { periods: [{ window: null, ...nightSpan }] };
}

function coverageFor(
  ctx: FitContext, tf: TargetFrames & { target: Target }, period: Period, usable: readonly AnalysisRow[],
): { coverage: FitCoverage; checks: FitCheck[]; timed: number } {
  const t = ctx.request.time;
  const timed = firstPerFile(usable.filter((r) => !isStacked(r)))
    .map((r) => ({ r, start: timeOf(r) }))
    .filter((x): x is { r: AnalysisRow; start: number } => x.start !== undefined)
    .map(({ r, start }) => ({ start, end: start + Math.max(0, durationOf(r) ?? 0) * 1000 }))
    .filter((f) => f.end > period.start && f.start < period.end);
  let basis: Interval[] = [];
  let basisKind: FitCoverage['basis'] = 'period';
  if (ctx.siteRegion) {
    const runs = observableRuns(tf.target, period.start, period.end, ctx.request.constraints, { latitude: ctx.siteRegion.lat, longitude: ctx.siteRegion.lon });
    basis = runs.map((x) => ({ start: x.startMs, end: x.endMs })).filter((x) => x.end > x.start);
    if (basis.length) basisKind = 'observable';
  }
  if (!basis.length && period.window !== null) basis = [{ start: period.start, end: period.end }];
  const { segments, gapMs } = stretches(timed);
  const clipped = intersect(segments, [{ start: period.start, end: period.end }]);
  const covered = basis.length ? measure(intersect(clipped, basis)) : measure(clipped);
  const basisMs = measure(basis);
  const share = basisMs > 0 ? Math.min(1, covered / basisMs) : null;
  const longest = clipped.reduce((m, s) => Math.max(m, s.end - s.start), 0);

  // Gaps: the basis (or the stretch from the first to the last frame) minus the stretches, where longer than the
  // gap threshold.
  const frame = basis.length ? basis : clipped.length ? [{ start: clipped[0]!.start, end: clipped[clipped.length - 1]!.end }] : [];
  const holes: Interval[] = [];
  for (const b of frame) {
    let cursor = b.start;
    for (const s of clipped) {
      if (s.end <= cursor || s.start >= b.end) continue;
      if (s.start > cursor) holes.push({ start: cursor, end: Math.min(s.start, b.end) });
      cursor = Math.max(cursor, s.end);
    }
    if (cursor < b.end) holes.push({ start: cursor, end: b.end });
  }
  const gaps = holes.filter((h) => h.end - h.start > gapMs);
  const listed = gaps.length > MAX_GAPS ? [...gaps].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, MAX_GAPS).sort((a, b) => a.start - b.start) : gaps;
  const coverage: FitCoverage = {
    target: tf.target.name, window: period.window, startUtc: iso(period.start), endUtc: iso(period.end), basis: basisKind,
    basisMinutes: basisMs / 60_000, coveredMinutes: covered / 60_000, share, longestContinuousMinutes: longest / 60_000,
    frames: timed.length,
    gaps: listed.map((g) => ({ startUtc: iso(g.start), endUtc: iso(g.end), minutes: (g.end - g.start) / 60_000 })),
    gapsTruncated: gaps.length > MAX_GAPS,
  };

  const checks: FitCheck[] = [];
  const base = { target: tf.target.name, window: period.window, strength: null };
  const where = period.window !== null ? `window ${period.window + 1}` : 'the night';
  const gapText = listed.length
    ? ` Gaps: ${listed.slice(0, 3).map((g) => `${fmtUtc(g.start).slice(11, 16)}–${fmtUtc(g.end).slice(11, 16)} UTC`).join(', ')}${gaps.length > 3 ? ` and ${gaps.length - 3} more` : ''}.`
    : '';
  const basisText = basisKind === 'observable' ? `of the ${formatMinutes(basisMs / 60_000)} ${tf.target.name} is observable` : `of the ${formatMinutes(basisMs / 60_000)} window`;
  let outcome: Outcome;
  let reason: string;
  if (!timed.length) {
    const any = usable.some((r) => timeOf(r) !== undefined);
    outcome = usable.length && !any ? 'unknown' : 'fail';
    reason = outcome === 'unknown'
      ? `The frames of ${tf.target.name} give no capture times (DATE-OBS), so the coverage of ${where} can't be checked.`
      : `No usable frames of ${tf.target.name} in ${where}.`;
  } else if (t.mode === 'campaign') {
    const need = t.minMinutesPerNight;
    const coveredMin = covered / 60_000;
    outcome = need === undefined || coveredMin >= need ? 'pass' : 'fail';
    reason = need === undefined
      ? `Usable frames of ${tf.target.name} cover ${formatMinutes(coveredMin)} of the night${share !== null ? ` (${pct(share)} ${basisText})` : ''}.${gapText}`
      : outcome === 'pass' ? `Usable frames of ${tf.target.name} cover ${formatMinutes(coveredMin)} of the night (needs ${formatMinutes(need)}).${gapText}`
        : `Needs ${formatMinutes(need)} a night; usable frames of ${tf.target.name} cover ${formatMinutes(coveredMin)}.${gapText}`;
  } else if (share === null) {
    outcome = 'unknown';
    reason = `Usable frames of ${tf.target.name} cover ${formatMinutes(covered / 60_000)}; without the site's region, the observable time of the night isn't known.${gapText}`;
  } else {
    outcome = share >= COVERAGE_PASS ? 'pass' : 'fail';
    reason = outcome === 'pass'
      ? `Usable frames of ${tf.target.name} cover ${pct(share)} ${basisText} in ${where}.${gapText}`
      : `Needs ${pct(COVERAGE_PASS)} of ${where} covered; usable frames of ${tf.target.name} cover ${pct(share)} ${basisText}.${gapText}`;
  }
  checks.push({ key: 'coverage', ...base, outcome, reason });

  if (t.mode === 'windows' && t.minContinuousMin !== undefined && period.window !== null) {
    const m = longest / 60_000;
    checks.push(timed.length
      ? { key: 'continuous', ...base, outcome: m >= t.minContinuousMin ? 'pass' : 'fail', reason: m >= t.minContinuousMin
        ? `${tf.target.name} was observed for ${formatMinutes(m)} continuously in ${where} (needs ${formatMinutes(t.minContinuousMin)}).`
        : `Needs ${formatMinutes(t.minContinuousMin)} continuously; the longest stretch of usable frames of ${tf.target.name} in ${where} is ${formatMinutes(m)}.` }
      : { key: 'continuous', ...base, outcome, reason: `Needs ${formatMinutes(t.minContinuousMin)} continuously; ${outcome === 'unknown' ? 'the frames give no capture times' : 'there are no usable frames'}.` });
  }
  if (t.mode === 'campaign' && t.cadence.kind === 'interval') {
    const every = t.cadence.everyMin;
    const starts = timed.map((f) => f.start).sort((a, b) => a - b);
    const widest = starts.slice(1).reduce((m, s, i) => Math.max(m, s - starts[i]!), 0) / 60_000;
    checks.push(starts.length < 2
      ? { key: 'cadence', ...base, outcome: 'unknown', reason: `Needs a frame every ${formatMinutes(every)}; there ${starts.length === 1 ? 'is one timed usable frame' : 'are no timed usable frames'} of ${tf.target.name}, so the cadence can't be checked.` }
      : widest <= every
        ? { key: 'cadence', ...base, outcome: 'pass', reason: `Usable frames of ${tf.target.name} are at most ${formatMinutes(widest)} apart (needs every ${formatMinutes(every)}).` }
        : { key: 'cadence', ...base, outcome: 'fail', reason: `Needs a frame every ${formatMinutes(every)}; usable frames of ${tf.target.name} are up to ${formatMinutes(widest)} apart.` });
  }
  return { coverage, checks, timed: timed.length };
}

// ------------------------------------------------------------ thresholds (the request's requirements)

type Req<K extends keyof RequirementValue> = { key: K; value: RequirementValue[K]; strength: Strength };

function requirement<K extends keyof RequirementValue>(ctx: FitContext, key: K): Req<K> | undefined {
  return ctx.request.requirements.find((q) => q.key === key) as Req<K> | undefined;
}

function thresholdChecks(ctx: FitContext, usable: readonly AnalysisRow[]): FitCheck[] {
  const out: FitCheck[] = [];
  const add = (key: FitCheckKey, strength: Strength, outcome: Outcome, reason: string) =>
    out.push({ key, target: null, window: null, strength, outcome, reason });
  const singles = usable.filter((r) => !isStacked(r));
  const solved = usable.map((r) => r.science?.solve).filter((s) => s?.status === 'solved');
  const videos = firstPerFile(usable.filter((r) => r.video));

  const filters = requirement(ctx, 'filters');
  if (filters) {
    const v = filters.value;
    const seen = new Map<RequestFilter, number>();
    let unrecognized = 0, unnamed = 0;
    for (const r of usable) {
      const f = filterOf(r);
      if (!f) { unnamed++; continue; }
      const kinds = filterKindsOf(f).filter((k) => v.kinds.includes(k));
      if (!filterKindsOf(f).length) unrecognized++;
      for (const k of kinds) seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    const label = (fs: RequestFilter[], word: 'or' | 'and') => list(fs.map(FILTER_LABEL), word);
    const have = v.kinds.filter((k) => seen.has(k));
    const missing = v.kinds.filter((k) => !seen.has(k));
    const undecided = unrecognized + unnamed > 0;
    const why = unnamed && !unrecognized ? 'some frames name no filter (header or group)' : 'some frames name a filter we don\'t recognize';
    if (v.match === 'any-of') {
      if (have.length) add('filters', filters.strength, 'pass', `Usable frames through ${label(have, 'and')}.`);
      else if (undecided) add('filters', filters.strength, 'unknown', `Needs frames through ${label(v.kinds, 'or')}; ${why}.`);
      else add('filters', filters.strength, 'fail', `Needs frames through ${label(v.kinds, 'or')}; this response has none through them.`);
    } else if (!missing.length) add('filters', filters.strength, 'pass', `Usable frames through ${label(v.kinds, 'and')}.`);
    else if (undecided) add('filters', filters.strength, 'unknown', `Needs frames through ${label(v.kinds, 'and')}; none through ${label(missing, 'or')} were recognized, and ${why}.`);
    else add('filters', filters.strength, 'fail', `Needs frames through ${label(v.kinds, 'and')}; this response has none through ${label(missing, 'or')}.`);
  }

  const mono = requirement(ctx, 'mono');
  if (mono) {
    const colour = usable.filter((r) => r.color && r.color.layout !== 'mono');
    if (!usable.length) add('mono', mono.strength, 'unknown', 'Needs a mono camera; there are no usable frames to tell.');
    else if (colour.length) add('mono', mono.strength, 'fail', `Needs a mono camera; ${plural(colour.length, 'usable frame is', 'usable frames are')} colour (${colour[0]!.color!.layout === 'rgb' ? 'RGB' : 'a Bayer mosaic'}).`);
    else add('mono', mono.strength, 'pass', 'The usable frames are mono.');
  }

  const scale = requirement(ctx, 'imageScale');
  if (scale) {
    const v = scale.value;
    const range = v.minArcsecPerPx !== undefined && v.maxArcsecPerPx !== undefined
      ? `${n(v.minArcsecPerPx)}–${n(v.maxArcsecPerPx)} "/px`
      : v.minArcsecPerPx !== undefined ? `at least ${n(v.minArcsecPerPx)} "/px` : `at most ${n(v.maxArcsecPerPx!)} "/px`;
    const s = median(solved.map((x) => x!.scaleArcsecPerPx));
    if (s === null) add('imageScale', scale.strength, 'unknown', `Needs an image scale of ${range}; no usable frame was plate-solved, so it isn't measured.`);
    else {
      const ok = (v.minArcsecPerPx === undefined || s >= v.minArcsecPerPx) && (v.maxArcsecPerPx === undefined || s <= v.maxArcsecPerPx);
      add('imageScale', scale.strength, ok ? 'pass' : 'fail', ok ? `Measured image scale ${n(s)} "/px is within ${range}.` : `Needs an image scale of ${range}; the plate solutions give ${n(s)} "/px.`);
    }
  }

  const fov = requirement(ctx, 'fovMin');
  if (fov) {
    const short = median(solved.map((x) => (x!.fovWidthDeg !== null && x!.fovHeightDeg !== null ? Math.min(x!.fovWidthDeg, x!.fovHeightDeg) * 60 : null)));
    if (short === null) add('fovMin', fov.strength, 'unknown', `Needs a field of view of at least ${n(fov.value.arcmin, 1)}′; no usable frame was plate-solved, so it isn't measured.`);
    else add('fovMin', fov.strength, short >= fov.value.arcmin ? 'pass' : 'fail', short >= fov.value.arcmin
      ? `Measured field of view ${n(short, 1)}′ on the shorter side (needs ${n(fov.value.arcmin, 1)}′).`
      : `Needs a field of view of at least ${n(fov.value.arcmin, 1)}′; the plate solutions give ${n(short, 1)}′ on the shorter side.`);
  }

  const lm = requirement(ctx, 'limitingMag');
  if (lm) {
    add('limitingMag', lm.strength, 'unknown', `Needs a limiting magnitude of ${n(lm.value.mag, 1)}; the analysis doesn't measure one yet (it needs photometric calibration).`);
  }

  const maxExp = requirement(ctx, 'maxExposure');
  if (maxExp) {
    const s = maxExp.value.s;
    const frames = firstPerFile(singles.filter((r) => !r.video));
    const known = frames.filter((r) => exposureOf(r) !== null);
    const over = known.filter((r) => exposureOf(r)! > s + 1e-6);
    if (over.length) {
      const longest = Math.max(...over.map((r) => exposureOf(r)!));
      add('maxExposure', maxExp.strength, 'fail', `Needs exposures of ${n(s, 4)} s or shorter; ${plural(over.length, 'frame is', 'frames are')} longer (up to ${n(longest, 4)} s, from the headers).`);
    } else if (!known.length) {
      add('maxExposure', maxExp.strength, 'unknown',
        `Needs exposures of ${n(s, 4)} s or shorter; the ${frames.length ? "frames' headers give no exposure" : 'files give no exposure'}.`);
    } else {
      const longest = Math.max(...known.map((r) => exposureOf(r)!));
      add('maxExposure', maxExp.strength, 'pass', `Exposures up to ${n(longest, 4)} s, from the headers (needs ${n(s, 4)} s or shorter)${known.length < frames.length ? `; ${plural(frames.length - known.length, 'frame gives', 'frames give')} none` : ''}.`);
    }
  }

  const timing = requirement(ctx, 'timing');
  if (timing) out.push(timingCheck(timing, usable, videos));

  const rate = requirement(ctx, 'frameRate');
  if (rate) {
    const fps = rate.value.fps;
    const measured = videos.filter((r) => r.video!.frameRateFromTimestamps !== null);
    if (!videos.length) add('frameRate', rate.strength, 'fail', `Needs ${n(fps, 1)} fps; this response has no video files.`);
    else if (!measured.length) add('frameRate', rate.strength, 'unknown', `Needs ${n(fps, 1)} fps; the videos have no frame timestamps to measure the rate from.`);
    else {
      const slow = measured.filter((r) => r.video!.frameRateFromTimestamps! < fps);
      const lowest = Math.min(...measured.map((r) => r.video!.frameRateFromTimestamps!));
      add('frameRate', rate.strength, slow.length ? 'fail' : 'pass', slow.length
        ? `Needs ${n(fps, 1)} fps; ${plural(slow.length, 'video runs', 'videos run')} slower (down to ${n(lowest, 1)} fps, from the timestamps).`
        : `The videos run at ${n(lowest, 1)} fps or faster, from the timestamps (needs ${n(fps, 1)}).`);
    }
  }

  const video = requirement(ctx, 'video');
  if (video) {
    add('video', video.strength, videos.length ? 'pass' : 'fail', videos.length
      ? `${plural(videos.length, 'usable video')} (${[...new Set(videos.map((r) => (r.format ?? 'video').toUpperCase()))].join(', ')}).`
      : 'Needs video recording (SER/AVI/ADV); this response has no usable video files.');
  }
  return out;
}

function timingCheck(q: Req<'timing'>, usable: readonly AnalysisRow[], videos: readonly AnalysisRow[]): FitCheck {
  const want = `${TIMING_LABEL[q.value.minClass]}${q.value.maxMs !== undefined ? ` (±${n(q.value.maxMs, 3)} ms or better)` : ''}`;
  const check = (outcome: Outcome, reason: string): FitCheck => ({ key: 'timing', target: null, window: null, strength: q.strength, outcome, reason });
  const accuracy = q.value.maxMs !== undefined ? ' Their accuracy isn\'t in the files.' : '';
  const gps = videos.filter((r) => r.format === 'adv' && r.video!.gpsFixFrames !== null && r.video!.frames > 0 && r.video!.gpsFixFrames === r.video!.frames);
  const untimed = videos.filter((r) => r.video!.timestamps === 'none' || r.video!.timestamps === 'invalid' || r.video!.timestamps === 'partial');
  if (videos.length && gps.length === videos.length) {
    return q.value.maxMs !== undefined
      ? check('unknown', `Every frame of the ${plural(videos.length, 'ADV video')} has a GPS time fix; needs ${want}.${accuracy}`)
      : check('pass', `Every frame of the ${plural(videos.length, 'ADV video')} has a GPS time fix.`);
  }
  if (untimed.length) {
    return check('fail', `Needs ${want}; ${plural(untimed.length, 'video has', 'videos have')} missing or out-of-order frame times.`);
  }
  if (q.value.minClass === 'gps-frames') {
    const adv = videos.filter((r) => r.format === 'adv');
    if (adv.length) return check('fail', `Needs ${want}; ${plural(adv.length - gps.length, 'ADV video lacks', 'ADV videos lack')} a GPS fix on some frames.`);
    if (videos.some((r) => r.format === 'avi')) return check('fail', `Needs ${want}; AVI files carry no frame times.`);
    return check('unknown', `Needs ${want}; ${videos.length ? 'SER timestamps' : "the frames' DATE-OBS headers"} don't show whether the times came from GPS.`);
  }
  const timed = videos.length ? videos.length : usable.filter((r) => timeOf(r) !== undefined).length;
  if (!timed) return check('fail', `Needs ${want}; the frames give no capture times.`);
  return check('unknown', `Needs ${want}; the ${videos.length ? "videos' frames carry times" : "frames' headers carry capture times"}, but the files don't show how the clock was synchronised.`);
}

// ------------------------------------------------------------ header consistency (§3.3)

function cluster<T>(items: readonly T[], value: (t: T) => number | null, tolerance: number): T[][] {
  const known = items.filter((t) => value(t) !== null).sort((a, b) => value(a)! - value(b)!);
  const out: T[][] = [];
  for (const it of known) {
    const last = out[out.length - 1];
    if (last && Math.abs(value(it)! - value(last[0]!)!) <= tolerance) last.push(it);
    else out.push([it]);
  }
  const unknown = items.filter((t) => value(t) === null);
  return unknown.length ? [...out, unknown] : out;
}

/** Dark signal rises with the header exposure: per size, binning and temperature, bias (0 s) then darks by exposure. */
function darkSignalFindings(analyzed: readonly AnalysisRow[]): ConsistencyFinding[] {
  const frames = analyzed.filter((r) => (r.frameType === 'dark' || r.frameType === 'bias') && r.image && !r.video &&
    (r.frameType === 'bias' || exposureOf(r) !== null));
  const bySetup = new Map<string, AnalysisRow[]>();
  for (const r of frames) {
    const k = `${r.image!.width}x${r.image!.height}/${r.headerHints?.binning ?? ''}/${r.color?.layout === 'rgb' ? 'rgb' : 'raw'}`;
    bySetup.set(k, [...(bySetup.get(k) ?? []), r]);
  }
  const out: ConsistencyFinding[] = [];
  for (const setup of bySetup.values()) {
    for (const group of cluster(setup, (r) => r.headerHints?.sensorTemperatureC ?? null, TEMPERATURE_TOLERANCE_C)) {
      const levels = new Map<number, AnalysisRow[]>();
      for (const r of group) {
        const e = r.frameType === 'bias' ? 0 : Math.round(exposureOf(r)! * 1000) / 1000;
        levels.set(e, [...(levels.get(e) ?? []), r]);
      }
      if (levels.size < 2 || ![...levels.keys()].some((e) => e > 0)) continue;
      const steps = [...levels.entries()].sort((a, b) => a[0] - b[0]).map(([e, rows]) => ({
        e, rows, level: median(rows.map((r) => r.image!.median))!,
        noise: median(rows.map((r) => r.dark?.noiseAdu ?? r.bias?.noiseAdu ?? r.image!.std)) ?? 0,
      }));
      for (let i = 1; i < steps.length; i++) {
        const cur = steps[i]!;
        // The brightest shorter step: a longer exposure must not be clearly darker than any shorter one.
        const prev = steps.slice(0, i).reduce((a, b) => (b.level > a.level ? b : a));
        const tol = Math.max(DARK_LEVEL_TOLERANCE_ADU, DARK_LEVEL_TOLERANCE_NOISE * Math.max(cur.noise, prev.noise));
        if (cur.level < prev.level - tol) {
          const what = prev.e === 0 ? 'the bias' : `those of ${n(prev.e, 3)} s`;
          out.push(finding('dark-signal', `The darks of ${n(cur.e, 3)} s (median ${n(cur.level, 1)} ADU) are darker than ${what} (${n(prev.level, 1)} ADU): the exposure in their headers (EXPTIME) may be wrong, or the frames are of another type.`, cur.rows));
        }
      }
    }
  }
  return out;
}

/** Numbered files of one sequence (the same name with the digits taken out) whose capture times go backwards. */
function orderFindings(lights: readonly AnalysisRow[]): ConsistencyFinding[] {
  const sequences = new Map<string, AnalysisRow[]>();
  for (const r of firstPerFile(lights)) {
    if (timeOf(r) === undefined) continue;
    const name = r.entry ?? r.name;
    if (!/\d/.test(name)) continue;
    const stem = `${r.group ?? ''}\u0000${name.replace(/\d+/g, '#')}`;
    sequences.set(stem, [...(sequences.get(stem) ?? []), r]);
  }
  const back: AnalysisRow[] = [];
  for (const seq of sequences.values()) {
    if (seq.length < 3) continue;
    seq.sort((a, b) => (a.entry ?? a.name).localeCompare(b.entry ?? b.name, 'en', { numeric: true }));
    let latest = -Infinity;
    for (const r of seq) {
      const t = timeOf(r)!;
      if (t < latest) back.push(r);
      latest = Math.max(latest, t);
    }
  }
  return back.length
    ? [finding('time-order', `${plural(back.length, 'numbered frame has', 'numbered frames have')} an earlier capture time (DATE-OBS) than a frame numbered before ${back.length === 1 ? 'it' : 'them'}: the camera's clock or the file numbers may be wrong.`, back)]
    : [];
}

/** A frame that starts before the previous one's exposure ends (one camera per response). */
function overlapFindings(analyzed: readonly AnalysisRow[]): ConsistencyFinding[] {
  const frames = firstPerFile(analyzed.filter((r) => r.frameType !== 'other' && !r.video && !r.stack && !r.flags.includes('duplicate')))
    .map((r) => ({ r, t: timeOf(r), e: exposureOf(r) }))
    .filter((x): x is { r: AnalysisRow; t: number; e: number | null } => x.t !== undefined)
    .sort((a, b) => a.t - b.t);
  const overlapping: AnalysisRow[] = [];
  let busyUntil = -Infinity;
  for (const f of frames) {
    if (f.t < busyUntil) overlapping.push(f.r);
    if (f.e !== null) {
      const end = f.t + (f.e - Math.max(OVERLAP_TOLERANCE_SECONDS, 0.01 * f.e)) * 1000;
      busyUntil = Math.max(busyUntil, end);
    }
  }
  return overlapping.length
    ? [finding('time-overlap', `${plural(overlapping.length, 'frame starts', 'frames start')} before the previous frame's exposure ends (from the headers' DATE-OBS and EXPTIME): their capture times or exposures may be wrong.`, overlapping)]
    : [];
}

function filterGroupFindings(analyzed: readonly AnalysisRow[]): ConsistencyFinding[] {
  const odd = firstPerFile(analyzed.filter((r) => {
    if (r.frameType !== 'science' && r.frameType !== 'flat') return false;
    const header = r.headerHints?.filter;
    const named = r.frameType === 'science' ? splitGroup(r.group)[1] : r.group?.trim() || null;
    if (!header || !named) return false;
    const a = filterKindsOf(header), b = filterKindsOf(named);
    return a.length > 0 && b.length > 0 && !a.some((k) => b.includes(k));
  }));
  return odd.length
    ? [finding('filter-group', `${plural(odd.length, "frame's", "frames'")} FILTER header names another filter than ${odd.length === 1 ? 'its' : 'their'} group: the frame may be in the wrong group, or the header is wrong.`, odd)]
    : [];
}

export function consistencyFindings(rows: readonly AnalysisRow[], ctx: Pick<FitContext, 'request' | 'night' | 'siteRegion'>): ConsistencyFinding[] {
  const analyzed = rows.filter((r) => r.status === 'analyzed');
  const lights = analyzed.filter((r) => r.frameType === 'science' && !isStacked(r));
  const out: ConsistencyFinding[] = [...darkSignalFindings(analyzed)];

  const period = nightPeriod({ request: ctx.request, night: ctx.night, lonDeg: ctx.siteRegion?.lon });
  if (period) {
    // Lights only: calibration frames are often taken on other nights (a dark library, morning flats).
    const outside = firstPerFile(lights).filter((r) => {
      const t = timeOf(r);
      return t !== undefined && (t < period.start || t > period.end);
    });
    if (outside.length) {
      out.push(finding('time-outside-night', `${plural(outside.length, "light's", "lights'")} capture time (DATE-OBS) is outside the ${ctx.night.kind === 'window' ? 'window' : 'night'} this response covers: the camera's clock may be wrong, or the frames are from another night.`, outside));
    }
  }
  out.push(...orderFindings(lights), ...overlapFindings(analyzed));
  const videoOrder = firstPerFile(analyzed.filter((r) => r.video?.timestamps === 'invalid'));
  if (videoOrder.length) out.push(finding('video-time-order', `${plural(videoOrder.length, "video's", "videos'")} frame times are not in order.`, videoOrder));
  out.push(...filterGroupFindings(analyzed));
  const imageType = analyzed.filter((r) => r.flags.includes('image-type-mismatch'));
  if (imageType.length) out.push(finding('image-type', `${plural(imageType.length, "frame's", "frames'")} IMAGETYP header names another frame type than the one used.`, imageType));
  const wcs = analyzed.filter((r) => r.flags.includes('header-wcs-mismatch'));
  if (wcs.length) out.push(finding('header-wcs', `${plural(wcs.length, "frame's", "frames'")} header WCS disagrees with our plate solution.`, wcs));
  return out;
}

// ------------------------------------------------------------ the report

export function requestFitReport(rawRows: readonly unknown[], ctx: FitContext): AnalysisReport {
  const rows = usableRows(rawRows);
  const science = rows.filter(isScience);
  const usable = science.filter((r) => !hasQualityFlag(r));
  const excludedRows = science.filter(hasQualityFlag);
  const byFlag = Object.fromEntries(QUALITY_FLAGS.map((f) => [f, excludedRows.filter((r) => r.flags.includes(f)).length])) as Record<QualityFlag, number>;
  const targets = ctx.request.targets;
  const groups = byTarget(science, targets);
  const filtersReq = requirement(ctx, 'filters');

  const checks: FitCheck[] = [];
  const integration: FitIntegration[] = [];
  const coverage: FitCoverage[] = [];
  const { periods, check: nightCheck } = periodsOf(ctx);
  if (nightCheck) checks.push({ key: 'night', ...nightCheck });
  const asap = ctx.request.time.mode === 'asap' ? ctx.request.time : undefined;
  if (asap) {
    const pub = ctx.request.publishedAt ? Date.parse(ctx.request.publishedAt) : NaN;
    const first = Math.min(...usable.map(timeOf).filter((t): t is number => t !== undefined));
    const startBy = pub + asap.withinHours * HOUR_MS;
    checks.push(!Number.isFinite(pub)
      ? { key: 'start', target: null, window: null, strength: null, outcome: 'unknown', reason: 'The request has no publication time to count the start period from.' }
      : !Number.isFinite(first)
        ? { key: 'start', target: null, window: null, strength: null, outcome: 'unknown', reason: `Needs observing to start within ${asap.withinHours} h of publication; the usable frames give no capture times.` }
        : first <= startBy
          ? { key: 'start', target: null, window: null, strength: null, outcome: 'pass', reason: `Observing started at ${fmtUtc(first)}, within ${asap.withinHours} h of publication.` }
          : { key: 'start', target: null, window: null, strength: null, outcome: 'fail', reason: `Needs observing to start by ${fmtUtc(startBy)} (${asap.withinHours} h after publication); the first usable frame is from ${fmtUtc(first)}.` });
  }

  for (const tf of groups.values()) {
    const tUsable = tf.rows.filter((r) => !hasQualityFlag(r));
    const tExcluded = tf.rows.length - tUsable.length;
    // Integration per filter.
    const byFilter = new Map<string, AnalysisRow[]>();
    for (const r of tf.rows) {
      const f = filterOf(r) ?? '';
      byFilter.set(f, [...(byFilter.get(f) ?? []), r]);
    }
    for (const [f, rs] of [...byFilter.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const ok = rs.filter((r) => !hasQualityFlag(r));
      const singles = firstPerFile(ok.filter((r) => !isStacked(r) && !r.video));
      const exps = singles.map(exposureOf).filter((e): e is number => e !== null);
      const kinds = f ? filterKindsOf(f) : [];
      integration.push({
        target: tf.label, requested: !!tf.target, filter: f || null,
        filterRequested: filtersReq && kinds.length ? kinds.some((k) => filtersReq.value.kinds.includes(k)) : null,
        frames: rs.length, usableFrames: ok.length, excludedFrames: rs.length - ok.length, stackedFrames: rs.filter(isStacked).length,
        integrationSecondsFromHeader: exps.length ? exps.reduce((a, b) => a + b, 0) : null,
        framesWithoutExposure: singles.length - exps.length,
        medianFwhmArcsec: median(ok.map((r) => r.science?.fwhmArcsec)),
        medianSnr: median(ok.map((r) => r.science?.medianSnr)),
      });
    }
    if (!tf.target) continue;
    const t = tf.target;
    const base = { target: t.name, window: null, strength: null } as const;
    const excludedText = tExcluded ? ` (${plural(tExcluded, 'frame')} excluded by quality flags)` : '';
    checks.push(tUsable.length
      ? { key: 'frames', ...base, outcome: 'pass', reason: `${plural(tUsable.length, 'usable frame')} of ${t.name}${excludedText}.` }
      : { key: 'frames', ...base, outcome: 'fail', reason: tf.rows.length ? `No usable frames of ${t.name}: all ${plural(tf.rows.length, 'frame')} are excluded by quality flags.` : `No frames of ${t.name}.` });
    const solves = tUsable.map((r) => r.science?.solve).filter((s) => s?.status === 'solved' && s.targetInField !== null);
    const outside = solves.filter((s) => s!.targetInField === false).length;
    if (tUsable.length) {
      checks.push(!solves.length
        ? { key: 'target-in-field', ...base, outcome: 'unknown', reason: `No usable frame of ${t.name} was plate-solved, so its position in the field can't be checked.` }
        : outside
          ? { key: 'target-in-field', ...base, outcome: 'fail', reason: `${t.name} is outside the solved field in ${outside} of ${plural(solves.length, 'solved frame')}.` }
          : { key: 'target-in-field', ...base, outcome: 'pass', reason: `${t.name} is in the field of ${solves.length === 1 ? 'the solved frame' : `all ${solves.length} solved frames`}.` });
    }
    for (const p of periods) {
      const c = coverageFor(ctx, { ...tf, target: t }, p, tUsable);
      coverage.push(c.coverage);
      checks.push(...c.checks);
    }
  }
  checks.push(...thresholdChecks(ctx, usable));

  const counted = checks.filter((c) => c.strength !== 'preferred');
  const outcome: Outcome = counted.some((c) => c.outcome === 'fail') ? 'fail' : counted.some((c) => c.outcome === 'unknown') ? 'unknown' : 'pass';
  return {
    version: FIT_REPORT_VERSION,
    computedAt: iso(ctx.now),
    outcome,
    checks,
    integration: integration.slice(0, MAX_INTEGRATION),
    coverage: coverage.slice(0, MAX_COVERAGE),
    excluded: { frames: excludedRows.length, byFlag },
    consistency: consistencyFindings(rows, ctx),
  };
}

