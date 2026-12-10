// SPDX-License-Identifier: Apache-2.0
// Validation of a science request (docs/design/science-requests.md §3). Returns every field error at once,
// keyed by path ("targets.0.raDeg", "requirements.2.value.fps"). Text is trimmed and empty optional values are
// dropped; unknown keys are ignored. Numbers must be real numbers (not strings).
// Codes: required, invalid, too_long, too_low, too_high, too_many, duplicate, not_allowed.
import { FILTER_KINDS, TIMING_CLASSES } from '../equipment/types.ts';
import {
  CADENCE_KINDS, CREDIT_KINDS, DARKNESS, EXTERNAL_REPORTS, FILTER_MATCH, PRIORITIES, REQUIREMENT_KEYS, SCIENCE_CASES,
  STRENGTHS, TIME_MODES,
  type FieldErrors, type Requirement, type RequirementKey, type RequestInput, type Validation,
} from './types.ts';

export const REQUEST_LIMITS = {
  title: 120, summary: 2000, programName: 120, url: 300, creditDetail: 500, formatNotes: 1000,
  observersWantedMax: 200, targets: 50, targetName: 100, band: 20, targetNotes: 1000, links: 5, linkLabel: 80,
  windows: 100, windowDays: 14, campaignDays: 366, asapHoursMax: 720, asapUntilDays: 60,
  pathPoints: 500, pathHalfWidthKmMax: 2000, pathUncertaintyKmMax: 2000,
  /** Requests may not be valid more than this many days ahead (windows, campaign end). */
  aheadDays: 3 * 366,
} as const;

type Raw = Record<string, unknown>;

const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_LONG = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;
const DAY_MS = 86_400_000;

const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isMissing = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());

/** An absolute https:// URL with a host and no credentials. */
export function isHttpsUrl(value: string): boolean {
  if (value.length > REQUEST_LIMITS.url || !/^https:\/\//i.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.includes('.') && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Milliseconds of an ISO date (UTC midnight), or NaN. */
export function dateMs(s: string): number {
  if (!ISO_DATE.test(s)) return NaN;
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s ? ms : NaN;
}

/** Milliseconds of an ISO UTC instant ("…Z"), or NaN. */
export function instantMs(s: string): number {
  if (!ISO_INSTANT.test(s)) return NaN;
  const ms = Date.parse(s);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s.slice(0, 10) ? ms : NaN;
}

/** A small reader over one object that records errors under a path prefix. */
class Reader {
  readonly raw: Raw;
  readonly prefix: string;
  readonly errors: FieldErrors;
  constructor(raw: unknown, prefix: string, errors: FieldErrors) {
    this.raw = isRecord(raw) ? raw : {};
    this.prefix = prefix;
    this.errors = errors;
  }
  path(key: string): string {
    return this.prefix ? `${this.prefix}.${key}` : key;
  }
  err(key: string, code: string): undefined {
    this.errors[this.path(key)] ??= code;
    return undefined;
  }
  text(key: string, max: number, required = false, long = false): string | undefined {
    const v = this.raw[key];
    if (isMissing(v)) return required ? this.err(key, 'required') : undefined;
    if (typeof v !== 'string') return this.err(key, 'invalid');
    const t = v.trim();
    if ((long ? CONTROL_LONG : CONTROL).test(t)) return this.err(key, 'invalid');
    if (t.length > max) return this.err(key, 'too_long');
    return t;
  }
  url(key: string, required = false): string | undefined {
    const t = this.text(key, REQUEST_LIMITS.url, required);
    if (t === undefined) return undefined;
    return isHttpsUrl(t) ? t : this.err(key, 'invalid');
  }
  num(key: string, min: number, max: number, required = false, opts: { int?: boolean; exclusiveMin?: boolean } = {}): number | undefined {
    const v = this.raw[key];
    if (v === undefined || v === null) return required ? this.err(key, 'required') : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v) || (opts.int && !Number.isInteger(v))) return this.err(key, 'invalid');
    if (v < min || (opts.exclusiveMin && v === min)) return this.err(key, 'too_low');
    if (v > max) return this.err(key, 'too_high');
    return v;
  }
  choice<T extends string>(key: string, values: readonly T[], required = false): T | undefined {
    const v = this.raw[key];
    if (isMissing(v)) return required ? this.err(key, 'required') : undefined;
    return values.includes(v as T) ? (v as T) : this.err(key, 'invalid');
  }
  isTrue(key: string): true | undefined {
    return this.raw[key] === true ? true : this.err(key, this.raw[key] === undefined ? 'required' : 'invalid');
  }
  date(key: string, required = false): string | undefined {
    const v = this.raw[key];
    if (isMissing(v)) return required ? this.err(key, 'required') : undefined;
    return typeof v === 'string' && Number.isFinite(dateMs(v)) ? v : this.err(key, 'invalid');
  }
  instant(key: string, required = false): string | undefined {
    const v = this.raw[key];
    if (isMissing(v)) return required ? this.err(key, 'required') : undefined;
    return typeof v === 'string' && Number.isFinite(instantMs(v)) ? new Date(instantMs(v)).toISOString() : this.err(key, 'invalid');
  }
  list(key: string, max: number, required = false): unknown[] | undefined {
    const v = this.raw[key];
    if (v === undefined || v === null || (Array.isArray(v) && v.length === 0)) return required ? this.err(key, 'required') : undefined;
    if (!Array.isArray(v)) return this.err(key, 'invalid');
    if (v.length > max) return this.err(key, 'too_many');
    return v;
  }
  object(key: string, required = false): Reader | undefined {
    const v = this.raw[key];
    if (v === undefined || v === null) return required ? this.err(key, 'required') : undefined;
    if (!isRecord(v)) return this.err(key, 'invalid');
    return new Reader(v, this.path(key), this.errors);
  }
}

