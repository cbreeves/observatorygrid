// SPDX-License-Identifier: Apache-2.0
// Photometry results (docs/design/photometry.md §3, §4; T-104): the rows and summary the photometry task writes
// (analysis/frame_analysis/photometry_task.py), which science cases get them, and the AAVSO Extended File Format
// export. Shared by the API (GET /api/responses/{id}/photometry) and the site (the light curve and its exports,
// T-105).
import type { ScienceCase } from '../requests/types.ts';

export const PHOTOMETRY_SCHEMA_VERSION = 1;

/** Which requests get photometry (decision 1): transits, variable stars, and Custom requests that ask for it. */
export const PHOTOMETRY_CASES = ['transit', 'variable', 'custom'] as const;
export type PhotometryCase = (typeof PHOTOMETRY_CASES)[number];

/** The photometry a request's science case asks for, or undefined. */
export function photometryCaseOf(request: { scienceCase: ScienceCase; photometry?: boolean | undefined }): PhotometryCase | undefined {
  if (request.scienceCase === 'exoplanet-transit') return 'transit';
  if (request.scienceCase === 'variable-stars') return 'variable';
  if (request.scienceCase === 'custom' && request.photometry === true) return 'custom';
  return undefined;
}

/** `photometryStatus` on the response: running, then done (some series measured), failed (none), none (nothing to measure). */
export const PHOTOMETRY_STATUSES = ['running', 'done', 'failed', 'none'] as const;
export type PhotometryStatus = (typeof PHOTOMETRY_STATUSES)[number];

/** Why a frame is not used: the analysis's quality flags, then the photometry's own reasons. */
export const PHOTOMETRY_EXCLUSIONS = [
  'clouds', 'trail', 'elongated', 'drift', 'focus', 'duplicate',
  'not-registered', 'target-saturated', 'target-not-measured', 'no-time', 'unreadable', 'not-measured',
] as const;

/** Where a frame's time comes from (decision 4): DATE-OBS + EXPTIME/2, DATE-OBS alone, or the video's timestamps. */
export const TIME_SOURCES = ['date-obs-mid-exposure', 'date-obs-no-exposure', 'ser-trailer', 'adv-utc'] as const;

/** How flux errors were computed: the CCD equation with the header's gain, a gain estimated from the sky, or 1 e⁻/ADU. */
export const ERROR_MODELS = ['ccd-equation-header-gain', 'poisson-background-estimate', 'assumed-gain-1'] as const;

/**
 * One frame of one series (stored as `PHOT#<responseId>#<series>#<n>`, n in time order). Fluxes in ADU of the
 * photometry image (the green channel of a colour mosaic); `relativeFlux` is target ÷ ensemble, normalized to the
 * median of the used frames; `mag` only when catalogue comparison magnitudes exist (catalogue zero point, not
 * colour-transformed).
 */
export interface PhotometryRow {
  series: number;
  n: number;
  fileId: string;
  name: string | null;
  entry: string | null;
  part: string | null;
  index: number | null;
  videoFrame: number | null;
  /** Mid-exposure, ISO 8601 UTC. */
  utc: string | null;
  jdUtc: number | null;
  bjdTdb: number | null;
  timeSource: (typeof TIME_SOURCES)[number] | null;
  exposureSeconds: number | null;
  airmass: number | null;
  used: boolean;
  excluded: string[];
  relativeFlux: number | null;
  relativeFluxErr: number | null;
  diffMag: number | null;
  diffMagErr: number | null;
  mag: number | null;
  magErr: number | null;
  targetFlux: number | null;
  targetFluxErr: number | null;
  ensembleFlux: number | null;
  ensembleFluxErr: number | null;
  checkRelativeFlux: number | null;
  checkMag: number | null;
  fwhmPx: number | null;
  apertureRadiusPx: number | null;
  backgroundAdu: number | null;
  backgroundNoiseAdu: number | null;
  skyLimited: boolean | null;
  targetPeakAdu: number | null;
  saturationAdu: number | null;
  x: number | null;
  y: number | null;
  matchedStars: number | null;
  gainEPerAdu: number | null;
  errorModel: (typeof ERROR_MODELS)[number] | null;
  calibration: { bias: boolean; dark: boolean; flat: boolean; complete: boolean; missing: string[] } | null;
}

