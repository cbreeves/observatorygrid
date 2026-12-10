// SPDX-License-Identifier: Apache-2.0
// The results table's columns per frame type, its sorting, the credit lines and the CSV export
// (docs/design/frame-analysis.md §3, §5, §7). Pure functions: the component only renders them.
import { ANALYSIS_CSV_COLUMNS, type AnalysisRow, type RowFlag } from '../../../shared/responses';

/** A tab of the table: a frame type, or rows that were not typed. */
export type TabType = 'science' | 'bias' | 'dark' | 'dark-flat' | 'flat' | 'other' | 'unknown';
export const TAB_ORDER: TabType[] = ['science', 'bias', 'dark', 'flat', 'dark-flat', 'other', 'unknown'];
export const TAB_LABEL: Record<TabType, string> = {
  science: 'Science', bias: 'Bias', dark: 'Dark', flat: 'Flat', 'dark-flat': 'Dark-flat', other: 'Other', unknown: 'Not typed',
};

export const tabOf = (r: AnalysisRow): TabType => r.frameType ?? 'unknown';

export interface Column {
  id: string;
  label: string;
  /** Numbers sort numerically and align right; the median of the tab goes in the summary row. */
  numeric?: boolean;
  value(r: AnalysisRow): string | number | null;
  /** Display text when it differs from the value. */
  text?(r: AnalysisRow): string;
}

export const FLAG_TEXT: Record<RowFlag, string> = {
  'image-type-mismatch': 'Header image type disagrees with the measurements',
  'header-wcs-mismatch': 'Header WCS disagrees with our solution',
  clouds: 'Clouds or poor transparency',
  trail: 'Satellite or aircraft trail',
  elongated: 'Elongated stars (tracking or guiding)',
  drift: 'Field drifted from the previous frame',
  focus: 'Out of focus against the set’s best',
  duplicate: 'Duplicate of an earlier frame',
};

const fixed = (n: number | null | undefined, d: number): string => (n === null || n === undefined ? '–' : n.toFixed(d));
const pct = (n: number | null | undefined): string => (n === null || n === undefined ? '–' : `${(n * 100).toFixed(1)}%`);

const nameCol: Column = {
  id: 'name', label: 'File',
  value: (r) => r.entry ?? r.name,
  text: (r) => [r.entry ?? r.name, r.part].filter(Boolean).join(' · '),
};
const statusCol: Column = {
  id: 'status', label: 'Status',
  value: (r) => r.status,
  text: (r) => (r.status === 'analyzed' ? 'Analyzed' : `${r.status === 'failed' ? 'Not analyzed' : 'Skipped'}: ${r.reason?.message ?? 'no reason recorded'}`),
};
const flagsCol: Column = {
  id: 'flags', label: 'Flags',
  value: (r) => r.flags.length,
  text: (r) => r.flags.map((f) => FLAG_TEXT[f]).join('; ') || '–',
};
const num = (id: string, label: string, get: (r: AnalysisRow) => number | null | undefined, digits: number): Column => ({
  id, label, numeric: true, value: (r) => get(r) ?? null, text: (r) => fixed(get(r), digits),
});

const solveCol: Column = {
  id: 'solve', label: 'Plate solution',
  value: (r) => r.science?.solve.status ?? null,
  text: (r) => {
    const s = r.science?.solve;
    if (!s) return '–';
    return s.status === 'solved' ? 'Solved' : `Not solved: ${s.reason?.message ?? 'no reason recorded'}`;
  },
};

