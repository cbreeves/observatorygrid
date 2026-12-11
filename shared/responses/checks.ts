// SPDX-License-Identifier: Apache-2.0
// Checks of an inspected file against its category and the request (docs/design/request-responses.md §6), as
// user-facing warnings shown to both parties, and whether a response can be submitted (§4).
import type { RequestFilter, ScienceRequest } from '../requests/types.ts';
import { FILTER_KINDS } from '../equipment/types.ts';
import type { Category, FileCategory, Inspection, ResponseFile, ResponseNight } from './model.ts';

export type WarningCode =
  | 'unreadable' | 'type-mismatch' | 'filter-not-requested' | 'filter-unknown' | 'exposure-too-long'
  | 'date-outside-night' | 'date-outside-windows' | 'location-present' | 'observer-present'
  | 'zip-executable' | 'zip-high-ratio' | 'zip-unsafe-path' | 'zip-too-many-entries';

export interface FileWarning {
  code: WarningCode;
  /** A user-facing sentence. */
  message: string;
  /** Submitting is refused while a file has a blocking warning. */
  blocking: boolean;
}

export interface CheckContext {
  request: Pick<ScienceRequest, 'time' | 'requirements'>;
  night: ResponseNight;
  /** The site's longitude (rounded is fine): narrows a date night to local noon to noon. */
  lonDeg?: number;
}

/** Slack around a request window for a frame's start time. */
export const WINDOW_SLACK_MS = 30 * 60 * 1000;
/** Slack around a local noon-to-noon night when the longitude is known (it is rounded to 1°). */
export const NIGHT_SLACK_MS = 60 * 60 * 1000;
const HOUR = 3600 * 1000;

const CATEGORY_LABEL: Record<Category, string> = {
  science: 'a science (light) frame', bias: 'a bias frame', dark: 'a dark frame', flat: 'a flat frame',
  'dark-flat': 'a dark-flat frame', other: 'other',
};

/** The frame type an `IMAGETYP` value names, if any ("Master Dark" → dark, "Light Frame" → science). */
export function frameTypeOf(imageType: string): Category | undefined {
  const t = imageType.toLowerCase().replace(/[^a-z]/g, '');
  if (t.includes('darkflat') || t.includes('flatdark')) return 'dark-flat';
  if (t.includes('bias') || t.includes('offset') || t === 'zero') return 'bias';
  if (t.includes('dark')) return 'dark';
  if (t.includes('flat')) return 'flat';
  if (t.includes('light') || t.includes('object') || t.includes('science')) return 'science';
  return undefined;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\s'’`"_\-/.()]/g, '');

/** Header filter names (normalized) → the request filter kinds they may mean. */
const FILTER_SYNONYMS: Record<string, RequestFilter[]> = (() => {
  const m: Record<string, RequestFilter[]> = {};
  const add = (kinds: RequestFilter[], ...names: string[]) => { for (const n of names) m[norm(n)] = [...(m[norm(n)] ?? []), ...kinds]; };
  for (const k of FILTER_KINDS) add([k], k);
  add(['clear'], 'clear');
  add(['L', 'clear'], 'l', 'lum', 'luminance');
  add(['clear', 'L'], 'c', 'cl', 'none', 'open', 'no filter', 'empty');
  add(['R', 'johnson-R', 'sloan-r'], 'r', 'red');
  add(['G', 'sloan-g'], 'g', 'green');
  add(['B', 'johnson-B'], 'b', 'blue');
  add(['Ha'], 'h-alpha', 'halpha', 'h alpha', 'hα');
  add(['OIII'], 'o3', 'o-iii');
  add(['SII'], 's2', 's-ii');
  add(['dual-band'], 'dual', 'duoband', 'duo band');
  add(['tri-band'], 'tri', 'triband');
  add(['uv-ir-cut'], 'uv/ir cut', 'uvir', 'ir cut', 'uv-ir block');
  add(['light-pollution'], 'lp', 'cls', 'lpr');
  add(['johnson-U', 'sloan-u'], 'u');
  add(['johnson-V'], 'v', 'bessel v', 'bessell v', 'johnson v');
  add(['johnson-B', 'B'], 'bessel b', 'bessell b', 'johnson b');
  add(['johnson-R', 'R'], 'rc', 'bessel r', 'bessell r', 'johnson r', 'cousins r');
  add(['johnson-I', 'sloan-i'], 'i', 'ic', 'bessel i', 'bessell i', 'johnson i', 'cousins i');
  add(['johnson-U'], 'bessel u', 'bessell u', 'johnson u');
  add(['sloan-u'], 'sloan u', 'su', 'up');
  add(['sloan-g'], 'sloan g', 'sg', 'gp');
  add(['sloan-r'], 'sloan r', 'sr', 'rp');
  add(['sloan-i'], 'sloan i', 'si', 'ip');
  add(['sloan-z'], 'sloan z', 'sz', 'zp', 'z');
  return m;
})();

/** The request filter kinds a header filter name may mean (empty when unrecognized). */
export const filterKindsOf = (filter: string): RequestFilter[] => [...new Set(FILTER_SYNONYMS[norm(filter)] ?? [])];

/** A FITS/ISO date-time as epoch ms (no zone means UTC); `undefined` without a time of day or if invalid. */
export function parseDateObs(s: string): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)(Z|[+-]\d{2}:?\d{2})?$/.exec(s.trim());
  if (!m) return undefined;
  const ms = Date.parse(`${m[1]}T${m[2]!.replace(/(\.\d{3})\d+$/, '$1')}${m[3] ?? 'Z'}`);
  return Number.isFinite(ms) ? ms : undefined;
}