/** The row's fields in photometry.csv's column order; the same list as PHOT_ROW_FIELDS in photometry_task.py. */
export const PHOTOMETRY_ROW_FIELDS = [
  'series', 'n', 'fileId', 'name', 'entry', 'part', 'index', 'videoFrame', 'utc', 'jdUtc', 'bjdTdb', 'timeSource',
  'exposureSeconds', 'airmass', 'used', 'excluded', 'relativeFlux', 'relativeFluxErr', 'diffMag', 'diffMagErr', 'mag',
  'magErr', 'targetFlux', 'targetFluxErr', 'ensembleFlux', 'ensembleFluxErr', 'checkRelativeFlux', 'checkMag', 'fwhmPx',
  'apertureRadiusPx', 'backgroundAdu', 'backgroundNoiseAdu', 'skyLimited', 'targetPeakAdu', 'saturationAdu', 'x', 'y',
  'matchedStars', 'gainEPerAdu', 'errorModel', 'calibration',
] as const satisfies readonly (keyof PhotometryRow)[];

export interface ComparisonStarResult {
  /** C1, C2, … in the reference frame's candidate order. */
  id: string;
  x: number | null;
  y: number | null;
  raDeg: number | null;
  decDeg: number | null;
  referenceFlux: number | null;
  /** Robust scatter of its flux against the rest of the ensemble. */
  scatter: number | null;
  inEnsemble: boolean;
  catalog: {
    source: 'aavso-vsp';
    auid: string;
    label: string;
    chartId: string | null;
    band: string | null;
    mag: number | null;
    magErr: number | null;
    bands: { band: string; mag: number; err?: number }[];
  } | null;
}

export interface PhotometrySeries {
  index: number;
  targetIndex: number;
  target: { name: string; raDeg: number; decDeg: number };
  filter: string | null;
  layout: 'mono' | 'cfa' | 'rgb';
  frames: number;
  ok: boolean;
  reason: string | null;
  message: string | null;
  /** `image`, `green-plane` (RGB), `green-channel` (a colour mosaic's greens) or `superpixel` (mosaic of unknown pattern). */
  measuredOn: string | null;
  used: number;
  excluded: Record<string, number>;
  apertureFactor?: number | null;
  apertureScatter?: Record<string, number | null>;
  annulusFwhm?: [number, number];
  rms?: number | null;
  medianCadenceSeconds?: number | null;
  firstUtc?: string | null;
  lastUtc?: string | null;
  timeSources?: string[];
  errorModels?: string[];
  calibration?: { frames: number; complete: number; missing: Record<string, number> };
  ensemble: ComparisonStarResult[];
  check: ComparisonStarResult | null;
  standardized: boolean;
  band: string | null;
  /** AAVSO's filter code for the frames' filter (V, B, R, I, CV, TG, …), or null. */
  aavsoFilter: string | null;
  transformed?: false;
  zeroPointStars?: number;
  comparisonChartId?: string | null;
}

export interface PhotometrySummary {
  schemaVersion: typeof PHOTOMETRY_SCHEMA_VERSION;
  run: number;
  case: PhotometryCase;
  status: Exclude<PhotometryStatus, 'running'>;
  series: PhotometrySeries[];
  comparisonSources: 'aavso-vsp'[];
  /** BJD_TDB and airmass from the site rounded to 1° (or the geocentre when the response has no site region). */
  site: 'rounded-1deg' | 'geocentre';
  message: string | null;
}

// ------------------------------------------------------------ AAVSO Extended File Format

/**
 * AAVSO's Extended File Format (https://www.aavso.org/aavso-extended-file-format): parameter lines `#TYPE=Extended`,
 * `#OBSCODE=`, `#SOFTWARE=`, `#DELIM=`, `#DATE=` (JD, HJD or EXCEL), `#OBSTYPE=`; then one line per observation:
 * STARID, DATE, MAGNITUDE, MAGERR, FILTER, TRANS (YES/NO), MTYPE (STD/DIF), CNAME, CMAG, KNAME, KMAG, AIRMASS, GROUP,
 * CHART, NOTES; `na` where a value is not available. Ensemble photometry names the comparison `ENSEMBLE` with CMAG
 * `na`. The observer submits the file to AAVSO themselves (decision: never on anyone's behalf).
 */
export const AAVSO_FIELDS = [
  'STARID', 'DATE', 'MAGNITUDE', 'MAGERR', 'FILTER', 'TRANS', 'MTYPE', 'CNAME', 'CMAG', 'KNAME', 'KMAG', 'AIRMASS', 'GROUP',
  'CHART', 'NOTES',
] as const;
export const AAVSO_SOFTWARE = 'ObservatoryGrid photometry';

export interface AavsoExportInput {
  /** The observer's AAVSO observer code, from their profile. */
  obscode: string;
  series: PhotometrySeries;
  rows: readonly PhotometryRow[];
  /** The star's AAVSO name; defaults to the request target's name. */
  starName?: string;
  /** CCD, or DSLR for a colour camera's green channel. */
  obsType?: 'CCD' | 'DSLR';
}

export type AavsoExport = { ok: true; text: string; lines: number } | { ok: false; reason: 'no-obscode' | 'not-standardized' | 'no-observations' };