const COMMON_TAIL = [flagsCol];
const COLUMNS: Record<TabType, Column[]> = {
  science: [
    nameCol, statusCol, solveCol,
    num('ra', 'RA (°)', (r) => r.science?.solve.raDeg, 4), num('dec', 'Dec (°)', (r) => r.science?.solve.decDeg, 4),
    num('scale', 'Scale (″/px)', (r) => r.science?.solve.scaleArcsecPerPx, 2),
    num('stars', 'Stars', (r) => r.science?.starCount, 0),
    num('fwhm', 'FWHM (″)', (r) => r.science?.fwhmArcsec, 2), num('fwhmpx', 'FWHM (px)', (r) => r.science?.fwhmPx, 2),
    num('hfr', 'HFR (px)', (r) => r.science?.hfrPx, 2), num('ecc', 'Ecc.', (r) => r.science?.eccentricity, 2),
    num('snr', 'SNR', (r) => r.science?.medianSnr, 1),
    { id: 'sat', label: 'Saturated', numeric: true, value: (r) => r.science?.saturatedFraction ?? null, text: (r) => pct(r.science?.saturatedFraction) },
    {
      id: 'target', label: 'Target in field',
      value: (r) => (r.science?.solve.targetInField == null ? null : r.science.solve.targetInField ? 'yes' : 'no'),
      text: (r) => (r.science?.solve.targetInField == null ? '–' : r.science.solve.targetInField ? 'Yes' : 'No'),
    },
    num('frames', 'Video frames', (r) => r.video?.frames, 0),
    ...COMMON_TAIL,
  ],
  bias: [
    nameCol, statusCol, num('median', 'Median (ADU)', (r) => r.image?.median, 1), num('mean', 'Mean (ADU)', (r) => r.image?.mean, 1),
    num('std', 'Std dev (ADU)', (r) => r.image?.std, 2), num('min', 'Min', (r) => r.image?.min, 0), num('max', 'Max', (r) => r.image?.max, 0),
    num('rn', 'Read noise (ADU)', (r) => r.bias?.readNoiseAdu, 2), ...COMMON_TAIL,
  ],
  dark: [
    nameCol, statusCol, num('median', 'Median (ADU)', (r) => r.image?.median, 1), num('std', 'Std dev (ADU)', (r) => r.image?.std, 2),
    num('hot', 'Hot pixels', (r) => r.dark?.hotPixels, 0), ...COMMON_TAIL,
  ],
  'dark-flat': [], flat: [], other: [], unknown: [],
};
COLUMNS['dark-flat'] = COLUMNS.dark;
COLUMNS.flat = [
  nameCol, statusCol, num('median', 'Median (ADU)', (r) => r.image?.median, 1),
  num('pct', 'Median (% of saturation)', (r) => r.flat?.medianPercentOfSaturation, 1),
  num('c2c', 'Corner ÷ center', (r) => r.flat?.cornerToCenter, 3),
  { id: 'clip', label: 'Clipped', numeric: true, value: (r) => r.flat?.clippedFraction ?? null, text: (r) => pct(r.flat?.clippedFraction) },
  ...COMMON_TAIL,
];
COLUMNS.other = [nameCol, statusCol, { id: 'format', label: 'Format', value: (r) => r.format, text: (r) => r.format ?? '–' }, num('frames', 'Video frames', (r) => r.video?.frames, 0), ...COMMON_TAIL];
COLUMNS.unknown = [
  nameCol, statusCol,
  { id: 'method', label: 'Type decided by', value: (r) => r.typeMethod, text: (r) => r.typeMethod ?? '–' },
  ...COMMON_TAIL,
];

export const columnsFor = (t: TabType): Column[] => COLUMNS[t];

/** Sorts a copy of `rows` by a column; empty values go last either way; ties keep file order. */
export function sortRows(rows: AnalysisRow[], col: Column, dir: 'asc' | 'desc'): AnalysisRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, v: col.value(r) }))
    .sort((a, b) => {
      if (a.v === null && b.v === null) return a.i - b.i;
      if (a.v === null) return 1;
      if (b.v === null) return -1;
      const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), 'en', { numeric: true });
      return c === 0 ? a.i - b.i : sign * c;
    })
    .map((x) => x.r);
}

/** Median of a numeric column over rows (null when none has a value). */
export function medianOf(rows: AnalysisRow[], col: Column): number | null {
  const v = rows.map((r) => col.value(r)).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b);
  if (v.length === 0) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Credit lines (frame-analysis.md §5, §7): Siril and FFmpeg only when a row of this response went through them. */
export function creditLines(rows: AnalysisRow[]): string[] {
  const lines = ['Plate solving by ASTAP, Han Kleijn, hnsky.org. Star data: ESA/Gaia/DPAC (Gaia DR3).'];
  if (rows.some((r) => r.conversion === 'siril-cli')) lines.push('File conversion by Siril (siril.org).');
  if (rows.some((r) => r.conversion === 'ffmpeg')) lines.push('Video decoding by FFmpeg (ffmpeg.org).');
  return lines;
}

// ------------------------------------------------------------ CSV

function at(row: AnalysisRow, path: string): unknown {
  let v: unknown = row;
  for (const k of path.split('.')) {
    if (v === null || typeof v !== 'object') return null;
    v = (v as Record<string, unknown>)[k];
  }
  return v ?? null;
}

function cell(v: unknown): string {
  let s: string;
  if (v === null || v === undefined) s = '';
  else if (Array.isArray(v)) s = v.map((x) => (typeof x === 'object' && x !== null ? Object.values(x).join(':') : String(x))).join(';');
  else s = String(v);
  // A spreadsheet runs text that starts with these as a formula: file names come from the observer.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The table as CSV, with the columns of the archive's analysis.csv (our analysis only, never imagery). */
export function analysisCsv(rows: AnalysisRow[]): string {
  const lines = [ANALYSIS_CSV_COLUMNS.join(',')];
  for (const r of rows) lines.push(ANALYSIS_CSV_COLUMNS.map((c) => cell(at(r, c))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** Markers beside a file name: master or stacked frames (§3.2) and one-shot-color mosaics (§3.1). */
export function markersOf(r: AnalysisRow): string[] {
  const m: string[] = [];
  if (r.stack) m.push(r.stack.kind === 'master' ? 'Master' : 'Stacked');
  if (r.color?.layout === 'cfa') m.push(r.color.pattern ? `CFA ${r.color.pattern}` : 'CFA');
  return m;
}