/** Drops undefined values so that stored requests carry only what was entered. */
function compact<T extends Raw>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

// ------------------------------------------------------------ requirement values

/** Validates a requirement's value; returns the cleaned value, or undefined with errors recorded. */
function requirementValue(key: RequirementKey, r: Reader): unknown {
  switch (key) {
    case 'visibility': case 'mono': case 'globalShutter': case 'video': case 'nonSidereal': case 'autoguiding':
    case 'unattended': case 'mpcCode': case 'aavsoCode': case 'occultationPath': case 'region': case 'availability':
      return r.isTrue('value'); // flags: `value: true`
  }
  const v = r.object('value', true);
  if (!v) return undefined;
  const any = (...vals: unknown[]) => (vals.every((x) => x !== undefined) ? true : undefined);
  switch (key) {
    case 'filters': {
      const match = v.choice('match', FILTER_MATCH, true);
      const list = v.list('kinds', FILTER_KINDS.length + 1, true);
      const kinds: string[] = [];
      list?.forEach((k, i) => {
        if (k !== 'clear' && !FILTER_KINDS.includes(k as never)) v.err(`kinds.${i}`, 'invalid');
        else if (kinds.includes(k as string)) v.err(`kinds.${i}`, 'duplicate');
        else kinds.push(k as string);
      });
      return any(match, list) && { match, kinds };
    }
    case 'imageScale': {
      const min = v.num('minArcsecPerPx', 0.01, 100);
      const max = v.num('maxArcsecPerPx', 0.01, 100);
      if (v.raw.minArcsecPerPx === undefined && v.raw.maxArcsecPerPx === undefined) return v.err('minArcsecPerPx', 'required');
      if (min !== undefined && max !== undefined && min > max) return v.err('maxArcsecPerPx', 'too_low');
      return compact({ minArcsecPerPx: min, maxArcsecPerPx: max });
    }
    case 'fovMin': { const a = v.num('arcmin', 0.1, 6000, true, { exclusiveMin: true }); return a === undefined ? undefined : { arcmin: a }; }
    case 'apertureMin': { const a = v.num('mm', 10, 2000, true); return a === undefined ? undefined : { mm: a }; }
    case 'limitingMag': { const m = v.num('mag', -5, 30, true); return m === undefined ? undefined : { mag: m }; }
    case 'timing': {
      const minClass = v.choice('minClass', TIMING_CLASSES.filter((c) => c !== 'none'), true);
      const maxMs = v.num('maxMs', 0.001, 60000);
      return minClass === undefined ? undefined : compact({ minClass, maxMs });
    }
    case 'maxExposure': { const s = v.num('s', 0.000001, 3600, true); return s === undefined ? undefined : { s }; }
    case 'frameRate': { const f = v.num('fps', 0.1, 100000, true); return f === undefined ? undefined : { fps: f }; }
    case 'spectroscopy': {
      const r0 = v.num('minResolvingPower', 10, 1_000_000, true);
      const minNm = v.num('minNm', 100, 3000);
      const maxNm = v.num('maxNm', 100, 3000);
      if (minNm !== undefined && maxNm !== undefined && minNm >= maxNm) return v.err('maxNm', 'too_low');
      return r0 === undefined ? undefined : compact({ minResolvingPower: r0, minNm, maxNm });
    }
    case 'skyQuality': {
      const bortleMax = v.num('bortleMax', 1, 9, false, { int: true });
      const sqmMin = v.num('sqmMin', 15, 23);
      if (v.raw.bortleMax === undefined && v.raw.sqmMin === undefined) return v.err('bortleMax', 'required');
      return compact({ bortleMax, sqmMin });
    }
  }
  return undefined;
}