/** A field for a comma-delimited file: no delimiter, no line break, no leading `#`, at most MAX characters. */
function field(value: string, max: number): string {
  const s = value.replace(/[,\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^#+/, '');
  return (s || 'na').slice(0, max);
}

const fixed = (x: number | null | undefined, digits: number) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(digits) : 'na');

/** The AAVSO Extended File Format text for one series of standardized magnitudes (used frames only). */
export function aavsoExtended(input: AavsoExportInput): AavsoExport {
  const obscode = input.obscode.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(obscode)) return { ok: false, reason: 'no-obscode' };
  const s = input.series;
  if (!s.standardized || !s.aavsoFilter) return { ok: false, reason: 'not-standardized' };
  const rows = input.rows
    .filter((r) => r.series === s.index && r.used && r.mag !== null && r.jdUtc !== null)
    .sort((a, b) => (a.jdUtc as number) - (b.jdUtc as number));
  if (!rows.length) return { ok: false, reason: 'no-observations' };
  const star = field(input.starName ?? s.target.name, 30);
  const check = s.check;
  const kname = check ? field(check.catalog?.label || check.catalog?.auid || check.id, 20) : 'na';
  const chart = field(s.comparisonChartId ?? 'na', 20);
  const note = field(`ensemble of ${s.ensemble.length}; mid-exposure JD UTC; ${s.measuredOn ?? 'image'}`, 100);
  const lines = [
    '#TYPE=Extended',
    `#OBSCODE=${obscode}`,
    `#SOFTWARE=${AAVSO_SOFTWARE}`,
    '#DELIM=,',
    '#DATE=JD',
    `#OBSTYPE=${input.obsType ?? (s.layout === 'mono' ? 'CCD' : 'DSLR')}`,
    `#NAME,DATE,MAG,MERR,FILT,TRANS,MTYPE,CNAME,CMAG,KNAME,KMAG,AMASS,GROUP,CHART,NOTES`,
  ];
  for (const r of rows) {
    lines.push([
      star, fixed(r.jdUtc, 6), fixed(r.mag, 3), fixed(r.magErr, 3), field(s.aavsoFilter, 5), 'NO', 'STD', 'ENSEMBLE', 'na',
      kname, check ? fixed(r.checkMag, 3) : 'na', fixed(r.airmass, 3), 'na', chart, note,
    ].join(','));
  }
  return { ok: true, text: `${lines.join('\n')}\n`, lines: rows.length };
}

// ------------------------------------------------------------ coverage of the request's windows (§3 summary)

export interface WindowCoverage {
  startUtc: string;
  endUtc: string;
  /** Used points whose mid-exposure falls in the window. */
  points: number;
  /** Minutes covered: runs of points no further apart than the gap limit, each point counting its exposure. */
  coveredMinutes: number;
  /** coveredMinutes ÷ the window's length (0–1). */
  share: number;
}

/** A gap longer than this many median cadences (and at least GAP_MIN_MINUTES) breaks the coverage. */
export const GAP_CADENCES = 3;
export const GAP_MIN_MINUTES = 5;

/** Each window's coverage by the used points of series SERIES (windows mode; other modes have no windows here). */
export function windowCoverage(rows: readonly PhotometryRow[], series: number, windows: readonly { startUtc: string; endUtc: string }[]): WindowCoverage[] {
  const points = rows
    .filter((r) => r.series === series && r.used && r.utc)
    .map((r) => ({ t: Date.parse(r.utc as string), half: ((r.exposureSeconds ?? 0) * 1000) / 2 }))
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);
  const steps = points.slice(1).map((p, i) => p.t - points[i].t).sort((a, b) => a - b);
  const cadence = steps.length ? steps[Math.floor(steps.length / 2)] : 0;
  const gap = Math.max(GAP_CADENCES * cadence, GAP_MIN_MINUTES * 60_000);
  return windows.map((w) => {
    const a = Date.parse(w.startUtc);
    const b = Date.parse(w.endUtc);
    const inside = points.filter((p) => p.t >= a && p.t <= b);
    let covered = 0;
    let runStart: number | undefined;
    let runEnd = 0;
    for (const p of inside) {
      const s = Math.max(a, p.t - p.half);
      const e = Math.min(b, p.t + p.half);
      if (runStart !== undefined && s - runEnd <= gap) runEnd = Math.max(runEnd, e);
      else {
        if (runStart !== undefined) covered += runEnd - runStart;
        runStart = s;
        runEnd = e;
      }
    }
    if (runStart !== undefined) covered += runEnd - runStart;
    const length = b - a;
    return {
      startUtc: w.startUtc, endUtc: w.endUtc, points: inside.length,
      coveredMinutes: Math.round((covered / 60_000) * 10) / 10,
      share: length > 0 ? Math.min(1, Math.round((covered / length) * 1000) / 1000) : 0,
    };
  });
}
