// SPDX-License-Identifier: Apache-2.0
// Visibility of a request's targets from a site (docs/design/science-requests.md §5 `visibility`), with
// astronomy-engine (MIT, Don Cross; https://github.com/cosinekitty/astronomy).
//
// Method: sample the time span every VISIBILITY.stepMin minutes (and at its end). At each sample, from the site:
//  - the Sun's geometric altitude (centre, no refraction) must be below the darkness limit (−18° astronomical,
//    −12° nautical, no limit for `any`);
//  - the target's altitude (J2000 position rotated to the horizon, with normal refraction) must be at least the
//    effective minimum: the larger of the request's `minAltitudeDeg` (or the altitude of its `maxAirmass`) and the
//    site's horizon (`horizonMinAltDeg`, or the horizon profile at the target's azimuth, interpolated);
//  - while the Moon (topocentric) is above the horizon, its separation from the target must be at least
//    `moonMinSepDeg` and its illuminated fraction at most `moonMaxIllumPct`.
// A run of consecutive observable samples lasts from its first to its last sample time.
import {
  AngleBetween, Body, Equator, HorizonFromVector, Illumination, MakeTime, Observer, RotateVector, Rotation_EQJ_HOR,
  Vector, type RotationMatrix,
} from 'astronomy-engine';
import type { Site } from '../equipment/types.ts';
import type { ObservingConstraints, RequestTime, Target } from './types.ts';
import { dateMs } from './validate.ts';

export const VISIBILITY = {
  stepMin: 5,
  /** A campaign longer than this checks this many nights, evenly spread, and scales the count. */
  campaignNightsChecked: 21,
  /** An asap period is checked for at most this many days from its start. */
  asapDaysChecked: 14,
  /** Windows are checked in order until this many samples; later windows are reported as not checked. */
  windowSamplesMax: 20_000,
} as const;

export const SUN_LIMIT_DEG: Record<ObservingConstraints['darkness'], number> = { astronomical: -18, nautical: -12, any: 90 };

const STEP_MS = VISIBILITY.stepMin * 60_000;
const DAY_MS = 86_400_000;
const RAD = Math.PI / 180;

/** The effective minimum altitude from the request's constraints alone. */
export function requestMinAltitude(c: ObservingConstraints): number {
  const fromAirmass = c.maxAirmass !== undefined ? Math.asin(1 / c.maxAirmass) / RAD : 0;
  return Math.max(c.minAltitudeDeg ?? 0, fromAirmass);
}

/** The site's horizon at an azimuth (degrees from north, clockwise): the profile interpolated, else the flat minimum. */
export function siteHorizonAt(site: Pick<Site, 'horizon' | 'horizonMinAltDeg'>, azDeg: number): number {
  const prof = site.horizon?.altitudesDeg;
  let h = site.horizonMinAltDeg ?? 0;
  if (prof && prof.length > 0) {
    const sector = 360 / prof.length;
    const x = (((azDeg % 360) + 360) % 360) / sector;
    const i = Math.floor(x) % prof.length;
    const j = (i + 1) % prof.length;
    const f = x - Math.floor(x);
    h = Math.max(h, prof[i]! * (1 - f) + prof[j]! * f);
  }
  return h;
}

// ------------------------------------------------------------ sampling

interface Sample {
  ms: number;
  dark: boolean;
  rot: RotationMatrix;
  /** Filled on first use. */
  moon?: { vec: Vector; up: boolean; illumPct: number };
}

/** Samples [startMs, endMs] at the step, plus the end. */
function sampleSpan(observer: Observer, startMs: number, endMs: number, sunLimit: number): Sample[] {
  const out: Sample[] = [];
  for (let ms = startMs; ; ms += STEP_MS) {
    const t = Math.min(ms, endMs);
    const time = MakeTime(new Date(t));
    const rot = Rotation_EQJ_HOR(time, observer);
    let dark = true;
    if (sunLimit < 90) {
      const sun = Equator(Body.Sun, time, observer, false, true);
      dark = HorizonFromVector(RotateVector(rot, sun.vec), '').lat < sunLimit;
    }
    out.push({ ms: t, dark, rot });
    if (t >= endMs) break;
  }
  return out;
}

