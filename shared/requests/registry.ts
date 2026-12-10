// SPDX-License-Identifier: Apache-2.0
// The requirement registry (docs/design/science-requests.md §5): one evaluator per key, each returning pass, fail
// or unknown with a short user-facing reason and, where the observer can do something, a fix. `unknown` means a
// fact the observer hasn't entered (or, for limitingMag, an estimate too close to call); it is never a pass.
import type { CapabilitySummary } from '../equipment/capabilities.ts';
import { BORTLE_TO_SQM, UNKNOWN } from '../equipment/capabilities.ts';
import type { Item, ItemOfKind, OpticsItem, Profile, Site, Train } from '../equipment/types.ts';
import { TIMING_CLASSES } from '../equipment/types.ts';
import { distanceToLineKm, inRegion } from './geo.ts';
import type { Fix, Outcome, RequestFilter, RequirementKey, RequirementValue, ScienceRequest } from './types.ts';
import { checkVisibility } from './visibility.ts';

/** A limiting magnitude within this of the estimate is borderline: `unknown`. */
export const LIMITING_MAG_BORDERLINE = 0.5;

export interface EvalContext {
  request: ScienceRequest;
  train: Train;
  items: readonly Item[];
  site: Site;
  /** The train's capability summary computed for this site. */
  summary: CapabilitySummary;
  profile: Profile;
  /** Milliseconds; the start of an asap period. */
  now: number;
}

export interface Evaluation {
  outcome: Outcome;
  reason: string;
  fix?: Fix;
  windows?: number[];
}

export type Evaluator<K extends RequirementKey> = (value: RequirementValue[K], ctx: EvalContext) => Evaluation;

// ------------------------------------------------------------ helpers

const pass = (reason: string): Evaluation => ({ outcome: 'pass', reason });
const fail = (reason: string, fix?: Fix): Evaluation => (fix ? { outcome: 'fail', reason, fix } : { outcome: 'fail', reason });
const unknown = (reason: string, fix?: Fix): Evaluation => (fix ? { outcome: 'unknown', reason, fix } : { outcome: 'unknown', reason });

function item<K extends Item['kind']>(ctx: EvalContext, id: string | undefined, kind: K): ItemOfKind<K> | undefined {
  const it = id === undefined ? undefined : ctx.items.find((i) => i.id === id);
  return it && it.kind === kind ? (it as ItemOfKind<K>) : undefined;
}
const optics = (ctx: EvalContext): OpticsItem | undefined => item(ctx, ctx.train.opticsId, 'optics');
const camFix = (ctx: EvalContext, field: string): Fix => ({ kind: 'item', itemId: ctx.train.cameraId, field });
const mountFix = (ctx: EvalContext, field: string): Fix => ({ kind: 'item', itemId: ctx.train.mountId, field });
const siteFix = (ctx: EvalContext, field: string): Fix => ({ kind: 'site', siteId: ctx.site.id, field });