// ------------------------------------------------------------ the request

/**
 * Validates a request as a researcher writes it (§3). `now` (ms) bounds how far ahead times may be; times in the
 * past are allowed (a draft may be old; expiry is T-063's), except that a window must end after it starts.
 */
export function validateRequest(input: unknown, now: number = Date.now()): Validation<RequestInput> {
  const errors: FieldErrors = {};
  const r = new Reader(input, '', errors);
  const horizonMs = now + REQUEST_LIMITS.aheadDays * DAY_MS;

  const title = r.text('title', REQUEST_LIMITS.title, true);
  const scienceCase = r.choice('scienceCase', SCIENCE_CASES, true);
  const summary = r.text('summary', REQUEST_LIMITS.summary, true, true);

  const programR = r.object('program');
  const program = programR && compact({ name: programR.text('name', REQUEST_LIMITS.programName, true), url: programR.url('url') });

  const creditR = r.object('credit', true);
  const credit = creditR && compact({ kind: creditR.choice('kind', CREDIT_KINDS, true), detail: creditR.text('detail', REQUEST_LIMITS.creditDetail, false, true) });

  const deliveryR = r.object('delivery', true);
  let delivery: Raw | undefined;
  if (deliveryR) {
    const extR = deliveryR.object('externalReport');
    let externalReport: Raw | undefined;
    if (extR) {
      const kind = extR.choice('kind', EXTERNAL_REPORTS, true);
      const url = extR.url('url', kind === 'url');
      externalReport = compact({ kind, url });
    }
    delivery = compact({ externalReport, formatNotes: deliveryR.text('formatNotes', REQUEST_LIMITS.formatNotes, false, true) });
  }

  const reportBy = r.date('reportBy');
  const observersWanted = r.num('observersWanted', 1, REQUEST_LIMITS.observersWantedMax, true, { int: true });
  const priority = r.choice('priority', PRIORITIES) ?? 'normal';
  // A Custom request may ask for a light curve (photometry.md decision 1; T-104); other cases decide by themselves.
  let photometry: true | undefined;
  if (r.raw.photometry !== undefined && r.raw.photometry !== null && r.raw.photometry !== false) {
    if (r.raw.photometry !== true) r.err('photometry', 'invalid');
    else if (scienceCase !== 'custom') r.err('photometry', 'not_allowed');
    else photometry = true;
  }

  // Targets
  const targets = (r.list('targets', REQUEST_LIMITS.targets, true) ?? []).map((raw, i) => {
    const t = new Reader(raw, `targets.${i}`, errors);
    if (!isRecord(raw)) t.errors[`targets.${i}`] = 'invalid';
    const magMin = t.num('magMin', -30, 35);
    const magMax = t.num('magMax', -30, 35);
    if (magMin !== undefined && magMax !== undefined && magMin > magMax) t.err('magMax', 'too_low');
    const links = (t.list('links', REQUEST_LIMITS.links) ?? []).map((lr, j) => {
      const l = new Reader(lr, t.path(`links.${j}`), errors);
      return { label: l.text('label', REQUEST_LIMITS.linkLabel, true), url: l.url('url', true) };
    });
    return compact({
      name: t.text('name', REQUEST_LIMITS.targetName, true),
      raDeg: t.num('raDeg', 0, 360, true),
      decDeg: t.num('decDeg', -90, 90, true),
      magMin, magMax,
      band: t.text('band', REQUEST_LIMITS.band),
      motionArcsecPerMin: t.num('motionArcsecPerMin', 0, 1_000_000),
      notes: t.text('notes', REQUEST_LIMITS.targetNotes, false, true),
      links: links.length ? links : undefined,
    });
  });
  for (const [i, t] of targets.entries()) if (t.raDeg === 360) errors[`targets.${i}.raDeg`] = 'too_high';

  // Time
  const timeR = r.object('time', true);
  let time: Raw | undefined;
  if (timeR) {
    const mode = timeR.choice('mode', TIME_MODES, true);
    if (mode === 'windows') {
      const windows = (timeR.list('windows', REQUEST_LIMITS.windows, true) ?? []).map((wr, i) => {
        const w = new Reader(wr, `time.windows.${i}`, errors);
        const startUtc = w.instant('startUtc', true);
        const endUtc = w.instant('endUtc', true);
        if (startUtc && endUtc) {
          const len = Date.parse(endUtc) - Date.parse(startUtc);
          if (len <= 0) w.err('endUtc', 'too_low');
          else if (len > REQUEST_LIMITS.windowDays * DAY_MS) w.err('endUtc', 'too_high');
          if (Date.parse(endUtc) > horizonMs) w.err('endUtc', 'too_high');
        }
        return { startUtc, endUtc };
      });
      const minContinuousMin = timeR.num('minContinuousMin', 1, REQUEST_LIMITS.windowDays * 1440, false, { int: true });
      if (minContinuousMin !== undefined && windows.length && windows.every((w) => w.startUtc && w.endUtc &&
          Date.parse(w.endUtc) - Date.parse(w.startUtc) < minContinuousMin * 60_000)) {
        timeR.err('minContinuousMin', 'too_high');
      }
      time = compact({ mode, windows, minContinuousMin });
    } else if (mode === 'campaign') {
      const startDate = timeR.date('startDate', true);
      const endDate = timeR.date('endDate', true);
      let nights: number | undefined;
      if (startDate && endDate) {
        nights = (dateMs(endDate) - dateMs(startDate)) / DAY_MS + 1;
        if (nights < 1) timeR.err('endDate', 'too_low');
        else if (nights > REQUEST_LIMITS.campaignDays) timeR.err('endDate', 'too_high');
        if (dateMs(endDate) > horizonMs) timeR.err('endDate', 'too_high');
      }
      const cR = timeR.object('cadence', true);
      let cadence: Raw | undefined;
      if (cR) {
        const kind = cR.choice('kind', CADENCE_KINDS, true);
        cadence = kind === 'interval' ? { kind, everyMin: cR.num('everyMin', 1, 1440, true, { int: true }) } : { kind };
      }
      const minNights = timeR.num('minNights', 1, REQUEST_LIMITS.campaignDays, true, { int: true });
      if (minNights !== undefined && nights !== undefined && nights >= 1 && minNights > nights) timeR.err('minNights', 'too_high');
      const minMinutesPerNight = timeR.num('minMinutesPerNight', 1, 1440, false, { int: true });
      time = compact({ mode, startDate, endDate, cadence, minNights, minMinutesPerNight });
    } else if (mode === 'asap') {
      const withinHours = timeR.num('withinHours', 1, REQUEST_LIMITS.asapHoursMax, true, { exclusiveMin: false });
      const untilUtc = timeR.instant('untilUtc', true);
      if (untilUtc && Date.parse(untilUtc) > now + REQUEST_LIMITS.asapUntilDays * DAY_MS) timeR.err('untilUtc', 'too_high');
      time = compact({ mode, withinHours, untilUtc });
    }
  }

  // Observing constraints
  const cR = r.object('constraints', true);
  const constraints = cR && compact({
    minAltitudeDeg: cR.num('minAltitudeDeg', 0, 89),
    maxAirmass: cR.num('maxAirmass', 1, 10),
    darkness: cR.choice('darkness', DARKNESS, true),
    moonMinSepDeg: cR.num('moonMinSepDeg', 0, 180),
    moonMaxIllumPct: cR.num('moonMaxIllumPct', 0, 100),
  });

  // Location constraints
  const lR = r.object('location');
  let location: Raw | undefined;
  if (lR) {
    const pR = lR.object('path');
    let path: Raw | undefined;
    if (pR) {
      const centreLine = (pR.list('centreLine', REQUEST_LIMITS.pathPoints, true) ?? []).map((pr, i) => {
        const p = new Reader(pr, pR.path(`centreLine.${i}`), errors);
        return { lat: p.num('lat', -90, 90, true), lon: p.num('lon', -180, 180, true) };
      });
      path = compact({
        centreLine,
        halfWidthKm: pR.num('halfWidthKm', 0, REQUEST_LIMITS.pathHalfWidthKmMax, true, { exclusiveMin: true }),
        uncertaintyKm: pR.num('uncertaintyKm', 0, REQUEST_LIMITS.pathUncertaintyKmMax),
      });
    }
    const gR = lR.object('region');
    let region: Raw | undefined;
    if (gR) {
      const latMin = gR.num('latMin', -90, 90, true);
      const latMax = gR.num('latMax', -90, 90, true);
      const lonMin = gR.num('lonMin', -180, 180, true);
      const lonMax = gR.num('lonMax', -180, 180, true);
      if (latMin !== undefined && latMax !== undefined && latMin >= latMax) gR.err('latMax', 'too_low');
      if (lonMin !== undefined && lonMax !== undefined && lonMin === lonMax) gR.err('lonMax', 'invalid');
      region = { latMin, latMax, lonMin, lonMax };
    }
    location = compact({ path, region });
    if (!path && !region) location = undefined;
  }

  // Requirements
  const seen = new Set<string>();
  const requirements = (r.list('requirements', REQUIREMENT_KEYS.length) ?? []).map((rr, i) => {
    const q = new Reader(rr, `requirements.${i}`, errors);
    const key = q.choice('key', REQUIREMENT_KEYS, true);
    const strength = q.choice('strength', STRENGTHS, true);
    if (key && seen.has(key)) q.err('key', 'duplicate');
    if (key) seen.add(key);
    const value = key ? requirementValue(key, q) : undefined;
    if (key === 'visibility' && strength === 'preferred') q.err('strength', 'not_allowed');
    if (key === 'availability' && strength === 'hard') q.err('strength', 'not_allowed');
    if (key === 'occultationPath' && !(location as { path?: unknown } | undefined)?.path) q.err('key', 'not_allowed');
    if (key === 'region' && !(location as { region?: unknown } | undefined)?.region) q.err('key', 'not_allowed');
    return { key, value, strength };
  });
  // A path or region is only useful with its requirement.
  if ((location as { path?: unknown } | undefined)?.path && !seen.has('occultationPath')) errors['location.path'] ??= 'not_allowed';
  if ((location as { region?: unknown } | undefined)?.region && !seen.has('region')) errors['location.region'] ??= 'not_allowed';

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: compact({
      title, scienceCase, photometry, summary, program, credit, delivery, reportBy, observersWanted, priority,
      targets, time, constraints, location, requirements,
    }) as unknown as RequestInput,
  };
}

/** The requirement with `key`, if the request lists it. */
export function findRequirement<K extends RequirementKey>(requirements: readonly Requirement[], key: K): Extract<Requirement, { key: K }> | undefined {
  return requirements.find((q) => q.key === key) as Extract<Requirement, { key: K }> | undefined;
}
