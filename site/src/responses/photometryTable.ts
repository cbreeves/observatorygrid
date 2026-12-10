// SPDX-License-Identifier: Apache-2.0
// The light curve's pure logic (docs/design/photometry.md §4; T-105): CSV export, the chart's data, zoom and pan,
// the data table's columns. Kept apart from the React and uPlot code so it tests without a canvas.
import { PHOTOMETRY_ROW_FIELDS, type PhotometryRow, type PhotometrySeries, type PhotometrySummary, type PhotometryStatus, type PhotometryCase, type WindowCoverage } from '../../../shared/photometry/results';

/** `GET /api/responses/{id}/photometry` (api/src/handlers/responses.ts getPhotometry). */
export interface PhotometryPage {
  case: PhotometryCase;
  status: PhotometryStatus | null;
  progress: { series: number; seriesDone: number; frames: number; framesDone: number } | null;
  summary: PhotometrySummary | null;
  rows: PhotometryRow[];
  cursor: string | null;
  credits: string[];
  coverage: { series: number; windows: WindowCoverage[] }[] | null;
}

/** The `photometry` property of a response (api photometryView). */
export interface PhotometryView {
  case: PhotometryCase;
  status: PhotometryStatus | null;
}

// ------------------------------------------------------------ CSV

function cell(v: unknown): string {
  let s: string;
  if (v === null || v === undefined) s = '';
  else if (Array.isArray(v)) s = v.join(';');
  else if (typeof v === 'object') s = JSON.stringify(v);
  else s = String(v);
  // A spreadsheet runs text that starts with these as a formula: file names come from the observer.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The rows of one series (or all, with `series` undefined) as CSV with photometry.csv's columns. */
export function photometryCsv(rows: readonly PhotometryRow[], series?: number): string {
  const lines: string[] = [PHOTOMETRY_ROW_FIELDS.join(',')];
  for (const r of rows) {
    if (series !== undefined && r.series !== series) continue;
    lines.push(PHOTOMETRY_ROW_FIELDS.map((f) => cell(r[f])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

// ------------------------------------------------------------ what is plotted

export type Quantity = 'flux' | 'diffMag' | 'mag';
export const QUANTITY_LABEL: Record<Quantity, string> = { flux: 'Relative flux', diffMag: 'Differential magnitude', mag: 'Magnitude (catalogue zero point)' };

/** Which quantities the series' rows can show (a magnitude only where there is one). */
export function quantitiesOf(rows: readonly PhotometryRow[]): Quantity[] {
  const q: Quantity[] = [];
  if (rows.some((r) => r.relativeFlux !== null)) q.push('flux');
  if (rows.some((r) => r.diffMag !== null)) q.push('diffMag');
  if (rows.some((r) => r.mag !== null)) q.push('mag');
  return q;
}

const valueOf = (r: PhotometryRow, q: Quantity): [number | null, number | null] =>
  q === 'flux' ? [r.relativeFlux, r.relativeFluxErr] : q === 'diffMag' ? [r.diffMag, r.diffMagErr] : [r.mag, r.magErr];

/** Magnitudes grow downwards: the y axis is reversed. */
export const reversedAxis = (q: Quantity): boolean => q !== 'flux';

export interface PlotData {
  /** Days: BJD_TDB minus `base`. */
  x: number[];
  base: number;
  /** One value per x: used points, excluded points (grey), the check star (relative flux or magnitude), null elsewhere. */
  used: (number | null)[];
  excluded: (number | null)[];
  err: (number | null)[];
  check: (number | null)[];
  /** The shaded request windows in x units. */
  windows: [number, number][];
  /** Rows without a time or value are left out; this says how many. */
  skipped: number;
}

const JD_UNIX_EPOCH = 2440587.5;
/** A window's UTC edge as a JD (BJD_TDB differs by minutes at most: the shading is approximate and says so). */
const jdOfUtc = (iso: string): number => Date.parse(iso) / 86_400_000 + JD_UNIX_EPOCH;

/** The chart's arrays for one series, in time order. */
export function plotData(rows: readonly PhotometryRow[], series: number, q: Quantity, windows: readonly { startUtc: string; endUtc: string }[] = []): PlotData {
  const own = rows.filter((r) => r.series === series);
  const timed = own.filter((r) => r.bjdTdb !== null).sort((a, b) => (a.bjdTdb as number) - (b.bjdTdb as number));
  const base = timed.length ? Math.floor(timed[0].bjdTdb as number) : 0;
  const out: PlotData = { x: [], base, used: [], excluded: [], err: [], check: [], windows: [], skipped: own.length - timed.length };
  for (const r of timed) {
    const [v, e] = valueOf(r, q);
    out.x.push((r.bjdTdb as number) - base);
    out.used.push(r.used ? v : null);
    out.excluded.push(r.used ? null : v);
    out.err.push(r.used && v !== null ? e : null);
    out.check.push(q === 'flux' ? r.checkRelativeFlux : r.checkMag);
  }
  for (const w of windows) {
    const a = jdOfUtc(w.startUtc) - base;
    const b = jdOfUtc(w.endUtc) - base;
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) out.windows.push([a, b]);
  }
  return out;
}

// ------------------------------------------------------------ zoom and pan (also by keyboard)

export type Range = [number, number];

/** The full x range of the data (one point is widened a little so a scale exists). */
export function fullRange(x: readonly number[]): Range {
  if (!x.length) return [0, 1];
  const a = x[0];
  const b = x[x.length - 1];
  return b > a ? [a, b] : [a - 0.01, a + 0.01];
}

/** Zoom about the centre: factor 2 halves the visible span, 0.5 doubles it; never beyond the full range. */
export function zoomRange(full: Range, view: Range | null, factor: number): Range | null {
  const [a, b] = view ?? full;
  const half = (b - a) / factor / 2;
  const mid = (a + b) / 2;
  const next: Range = [mid - half, mid + half];
  if (next[0] <= full[0] && next[1] >= full[1]) return null;
  return shiftInto(full, next);
}

/** Pan by a fraction of the visible span (negative: earlier); stays inside the full range. */
export function panRange(full: Range, view: Range | null, fraction: number): Range | null {
  if (!view) return null;
  const d = (view[1] - view[0]) * fraction;
  return shiftInto(full, [view[0] + d, view[1] + d]);
}

function shiftInto(full: Range, r: Range): Range {
  const span = r[1] - r[0];
  let [a, b] = r;
  if (a < full[0]) { a = full[0]; b = a + span; }
  if (b > full[1]) { b = full[1]; a = b - span; }
  return [Math.max(a, full[0]), Math.min(b, full[1])];
}

// ------------------------------------------------------------ the data table

export interface Column {
  id: string;
  label: string;
  numeric: boolean;
  text(r: PhotometryRow): string;
}

const num = (v: number | null, digits: number): string => (v === null ? '–' : v.toFixed(digits));

export const EXCLUSION_TEXT: Record<string, string> = {
  clouds: 'clouds', trail: 'trail', elongated: 'elongated stars', drift: 'drift', focus: 'focus', duplicate: 'duplicate',
  'not-registered': 'not registered', 'target-saturated': 'target saturated', 'target-not-measured': 'target not measured',
  'no-time': 'no time', unreadable: 'unreadable', 'not-measured': 'not measured',
};

export const COLUMNS: Column[] = [
  { id: 'utc', label: 'Time (UTC)', numeric: false, text: (r) => r.utc ?? '–' },
  { id: 'bjd', label: 'BJD_TDB', numeric: true, text: (r) => num(r.bjdTdb, 5) },
  { id: 'flux', label: 'Relative flux', numeric: true, text: (r) => num(r.relativeFlux, 5) },
  { id: 'fluxErr', label: 'Flux error', numeric: true, text: (r) => num(r.relativeFluxErr, 5) },
  { id: 'diffMag', label: 'Diff. mag', numeric: true, text: (r) => num(r.diffMag, 4) },
  { id: 'mag', label: 'Mag', numeric: true, text: (r) => num(r.mag, 3) },
  { id: 'magErr', label: 'Mag error', numeric: true, text: (r) => num(r.magErr, 3) },
  { id: 'check', label: 'Check star flux', numeric: true, text: (r) => num(r.checkRelativeFlux, 5) },
  { id: 'airmass', label: 'Airmass', numeric: true, text: (r) => num(r.airmass, 2) },
  { id: 'fwhm', label: 'FWHM (px)', numeric: true, text: (r) => num(r.fwhmPx, 2) },
  { id: 'state', label: 'Used', numeric: false, text: (r) => (r.used ? 'Used' : `Excluded: ${r.excluded.map((e) => EXCLUSION_TEXT[e] ?? e).join(', ') || 'no reason given'}`) },
];

// ------------------------------------------------------------ series

/** A series' name in a list: target, filter, layout. */
export function seriesLabel(s: PhotometrySeries): string {
  return `${s.target.name}${s.filter ? `, filter ${s.filter}` : ''}${s.layout === 'mono' ? '' : `, ${s.layout === 'cfa' ? 'colour mosaic' : 'RGB'}`}`;
}

/** The label of the series' own exports: "photometry-<response>-s<NN>.csv". */
export const exportName = (responseId: string, series: number, ext: string): string =>
  `photometry-${responseId.replace(/[^A-Za-z0-9._-]/g, '_')}-s${String(series).padStart(2, '0')}.${ext}`;

// ------------------------------------------------------------ comparison stars

export const COMPARISON_CSV_COLUMNS = ['series', 'id', 'role', 'x', 'y', 'raDeg', 'decDeg', 'referenceFlux', 'scatter', 'auid', 'label', 'chartId', 'band', 'mag', 'magErr'] as const;

/** The ensemble and the check star of each series as CSV (the archive's comparison-stars.csv, for this view). */
export function comparisonStarsCsv(series: readonly PhotometrySeries[]): string {
  const lines: string[] = [COMPARISON_CSV_COLUMNS.join(',')];
  for (const s of series) {
    const stars = [...s.ensemble.map((c) => ({ c, role: 'ensemble' })), ...(s.check ? [{ c: s.check, role: 'check' }] : [])];
    for (const { c, role } of stars) {
      lines.push([
        s.index, c.id, role, c.x, c.y, c.raDeg, c.decDeg, c.referenceFlux, c.scatter,
        c.catalog?.auid, c.catalog?.label, c.catalog?.chartId, c.catalog?.band, c.catalog?.mag, c.catalog?.magErr,
      ].map(cell).join(','));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}