const n = (x: number, digits = 2) => String(Math.round(x * 10 ** digits) / 10 ** digits);
const FILTER_LABEL = (f: RequestFilter) => (f === 'clear' ? 'clear (no filter)' : f.startsWith('johnson-') ? `Johnson ${f.slice(8)}` : f.startsWith('sloan-') ? `Sloan ${f.slice(6)}′` : f);
const list = (xs: string[], word: 'or' | 'and') => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${word} ${xs[xs.length - 1]}`);
const TIMING_LABEL: Record<string, string> = {
  none: 'no timing', 'pc-ntp': 'PC clock with NTP', 'pc-gps-pps': 'GPS PPS timing', 'gps-frames': 'GPS-timestamped frames',
};
const SITE_FIELD_LABEL: Record<string, string> = { sqm: 'sky brightness (SQM or Bortle)', seeingArcsec: 'typical seeing' };
const CAMERA_FIELD_LABEL: Record<string, string> = { peakQePct: 'peak QE', readNoiseE: 'read noise' };

/** Whether the train offers a requested filter. `clear` is an unfiltered train or a luminance filter. */
function hasFilter(s: CapabilitySummary, f: RequestFilter): boolean {
  return f === 'clear' ? s.filters.length === 0 || s.filters.includes('L') : s.filters.includes(f);
}

// ------------------------------------------------------------ evaluators

export const REGISTRY: { [K in RequirementKey]: Evaluator<K> } = {
  visibility: (_v, ctx) => {
    const r = ctx.request;
    const res = checkVisibility(r.targets, r.time, r.constraints, ctx.site, {
      now: ctx.now, publishedAt: r.publishedAt ? Date.parse(r.publishedAt) : undefined,
    });
    const e: Evaluation = { outcome: res.pass ? 'pass' : 'fail', reason: res.reason };
    if (res.windows) e.windows = res.windows;
    return e;
  },

  filters: (v, ctx) => {
    const have = v.kinds.filter((f) => hasFilter(ctx.summary, f));
    const missing = v.kinds.filter((f) => !hasFilter(ctx.summary, f));
    const label = (fs: RequestFilter[]) => list(fs.map(FILTER_LABEL), v.match === 'any-of' ? 'or' : 'and');
    if (v.match === 'any-of') {
      return have.length
        ? pass(`This train has ${list(have.map(FILTER_LABEL), 'and')}.`)
        : fail(`Needs a ${label(v.kinds)} filter; this train has none of them.`, { kind: 'add', itemKind: 'filter' });
    }
    return missing.length
      ? fail(`Needs ${label(v.kinds)} filters; this train lacks ${list(missing.map(FILTER_LABEL), 'and')}.`, { kind: 'add', itemKind: 'filter' })
      : pass(`This train has ${label(v.kinds)}.`);
  },

  mono: (_v, ctx) =>
    ctx.summary.colour === 'mono'
      ? pass('This train has a mono camera.')
      : fail('Needs a mono camera; this train has a colour (OSC) camera.', { kind: 'add', itemKind: 'camera' }),

  imageScale: (v, ctx) => {
    const s = ctx.summary.imageScaleArcsecPerPx;
    const range = v.minArcsecPerPx !== undefined && v.maxArcsecPerPx !== undefined
      ? `${n(v.minArcsecPerPx)}–${n(v.maxArcsecPerPx)} "/px`
      : v.minArcsecPerPx !== undefined ? `at least ${n(v.minArcsecPerPx)} "/px` : `at most ${n(v.maxArcsecPerPx!)} "/px`;
    const ok = (v.minArcsecPerPx === undefined || s >= v.minArcsecPerPx) && (v.maxArcsecPerPx === undefined || s <= v.maxArcsecPerPx);
    return ok ? pass(`Image scale ${n(s)} "/px is within ${range}.`) : fail(`Needs an image scale of ${range}; this train gives ${n(s)} "/px.`);
  },

  fovMin: (v, ctx) => {
    const short = Math.min(ctx.summary.fovArcmin.width, ctx.summary.fovArcmin.height);
    return short >= v.arcmin
      ? pass(`Field of view ${n(short, 1)}′ on the shorter side (needs ${n(v.arcmin, 1)}′).`)
      : fail(`Needs a field of view of at least ${n(v.arcmin, 1)}′; this train gives ${n(short, 1)}′ on the shorter side.`);
  },

  apertureMin: (v, ctx) => {
    const o = optics(ctx);
    if (!o) return unknown('The optics of this train are missing.', { kind: 'add', itemKind: 'optics' });
    return o.apertureMm >= v.mm
      ? pass(`Aperture ${n(o.apertureMm, 0)} mm (needs ${n(v.mm, 0)} mm).`)
      : fail(`Needs an aperture of at least ${n(v.mm, 0)} mm; this train has ${n(o.apertureMm, 0)} mm.`);
  },

  limitingMag: (v, ctx) => {
    const lm = ctx.summary.limitingMagnitude;
    if (lm.value === UNKNOWN) {
      const first = lm.missing[0];
      const fix = first === 'skyBrightness' ? siteFix(ctx, 'sqm') : first === 'seeingArcsec' ? siteFix(ctx, 'seeingArcsec') : first ? camFix(ctx, first) : undefined;
      const what = list(lm.missing.map((m) => (m === 'skyBrightness' ? SITE_FIELD_LABEL.sqm! : SITE_FIELD_LABEL[m] ?? `the camera's ${CAMERA_FIELD_LABEL[m] ?? m}`)), 'and');
      return unknown(`Needs a limiting magnitude of ${n(v.mag, 1)}; it can't be estimated without ${what}: add it.`, fix);
    }
    const diff = lm.value - v.mag;
    if (Math.abs(diff) <= LIMITING_MAG_BORDERLINE) {
      return unknown(`Needs a limiting magnitude of ${n(v.mag, 1)}; this train's estimate is ${n(lm.value, 1)}, too close to call (borderline, estimated).`);
    }
    return diff > 0
      ? pass(`Estimated limiting magnitude ${n(lm.value, 1)} (needs ${n(v.mag, 1)}).`)
      : fail(`Needs a limiting magnitude of ${n(v.mag, 1)}; this train's estimate is ${n(lm.value, 1)}.`);
  },

  timing: (v, ctx) => {
    const t = ctx.summary.timing;
    const want = `${TIMING_LABEL[v.minClass]}${v.maxMs !== undefined ? ` (±${n(v.maxMs, 3)} ms or better)` : ''}`;
    if (t.class === UNKNOWN) return unknown(`Needs ${want}; your camera's timing isn't recorded: add it.`, camFix(ctx, 'timing'));
    const rank = (c: string) => TIMING_CLASSES.indexOf(c as (typeof TIMING_CLASSES)[number]);
    if (rank(t.class) < rank(v.minClass)) {
      return fail(`Needs ${want}; this train has ${TIMING_LABEL[t.class]}.`, { kind: 'add', itemKind: 'timing-device' });
    }
    if (v.maxMs !== undefined) {
      if (t.accuracyMs === UNKNOWN) {
        return unknown(`Needs ${want}; the accuracy of your ${t.source === 'timing-device' ? 'timing device' : "camera's timing"} isn't recorded: add it.`,
          t.source === 'timing-device' && ctx.train.timingId ? { kind: 'item', itemId: ctx.train.timingId, field: 'accuracyMs' } : camFix(ctx, 'timingAccuracyMs'));
      }
      if (t.accuracyMs > v.maxMs) return fail(`Needs ${want}; this train's timing is ±${n(t.accuracyMs, 3)} ms.`, { kind: 'add', itemKind: 'timing-device' });
      return pass(`This train has ${TIMING_LABEL[t.class]} (±${n(t.accuracyMs, 3)} ms).`);
    }
    return pass(`This train has ${TIMING_LABEL[t.class]}.`);
  },

  maxExposure: (v, ctx) => {
    const m = ctx.summary.speed.minExposureS;
    if (m === UNKNOWN) return unknown(`Needs exposures of ${n(v.s, 4)} s or shorter; your camera's shortest exposure isn't recorded: add it.`, camFix(ctx, 'minExposureS'));
    return m <= v.s
      ? pass(`Your camera's shortest exposure is ${n(m, 6)} s (needs ${n(v.s, 4)} s).`)
      : fail(`Needs exposures of ${n(v.s, 4)} s or shorter; your camera's shortest is ${n(m, 6)} s.`, { kind: 'add', itemKind: 'camera' });
  },

  frameRate: (v, ctx) => {
    const { maxFps, maxFpsRoi } = ctx.summary.speed;
    const known = [maxFps, maxFpsRoi].filter((x): x is number => x !== UNKNOWN);
    const best = known.length ? Math.max(...known) : undefined;
    if (best !== undefined && best >= v.fps) {
      return pass(`Your camera reaches ${n(best, 1)} fps${best === maxFpsRoi && best !== maxFps ? ' with a region of interest' : ''} (needs ${n(v.fps, 1)}).`);
    }
    if (known.length === 2) return fail(`Needs ${n(v.fps, 1)} fps; your camera reaches ${n(best!, 1)} fps.`, { kind: 'add', itemKind: 'camera' });
    const field = maxFps === UNKNOWN ? 'maxFps' : 'maxFpsRoi';
    return unknown(`Needs ${n(v.fps, 1)} fps; your camera's ${field === 'maxFps' ? 'full-frame' : 'region-of-interest'} frame rate isn't recorded: add it.`, camFix(ctx, field));
  },

  globalShutter: (_v, ctx) => {
    const s = ctx.summary.speed.shutter;
    if (s === UNKNOWN) return unknown("Needs a global shutter; your camera's shutter type isn't recorded: add it.", camFix(ctx, 'shutter'));
    return s === 'global' ? pass('Your camera has a global shutter.') : fail('Needs a global shutter; your camera has a rolling shutter.', { kind: 'add', itemKind: 'camera' });
  },

  video: (_v, ctx) => {
    const vid = ctx.summary.speed.video;
    if (vid === UNKNOWN) return unknown("Needs video recording (SER/AVI); whether your camera records video isn't recorded: add it.", camFix(ctx, 'video'));
    return vid ? pass('Your camera records video.') : fail("Needs video recording (SER/AVI); your camera doesn't record video.", { kind: 'add', itemKind: 'camera' });
  },

  spectroscopy: (v, ctx) => {
    const sp = ctx.summary.spectroscopy;
    const range = v.minNm !== undefined || v.maxNm !== undefined ? ` covering ${v.minNm ?? '…'}–${v.maxNm ?? '…'} nm` : '';
    const want = `a spectrograph with R ≥ ${n(v.minResolvingPower, 0)}${range}`;
    if (sp === 'none') return fail(`Needs ${want}; this train has none.`, { kind: 'add', itemKind: 'spectrograph' });
    if (sp.resolvingPower < v.minResolvingPower) return fail(`Needs ${want}; this train's spectrograph has R = ${n(sp.resolvingPower, 0)}.`);
    if ((v.minNm !== undefined && sp.minNm > v.minNm) || (v.maxNm !== undefined && sp.maxNm < v.maxNm)) {
      return fail(`Needs ${want}; this train's spectrograph covers ${n(sp.minNm, 0)}–${n(sp.maxNm, 0)} nm.`);
    }
    return pass(`This train's spectrograph has R = ${n(sp.resolvingPower, 0)} and covers ${n(sp.minNm, 0)}–${n(sp.maxNm, 0)} nm.`);
  },

  nonSidereal: (_v, ctx) => {
    const ns = ctx.summary.automation.nonSidereal;
    if (ns === UNKNOWN) return unknown("Needs a mount that tracks comets and asteroids; whether yours can isn't recorded: add it.", mountFix(ctx, 'nonSidereal'));
    return ns ? pass('Your mount tracks at non-sidereal rates.') : fail("Needs a mount that tracks comets and asteroids; yours doesn't.", { kind: 'add', itemKind: 'mount' });
  },

  autoguiding: (_v, ctx) =>
    ctx.summary.automation.guided ? pass('This train is autoguided.') : fail('Needs autoguiding; this train has no guider.', { kind: 'add', itemKind: 'guider' }),

  unattended: (_v, ctx) => {
    const u = ctx.summary.automation.unattended;
    if (u === UNKNOWN) return unknown("Needs unattended operation; whether this train can run unattended isn't recorded: add it.", { kind: 'train', trainId: ctx.train.id, field: 'unattended' });
    return u ? pass('This train can run unattended.') : fail("Needs unattended operation; this train can't run without you.", { kind: 'train', trainId: ctx.train.id, field: 'unattended' });
  },

  skyQuality: (v, ctx) => {
    // Each criterion is decided on its own, then they are or-ed: any pass passes, else any unknown is unknown.
    // A criterion without its own measurement uses the other through the representative Bortle → SQM table
    // (BORTLE_TO_SQM): Bortle from an SQM reading is decided; SQM from a Bortle class within 0.5 is too close.
    const { bortle, sqm } = ctx.site;
    const want = list([v.bortleMax !== undefined ? `Bortle ${v.bortleMax} or darker` : '', v.sqmMin !== undefined ? `SQM ${n(v.sqmMin, 2)} or more` : ''].filter(Boolean), 'or');
    if (bortle === undefined && sqm === undefined) return unknown(`Needs ${want}; your site's sky quality isn't recorded: add it.`, siteFix(ctx, 'sqm'));
    const have = [bortle !== undefined ? `Bortle ${bortle}` : '', sqm !== undefined ? `SQM ${n(sqm, 2)}` : ''].filter(Boolean).join(', ');
    const outcomes: Outcome[] = [];
    if (v.bortleMax !== undefined) {
      outcomes.push(bortle !== undefined ? (bortle <= v.bortleMax ? 'pass' : 'fail') : sqm! >= BORTLE_TO_SQM[v.bortleMax]! ? 'pass' : 'fail');
    }
    if (v.sqmMin !== undefined) {
      if (sqm !== undefined) outcomes.push(sqm >= v.sqmMin ? 'pass' : 'fail');
      else {
        const est = BORTLE_TO_SQM[bortle!]!;
        outcomes.push(est >= v.sqmMin + 0.5 ? 'pass' : est <= v.sqmMin - 0.5 ? 'fail' : 'unknown');
      }
    }
    if (outcomes.includes('pass')) return pass(`Your site is ${have} (needs ${want}).`);
    if (outcomes.includes('unknown')) return unknown(`Needs ${want}; your site is ${have}, too close to call without an SQM reading: add it.`, siteFix(ctx, 'sqm'));
    return fail(`Needs ${want}; your site is ${have}.`);
  },

  mpcCode: (_v, ctx) =>
    ctx.site.mpcCode ? pass(`Your site has MPC code ${ctx.site.mpcCode}.`) : unknown("Needs a Minor Planet Center observatory code; your site's isn't recorded: add it.", siteFix(ctx, 'mpcCode')),

  aavsoCode: (_v, ctx) =>
    ctx.profile.aavsoCode ? pass(`Your AAVSO observer code is ${ctx.profile.aavsoCode}.`) : unknown("Needs an AAVSO observer code; yours isn't recorded: add it to your profile.", { kind: 'profile', field: 'aavsoCode' }),

  occultationPath: (_v, ctx) => {
    const path = ctx.request.location?.path;
    if (!path) return fail('This request has no path.');
    const p = { lat: ctx.site.location.latitude, lon: ctx.site.location.longitude };
    const d = distanceToLineKm(p, path.centreLine);
    const off = d - path.halfWidthKm;
    if (off <= 0) return pass(`Your site is inside the path, ${n(d, 0)} km from its centre line (half-width ${n(path.halfWidthKm, 0)} km).`);
    const unc = path.uncertaintyKm ?? 0;
    if (off <= unc) return pass(`Your site is ${n(off, 0)} km outside the path, within its ${n(unc, 0)} km uncertainty.`);
    const needKm = off - unc;
    const portable = ctx.summary.automation.portable;
    const out = `Your site is ${n(off, 0)} km outside the path`;
    if (portable === false) return fail(`${out}, and your mount isn't portable.`);
    if (portable === UNKNOWN) return unknown(`${out}; whether your mount is portable isn't recorded: add it.`, mountFix(ctx, 'portable'));
    const travel = ctx.profile.travelKm;
    if (travel === undefined) return unknown(`${out}; how far you'd travel isn't recorded: add it to your profile.`, { kind: 'profile', field: 'travelKm' });
    return travel >= needKm
      ? pass(`${out}, within your ${n(travel, 0)} km travel distance with a portable mount.`)
      : fail(`${out}, beyond your ${n(travel, 0)} km travel distance.`, { kind: 'profile', field: 'travelKm' });
  },

  region: (_v, ctx) => {
    const box = ctx.request.location?.region;
    if (!box) return fail('This request has no region.');
    return inRegion({ lat: ctx.site.location.latitude, lon: ctx.site.location.longitude }, box)
      ? pass('Your site is inside the requested region.')
      : fail(`Needs a site between latitudes ${box.latMin}° and ${box.latMax}° and longitudes ${box.lonMin}° and ${box.lonMax}°; yours is outside.`);
  },

  availability: (_v, ctx) => {
    const a = ctx.profile.availability;
    if (!a) return unknown("Your availability isn't recorded: add it to your profile.", { kind: 'profile', field: 'availability' });
    const dates = candidateDates(ctx);
    const free = dates.filter((d) => a.weekdays.includes(weekday(d)) && !a.blackouts.some((b) => d >= b.start && d <= b.end));
    return free.length
      ? pass(`You're available on ${free.length === dates.length ? 'every' : `${free.length} of the ${dates.length}`} date${dates.length === 1 ? '' : 's'} this request covers.`)
      : fail("You aren't available on any date this request covers.", { kind: 'profile', field: 'availability' });
  },
};