function moonAt(s: Sample, observer: Observer): NonNullable<Sample['moon']> {
  if (!s.moon) {
    const time = MakeTime(new Date(s.ms));
    const eq = Equator(Body.Moon, time, observer, false, true);
    const up = HorizonFromVector(RotateVector(s.rot, eq.vec), '').lat > 0;
    s.moon = { vec: eq.vec, up, illumPct: up ? Illumination(Body.Moon, time).phase_fraction * 100 : 0 };
  }
  return s.moon;
}

/** Why a sample isn't observable, for reasons. */
interface Tally {
  samples: number;
  aboveAlt: number;
  aboveAltDark: number;
  observable: number;
}

export interface Run {
  startMs: number;
  endMs: number;
  minutes: number;
}

/** The observable runs of one target over samples, plus a tally of what blocked it. */
function runsFor(
  target: Target, samples: Sample[], observer: Observer, site: Pick<Site, 'horizon' | 'horizonMinAltDeg'>, c: ObservingConstraints,
): { runs: Run[]; tally: Tally } {
  const dec = target.decDeg * RAD, ra = target.raDeg * RAD;
  const vec = new Vector(Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec), MakeTime(new Date(samples[0]?.ms ?? 0)));
  const minAlt = requestMinAltitude(c);
  const tally: Tally = { samples: samples.length, aboveAlt: 0, aboveAltDark: 0, observable: 0 };
  const runs: Run[] = [];
  let open: Run | undefined;
  for (const s of samples) {
    const hor = HorizonFromVector(RotateVector(s.rot, vec), 'normal');
    let ok = hor.lat >= Math.max(minAlt, siteHorizonAt(site, hor.lon));
    if (ok) tally.aboveAlt++;
    ok &&= s.dark;
    if (ok) tally.aboveAltDark++;
    if (ok && (c.moonMinSepDeg !== undefined || c.moonMaxIllumPct !== undefined)) {
      const moon = moonAt(s, observer);
      if (moon.up) {
        if (c.moonMaxIllumPct !== undefined && moon.illumPct > c.moonMaxIllumPct) ok = false;
        if (c.moonMinSepDeg !== undefined && AngleBetween(vec, moon.vec) < c.moonMinSepDeg) ok = false;
      }
    }
    if (ok) {
      tally.observable++;
      if (open) { open.endMs = s.ms; open.minutes = (s.ms - open.startMs) / 60_000; } else { open = { startMs: s.ms, endMs: s.ms, minutes: 0 }; runs.push(open); }
    } else {
      open = undefined;
    }
  }
  return { runs, tally };
}

/**
 * The runs during which a target is observable from a place in [startMs, endMs] under the request's constraints
 * (the same sampling as checkVisibility; the site's horizon is the flat horizon unless given). Used by the
 * request-fit report (shared/responses/fit.ts) with the response's rounded site region.
 */
export function observableRuns(
  target: Pick<Target, 'raDeg' | 'decDeg'>, startMs: number, endMs: number, c: ObservingConstraints,
  place: { latitude: number; longitude: number; elevationM?: number; horizonMinAltDeg?: number },
): Run[] {
  if (!(endMs > startMs)) return [];
  const observer = new Observer(place.latitude, place.longitude, place.elevationM ?? 0);
  const samples = sampleSpan(observer, startMs, endMs, SUN_LIMIT_DEG[c.darkness]);
  return runsFor({ name: '', ...target }, samples, observer, { horizonMinAltDeg: place.horizonMinAltDeg }, c).runs;
}

const longest = (runs: Run[]) => runs.reduce((m, r) => Math.max(m, r.minutes), 0);

// ------------------------------------------------------------ text helpers