/** The period (epoch ms) a response's night covers. */
export function nightPeriod(ctx: CheckContext): { start: number; end: number } | undefined {
  const { night, request } = ctx;
  if (night.kind === 'window') {
    const w = request.time.mode === 'windows' ? request.time.windows[night.index] : undefined;
    if (!w) return undefined;
    const start = Date.parse(w.startUtc);
    const end = Date.parse(w.endUtc);
    return Number.isFinite(start) && Number.isFinite(end) ? { start: start - WINDOW_SLACK_MS, end: end + WINDOW_SLACK_MS } : undefined;
  }
  const day = /^\d{4}-\d{2}-\d{2}$/.test(night.date) ? Date.parse(`${night.date}T00:00:00Z`) : NaN;
  if (!Number.isFinite(day)) return undefined;
  if (ctx.lonDeg !== undefined && Number.isFinite(ctx.lonDeg) && Math.abs(ctx.lonDeg) <= 180) {
    // Local noon on that date to local noon the next day.
    const noon = day + 12 * HOUR - (ctx.lonDeg / 15) * HOUR;
    return { start: noon - NIGHT_SLACK_MS, end: noon + 24 * HOUR + NIGHT_SLACK_MS };
  }
  // Any longitude: local noon at +180° (00:00 UTC that day) to local noon at −180° (00:00 UTC two days later).
  return { start: day, end: day + 48 * HOUR };
}

const fmtDate = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

