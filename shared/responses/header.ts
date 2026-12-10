// SPDX-License-Identifier: Apache-2.0
// What the header readers (fits.ts, xisf.ts, ser.ts, adv.ts) return: the properties of
// docs/design/request-responses.md §6, and only the *presence* of values that could identify the observer
// (site coordinates, observer name). Those values are never copied out of the input (decision 3).

/** The header properties inspection keeps. Strings are cleaned (printable, trimmed, ≤ 70 characters). */
export interface HeaderProperties {
  /** `DATE-OBS` as written (FITS dates have no zone; they are UTC). */
  dateObs?: string;
  /** Seconds (`EXPTIME`, or `EXPOSURE`). */
  exposureS?: number;
  filter?: string;
  /** `IMAGETYP` (or `FRAME`) as written, e.g. "Light Frame". */
  imageType?: string;
  xBinning?: number;
  yBinning?: number;
  /** °C (`CCD-TEMP`). */
  ccdTempC?: number;
  width?: number;
  height?: number;
  /** A third axis (colour planes, or the frames of a cube). */
  planes?: number;
  /** FITS `BITPIX` (8, 16, 32, −32, −64). */
  bitpix?: number;
  /** The target (`OBJECT`): what was observed, not who or where. */
  object?: string;
  /** Frames combined into this one (`NCOMBINE`, `STACKCNT`): a master or a stack (frame-analysis.md §3.2). */
  combined?: number;
}

/** The fields every header reader returns. */
export interface HeaderPresence {
  /** Site coordinates are present (`SITELAT`, `SITELONG`, `OBSGEO-*`, …). The values are never returned. */
  hasLocation: boolean;
  /** An observer name is present (`OBSERVER`). The value is never returned. */
  hasObserver: boolean;
}

/** A structured reader failure: readers never throw on bad input. */
export interface ReadError {
  ok: false;
  /** Machine-readable, e.g. `not-fits`, `truncated`, `no-end`. */
  code: string;
  /** A short user-facing sentence. */
  message: string;
}

export const readError = (code: string, message: string): ReadError => ({ ok: false, code, message });

/** Header keywords that record the observing site. Matching cards are only noted as present. */
export const LOCATION_KEYWORDS: ReadonlySet<string> = new Set([
  'SITELAT', 'SITELONG', 'SITEELEV', 'OBSGEO-B', 'OBSGEO-L', 'OBSGEO-H', 'OBSGEO-X', 'OBSGEO-Y', 'OBSGEO-Z',
  'LAT-OBS', 'LONG-OBS', 'ALT-OBS', 'OBSLAT', 'OBSLONG', 'LATITUDE', 'LONGITUD',
]);

/** Header keywords that record the observer's name. */
export const OBSERVER_KEYWORDS: ReadonlySet<string> = new Set(['OBSERVER']);

const MAX_STRING = 70;

/** Printable ASCII and letters only, whitespace collapsed, ≤ 70 characters; `undefined` if nothing is left. */
export function cleanString(raw: string): string | undefined {
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_STRING).trim();
  return s === '' ? undefined : s;
}

/** A finite number within ±1e12 (header values outside that are nonsense), else `undefined`. */
export function cleanNumber(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= 1e12 ? raw : undefined;
}

/** A positive integer up to `max`, else `undefined`. */
export function cleanCount(raw: unknown, max = 1e9): number | undefined {
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && raw <= max ? raw : undefined;
}

/** A parsed FITS card value. */
export type CardValue = string | number | boolean | null;

/**
 * Parses the value part of a FITS card (columns 11–80), or an XISF `FITSKeyword` value: a quoted string ('' is a
 * quote), T/F, an integer or a real (Fortran `D` exponents allowed), or blank (null). Anything else is `undefined`.
 */
export function parseCardValue(field: string): CardValue | undefined {
  const s = field.trimStart();
  if (s.startsWith("'")) {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") { out += "'"; i++; continue; }
        return out.trimEnd();
      }
      out += s[i];
    }
    return undefined; // unterminated string
  }
  const value = s.split('/')[0]!.trim();
  if (value === '') return null;
  if (value === 'T') return true;
  if (value === 'F') return false;
  if (/^[+-]?(\d+\.?\d*|\.\d+)([EeDd][+-]?\d+)?$/.test(value)) {
    const n = Number(value.replace(/[Dd]/, 'E'));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/**
 * Collects the §6 properties from keyword → value pairs (FITS cards or XISF `FITSKeyword`s). Later values win only
 * where earlier ones were missing, so call it with the primary header first.
 */
export function propertiesFromKeywords(get: (keyword: string) => CardValue | undefined, into: HeaderProperties = {}): HeaderProperties {
  const str = (...keys: string[]) => {
    for (const k of keys) {
      const v = get(k);
      if (typeof v === 'string') { const c = cleanString(v); if (c) return c; }
    }
    return undefined;
  };
  const num = (...keys: string[]) => {
    for (const k of keys) { const v = cleanNumber(get(k)); if (v !== undefined) return v; }
    return undefined;
  };
  const p = into;
  p.dateObs ??= str('DATE-OBS');
  p.exposureS ??= nonNegative(num('EXPTIME', 'EXPOSURE'));
  p.filter ??= str('FILTER');
  p.imageType ??= str('IMAGETYP', 'FRAME');
  p.xBinning ??= cleanCount(num('XBINNING'), 64);
  p.yBinning ??= cleanCount(num('YBINNING'), 64);
  p.ccdTempC ??= num('CCD-TEMP');
  p.object ??= str('OBJECT');
  p.combined ??= cleanCount(num('NCOMBINE', 'STACKCNT'));
  return p;
}

const nonNegative = (n: number | undefined) => (n !== undefined && n >= 0 ? n : undefined);

/** Drops `undefined` fields so results compare and serialize cleanly. */
export function compact<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}