// ------------------------------------------------------------ availability dates

const DAY_MS = 86_400_000;
const weekday = (isoDate: string) => new Date(`${isoDate}T00:00:00Z`).getUTCDay();

/** The local date (site time zone) of an instant, as YYYY-MM-DD; UTC if the zone is unknown to the runtime. */
export function localDate(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

/** The evening dates (site time zone) a request's time covers, capped at 400. */
function candidateDates(ctx: EvalContext): string[] {
  const t = ctx.request.time;
  const out = new Set<string>();
  const addRange = (from: number, to: number) => {
    for (let ms = from; ms <= to && out.size < 400; ms += DAY_MS) out.add(localDate(ms, ctx.site.timeZone));
    out.add(localDate(to, ctx.site.timeZone));
  };
  if (t.mode === 'windows') {
    for (const w of t.windows) addRange(Date.parse(w.startUtc), Date.parse(w.endUtc));
  } else if (t.mode === 'campaign') {
    for (let ms = Date.parse(`${t.startDate}T00:00:00Z`), end = Date.parse(`${t.endDate}T00:00:00Z`); ms <= end && out.size < 400; ms += DAY_MS) {
      out.add(new Date(ms).toISOString().slice(0, 10));
    }
  } else {
    const pub = ctx.request.publishedAt ? Date.parse(ctx.request.publishedAt) : ctx.now;
    const start = Math.max(ctx.now, pub);
    addRange(start, Math.min(Date.parse(t.untilUtc), pub + t.withinHours * 3_600_000));
  }
  return [...out].sort();
}

/** Evaluates one requirement. */
export function evaluateRequirement<K extends RequirementKey>(key: K, value: RequirementValue[K], ctx: EvalContext): Evaluation {
  return (REGISTRY[key] as Evaluator<K>)(value, ctx);
}