/** Warnings for one file (§6), against its category and the request. */
export function checkFile(
  file: { category: FileCategory; inspection?: Inspection },
  ctx: CheckContext,
): FileWarning[] {
  const out: FileWarning[] = [];
  const warn = (code: WarningCode, message: string, blocking = false) => out.push({ code, message, blocking });
  const ins = file.inspection;
  if (!ins) return out;
  if (ins.status === 'error') {
    warn('unreadable', `We couldn't read this file's header: ${ins.message}`);
    return out;
  }
  if (ins.format === 'zip') {
    const f = ins.zip.flags;
    if (f.includes('executable')) warn('zip-executable', 'The zip contains programs or scripts, which are not accepted. Remove them and upload it again.', true);
    if (f.includes('high-ratio')) warn('zip-high-ratio', 'The zip contains entries that expand more than 100 times, which is not accepted.', true);
    if (f.includes('unsafe-path')) warn('zip-unsafe-path', 'The zip contains absolute paths or ".." in its paths.');
    if (f.includes('too-many-entries')) warn('zip-too-many-entries', 'The zip has more than 100 000 entries, too many to check.', true);
    return out;
  }
  if (!('properties' in ins)) return out;
  const p = ins.properties;
  const category = file.category;

  if (p.imageType && category !== 'other' && category !== 'archive') {
    const type = frameTypeOf(p.imageType);
    if (type && type !== category) {
      warn('type-mismatch', `The header says this is ${CATEGORY_LABEL[type]} ("${p.imageType}"), but it was uploaded as ${CATEGORY_LABEL[category]}.`);
    }
  }

  const filters = ctx.request.requirements.find((r) => r.key === 'filters');
  if (filters && filters.key === 'filters' && p.filter && (category === 'science' || category === 'flat')) {
    const kinds = filterKindsOf(p.filter);
    if (kinds.length === 0) {
      warn('filter-unknown', `We don't recognize the header's filter "${p.filter}"; check that it is one the request asks for.`);
    } else if (!kinds.some((k) => filters.value.kinds.includes(k))) {
      warn('filter-not-requested', `The header's filter "${p.filter}" is not among the request's filters (${filters.value.kinds.join(', ')}).`);
    }
  }

  const maxExposure = ctx.request.requirements.find((r) => r.key === 'maxExposure');
  if (maxExposure && maxExposure.key === 'maxExposure' && category === 'science' && p.exposureS !== undefined && p.exposureS > maxExposure.value.s + 1e-6) {
    warn('exposure-too-long', `The exposure (${p.exposureS} s) is longer than the request's maximum of ${maxExposure.value.s} s.`);
  }

  const at = p.dateObs === undefined ? undefined : parseDateObs(p.dateObs);
  if (at !== undefined && category !== 'other') {
    const period = nightPeriod(ctx);
    if (period && (at < period.start || at > period.end)) {
      warn('date-outside-night', `The capture time (${fmtDate(at)}) is outside the night this response covers.`);
    } else if (category === 'science' && ctx.night.kind === 'date' && ctx.request.time.mode === 'windows') {
      const inWindow = ctx.request.time.windows.some((w) =>
        at >= Date.parse(w.startUtc) - WINDOW_SLACK_MS && at <= Date.parse(w.endUtc) + WINDOW_SLACK_MS);
      if (!inWindow) warn('date-outside-windows', `The capture time (${fmtDate(at)}) is outside the request's time windows.`);
    }
  }

  if (ins.hasLocation) {
    warn('location-present', "The file's header contains the observing site's coordinates. The researcher will be able to see them.");
  }
  if (ins.hasObserver) {
    warn('observer-present', "The file's header contains an observer's name. The researcher will be able to see it.");
  }
  return out;
}

export interface SubmitCheck {
  ok: boolean;
  /** User-facing reasons submitting is refused. */
  reasons: string[];
}

/**
 * Whether a response can be submitted (§4): at least one file, and no zip that contains executables or entries
 * with ratio over 100. A zip whose directory hasn't been read yet, couldn't be read, or has too many entries to
 * check is refused too: its contents can't be shown to be safe. (Uploads in progress are the API's check.)
 */
export function canSubmit(files: readonly Pick<ResponseFile, 'name' | 'inspection'>[]): SubmitCheck {
  const reasons: string[] = [];
  if (files.length === 0) reasons.push('Upload at least one file.');
  for (const f of files) {
    const isZip = f.inspection?.format === 'zip' || f.name.toLowerCase().endsWith('.zip');
    if (!isZip) continue;
    const ins = f.inspection;
    if (!ins) { reasons.push(`"${f.name}" is still being checked.`); continue; }
    if (ins.status === 'error') { reasons.push(`We couldn't read the contents of "${f.name}": ${ins.message}`); continue; }
    if (ins.format !== 'zip') continue;
    if (ins.zip.flags.includes('executable')) reasons.push(`"${f.name}" contains programs or scripts.`);
    if (ins.zip.flags.includes('high-ratio')) reasons.push(`"${f.name}" contains entries that expand more than 100 times.`);
    if (ins.zip.flags.includes('too-many-entries')) reasons.push(`"${f.name}" has more than 100 000 entries.`);
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * How long after its upload a file without an inspection counts as failed (§6): inspection runs within seconds of
 * the object's arrival, and Lambda's two asynchronous retries are over within about three minutes.
 */
export const RECHECK_AFTER_MS = 10 * 60 * 1000;
/** The fewest milliseconds between two "Check again" calls for one file, and how many one file gets in all. */
export const RECHECK_INTERVAL_MS = 60 * 1000;
export const MAX_RECHECKS = 10;

/**
 * Whether the observer may ask for a file to be checked again (§6): its inspection failed. Either none was stored
 * RECHECK_AFTER_MS after the upload (an AWS error outlasted the retries), or the file couldn't be read (a reader
 * that has improved since, such as zips with prepended data, may read it now).
 */
export function canRecheck(f: Pick<ResponseFile, 'inspection' | 'uploadedAt'>, nowMs: number): boolean {
  if (f.inspection) return f.inspection.status === 'error';
  const uploaded = Date.parse(f.uploadedAt);
  return Number.isFinite(uploaded) && nowMs - uploaded >= RECHECK_AFTER_MS;
}