export function formatMinutes(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
const fmtUtc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
const targetsLabel = (targets: Target[]) => (targets.length === 1 ? targets[0]!.name : `None of the ${targets.length} targets`);

/** The main blocker, from tallies summed over targets and spans. */
function blocker(t: Tally, targets: Target[], c: ObservingConstraints, what: string): string {
  const who = targetsLabel(targets);
  const alt = Math.round(requestMinAltitude(c));
  const rises = targets.length === 1 ? 'rises' : 'rise';
  if (t.aboveAlt === 0) return `${who} never ${rises} above ${alt}° (or this site's horizon) ${what}.`;
  if (t.aboveAltDark === 0) return `${targets.length === 1 ? `${who} is` : 'The targets are'} only above ${alt}° in daylight or twilight ${what}.`;
  if (t.observable === 0) return `The Moon is too close or too bright whenever ${targets.length === 1 ? 'the target is' : 'a target is'} up in the dark ${what}.`;
  return '';
}

const addTally = (a: Tally, b: Tally) => { a.samples += b.samples; a.aboveAlt += b.aboveAlt; a.aboveAltDark += b.aboveAltDark; a.observable += b.observable; };

// ------------------------------------------------------------ the check

export interface VisibilityResult {
  pass: boolean;
  reason: string;
  /** windows mode: indices of the windows in which some target is observable (as required). */
  windows?: number[];
  /** The soonest observable time found, if any. */
  firstObservableMs?: number;
}

/**
 * Checks whether the request's targets can be observed from the site under its time and observing constraints.
 * `now` (ms) and `publishedAt` (ms) start the asap period.
 */
export function checkVisibility(
  targets: Target[], time: RequestTime, c: ObservingConstraints, site: Site, opts: { now: number; publishedAt?: number },
): VisibilityResult {
  const observer = new Observer(site.location.latitude, site.location.longitude, site.elevationM ?? 0);
  const sunLimit = SUN_LIMIT_DEG[c.darkness];
  const total: Tally = { samples: 0, aboveAlt: 0, aboveAltDark: 0, observable: 0 };

  if (time.mode === 'windows') {
    const need = time.minContinuousMin;
    const okWindows: number[] = [];
    let best: { name: string; minutes: number; window: number } | undefined;
    let first: number | undefined;
    let budget: number = VISIBILITY.windowSamplesMax;
    let checked = 0;
    for (const [i, w] of time.windows.entries()) {
      const start = Date.parse(w.startUtc), end = Date.parse(w.endUtc);
      const n = Math.ceil((end - start) / STEP_MS) + 1;
      if (n > budget && checked > 0) break;
      budget -= n;
      checked++;
      const samples = sampleSpan(observer, start, end, sunLimit);
      for (const t of targets) {
        const { runs, tally } = runsFor(t, samples, observer, site, c);
        addTally(total, tally);
        const m = longest(runs);
        const ok = runs.length > 0 && (need === undefined || m >= need);
        if (ok && !okWindows.includes(i)) okWindows.push(i);
        if (ok && (first === undefined || runs[0]!.startMs < first)) first = runs[0]!.startMs;
        if (runs.length > 0 && (!best || m > best.minutes)) best = { name: t.name, minutes: m, window: i };
      }
    }
    const nW = time.windows.length;
    const notChecked = checked < nW ? ` Checked the first ${checked} of ${nW} windows.` : '';
    const what = nW === 1 ? 'during the window' : 'during any window';
    if (okWindows.length) {
      const b = best!;
      const cont = `${formatMinutes(b.minutes)} continuously${need !== undefined ? ` (needs ${formatMinutes(need)})` : ''}`;
      const where = nW === 1 ? '' : ` in window ${b.window + 1}; observable in ${okWindows.length} of ${nW} windows`;
      return { pass: true, reason: `${b.name} is observable for ${cont}${where}.${notChecked}`, windows: okWindows, firstObservableMs: first };
    }
    const why = blocker(total, targets, c, what) ||
      `${best!.name} is observable for at most ${formatMinutes(best!.minutes)} continuously; needs ${formatMinutes(need ?? 0)}.`;
    return { pass: false, reason: why + notChecked, windows: [] };
  }

  if (time.mode === 'campaign') {
    const startMs = dateMs(time.startDate);
    const nights = Math.round((dateMs(time.endDate) - startMs) / DAY_MS) + 1;
    const checkedIdx = nights <= VISIBILITY.campaignNightsChecked
      ? Array.from({ length: nights }, (_, i) => i)
      : Array.from({ length: VISIBILITY.campaignNightsChecked }, (_, i) => Math.round((i * (nights - 1)) / (VISIBILITY.campaignNightsChecked - 1)));
    // A night runs from local mean noon to the next (by longitude, not time zone).
    const noonOffsetMs = (12 - site.location.longitude / 15) * 3_600_000;
    const good = targets.map(() => 0); // qualifying nights per target
    let first: number | undefined;
    for (const i of checkedIdx) {
      const from = startMs + i * DAY_MS + noonOffsetMs;
      const samples = sampleSpan(observer, from, from + DAY_MS - STEP_MS, sunLimit);
      for (const [ti, t] of targets.entries()) {
        const { runs, tally } = runsFor(t, samples, observer, site, c);
        addTally(total, tally);
        const ok = runs.length > 0 && (time.minMinutesPerNight === undefined || longest(runs) >= time.minMinutesPerNight);
        if (ok) {
          good[ti]!++;
          if (first === undefined || runs[0]!.startMs < first) first = runs[0]!.startMs;
        }
      }
    }
    const bestIdx = good.indexOf(Math.max(...good));
    const bestName = targets[bestIdx]!.name, bestCount = good[bestIdx]!;
    const sampled = checkedIdx.length < nights;
    const estimate = sampled ? Math.round((bestCount / checkedIdx.length) * nights) : bestCount;
    const nightsText = sampled
      ? `about ${estimate} of ${nights} nights (checked ${checkedIdx.length} nights spread over the campaign)`
      : `${estimate} of ${nights} nights`;
    const perNight = time.minMinutesPerNight !== undefined ? ` for at least ${formatMinutes(time.minMinutesPerNight)}` : '';
    if (estimate >= time.minNights && bestCount > 0) {
      return { pass: true, reason: `${bestName} is observable${perNight} on ${nightsText}; needs ${time.minNights}.`, firstObservableMs: first };
    }
    const why = blocker(total, targets, c, 'on any night of the campaign');
    return { pass: false, reason: why || `${bestName} is observable${perNight} on ${nightsText}; needs ${time.minNights}.` };
  }

  // asap
  const pub = opts.publishedAt ?? opts.now;
  const start = Math.max(opts.now, pub);
  const startBy = pub + time.withinHours * 3_600_000;
  const until = Date.parse(time.untilUtc);
  if (until <= start || startBy <= start) {
    return { pass: false, reason: 'The period to start observing has passed.' };
  }
  const end = Math.min(until, start + VISIBILITY.asapDaysChecked * DAY_MS);
  const samples = sampleSpan(observer, start, end, sunLimit);
  let first: { name: string; ms: number } | undefined;
  for (const t of targets) {
    const { runs, tally } = runsFor(t, samples, observer, site, c);
    addTally(total, tally);
    const r = runs[0];
    if (r && r.startMs <= startBy && (!first || r.startMs < first.ms)) first = { name: t.name, ms: r.startMs };
  }
  if (first) {
    return { pass: true, reason: `${first.name} is observable from ${fmtUtc(first.ms)}, within the ${time.withinHours} h start period.`, firstObservableMs: first.ms };
  }
  const limited = end < until ? ` Checked the first ${VISIBILITY.asapDaysChecked} days.` : '';
  const why = blocker(total, targets, c, 'before the request ends') ||
    `${targetsLabel(targets)} ${targets.length === 1 ? 'is' : 'are'} not observable within the ${time.withinHours} h start period.`;
  return { pass: false, reason: why + limited };
}
