// SPDX-License-Identifier: Apache-2.0
// Photometry results (docs/design/photometry.md §3, §4; T-104): the row fields and credits the Python task writes
// match the TypeScript the API and site read; which requests get photometry; the AAVSO Extended File Format export
// against the specification's example; the coverage of a request's windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AAVSO_FIELDS, aavsoExtended, PHOTOMETRY_ROW_FIELDS, photometryCaseOf, windowCoverage,
  type PhotometryRow, type PhotometrySeries,
} from '../photometry/results.ts';
import { COMPARISON_SOURCES } from '../photometry/comparison-sources.ts';

const analysis = (path: string) => readFileSync(fileURLToPath(new URL(`../../analysis/frame_analysis/${path}`, import.meta.url)), 'utf8');

test('the row fields are photometry_task.py\'s PHOT_ROW_FIELDS, in the same order', () => {
  const block = /^PHOT_ROW_FIELDS = \(([\s\S]*?)\n\)/m.exec(analysis('photometry_task.py'))?.[1];
  assert.ok(block, 'PHOT_ROW_FIELDS found');
  assert.deepEqual([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]), [...PHOTOMETRY_ROW_FIELDS]);
});

test('the archive\'s credit lines are the comparison sources\' credits', () => {
  const block = /^COMPARISON_CREDITS[^=]*= \{([\s\S]*?)\n\}/m.exec(analysis('photometry_writers.py'))?.[1];
  assert.ok(block, 'COMPARISON_CREDITS found');
  const vsp = /"aavso-vsp": \(\n([\s\S]*?)\n\s*\),/.exec(block)?.[1];
  assert.ok(vsp);
  // Python's adjacent string literals concatenate; each tuple item ends with a line ending in `",`.
  const lines = vsp.split(/,\s*\n/).map((item) => [...item.matchAll(/"([^"\n]*)"/g)].map((m) => m[1]).join('')).filter(Boolean);
  assert.deepEqual(lines, [...COMPARISON_SOURCES['aavso-vsp'].credits]);
});

test('photometry: transits and variable stars always, Custom only when asked, nothing else', () => {
  assert.equal(photometryCaseOf({ scienceCase: 'exoplanet-transit' }), 'transit');
  assert.equal(photometryCaseOf({ scienceCase: 'variable-stars' }), 'variable');
  assert.equal(photometryCaseOf({ scienceCase: 'custom', photometry: true }), 'custom');
  assert.equal(photometryCaseOf({ scienceCase: 'custom' }), undefined);
  assert.equal(photometryCaseOf({ scienceCase: 'custom', photometry: false }), undefined);
  assert.equal(photometryCaseOf({ scienceCase: 'deep-imaging', photometry: true }), undefined);
});

// ------------------------------------------------------------ AAVSO Extended File Format

/**
 * The specification's example (https://www.aavso.org/aavso-extended-file-format), its ensemble variant: the six
 * parameter lines, then one observation per line in the order of AAVSO_FIELDS, `na` where nothing applies.
 */
const SPEC_EXAMPLE = [
  '#TYPE=Extended',
  '#OBSCODE=TST01',
  '#SOFTWARE=IRAF 12.2',
  '#DELIM=,',
  '#DATE=JD',
  '#OBSTYPE=CCD',
  'SS CYG,2450702.1234,11.235,0.003,B,NO,STD,ENSEMBLE,na,110,11.090,1.561,1,070613,na',
  'SS CYG,2450702.1254,11.135,0.003,V,NO,STD,ENSEMBLE,na,110,10.994,1.563,1,070613,na',
];

const parameters = (lines: string[]) => lines.filter((l) => /^#[A-Z]+=/.test(l)).map((l) => l.slice(1).split('=')[0]);
const observations = (lines: string[]) => lines.filter((l) => !l.startsWith('#'));

function series(overrides: Partial<PhotometrySeries> = {}): PhotometrySeries {
  const star = (id: string, label: string, inEnsemble: boolean) => ({
    id, x: 10, y: 10, raDeg: 1, decDeg: 1, referenceFlux: 1000, scatter: 0.01, inEnsemble,
    catalog: { source: 'aavso-vsp' as const, auid: `000-${id}`, label, chartId: 'X12345ABC', band: 'V', mag: 12, magErr: 0.02, bands: [] },
  });
  return {
    index: 0, targetIndex: 0, target: { name: 'SS Cyg', raDeg: 325.68, decDeg: 43.59 }, filter: 'V', layout: 'mono', frames: 3,
    ok: true, reason: null, message: null, measuredOn: 'image', used: 2, excluded: { clouds: 1 },
    ensemble: [star('C1', '105', true), star('C2', '112', true)], check: star('C3', '110', false), standardized: true, band: 'V',
    aavsoFilter: 'V', comparisonChartId: 'X12345ABC', ...overrides,
  };
}

function row(n: number, overrides: Partial<PhotometryRow> = {}): PhotometryRow {
  const blank = Object.fromEntries(PHOTOMETRY_ROW_FIELDS.map((k) => [k, null])) as unknown as PhotometryRow;
  return {
    ...blank, series: 0, n, fileId: 'f', used: true, excluded: [], jdUtc: 2450702.1234 + n * 0.002, mag: 11.2 + n * 0.01,
    magErr: 0.0034, checkMag: 11.09, airmass: 1.5613, utc: null, ...overrides,
  };
}

test('AAVSO export: the specification\'s parameters and fields, ensemble comparison, standardized magnitudes', () => {
  const out = aavsoExtended({ obscode: ' tst01 ', series: series(), rows: [row(2), row(0), row(1, { used: false, excluded: ['clouds'] })] });
  assert.ok(out.ok, JSON.stringify(out));
  const lines = out.text.trimEnd().split('\n');
  assert.ok(out.text.endsWith('\n'));
  // The same parameters, in the same order, with the same fixed values as the example.
  assert.deepEqual(parameters(lines), parameters(SPEC_EXAMPLE));
  for (const p of ['#TYPE=Extended', '#OBSCODE=TST01', '#DELIM=,', '#DATE=JD', '#OBSTYPE=CCD']) assert.ok(lines.includes(p), p);
  // Any other '#' line is a comment the format ignores: the column names.
  assert.deepEqual(lines.filter((l) => l.startsWith('#') && !/^#[A-Z]+=/.test(l)), [
    '#NAME,DATE,MAG,MERR,FILT,TRANS,MTYPE,CNAME,CMAG,KNAME,KMAG,AMASS,GROUP,CHART,NOTES',
  ]);
  // Observations: used frames only, in time order, each with the example's 15 fields.
  const obs = observations(lines);
  assert.equal(out.lines, 2);
  assert.equal(obs.length, 2);
  const spec = observations(SPEC_EXAMPLE).map((l) => l.split(','));
  const ours = obs.map((l) => l.split(','));
  for (const fields of [...spec, ...ours]) assert.equal(fields.length, AAVSO_FIELDS.length);
  const at = (name: (typeof AAVSO_FIELDS)[number]) => AAVSO_FIELDS.indexOf(name);
  assert.deepEqual(ours[0], ['SS Cyg', '2450702.123400', '11.200', '0.003', 'V', 'NO', 'STD', 'ENSEMBLE', 'na', '110', '11.090', '1.561', 'na', 'X12345ABC', ours[0][at('NOTES')]]);
  assert.equal(ours[1][at('DATE')], '2450702.127400');
  // Same shapes as the example: TRANS, MTYPE, CNAME and CMAG are the example's values; dates and magnitudes are numbers.
  for (const f of ['TRANS', 'MTYPE', 'CNAME', 'CMAG'] as const) assert.equal(ours[0][at(f)], spec[0][at(f)], f);
  for (const f of ['DATE', 'MAGNITUDE', 'MAGERR', 'KMAG', 'AIRMASS'] as const) assert.ok(Number.isFinite(Number(ours[0][at(f)])), f);
  assert.match(ours[0][at('NOTES')], /^ensemble of 2; mid-exposure JD UTC; image$/);
});

test('AAVSO export: a colour camera is DSLR; no check star means na; fields never break the format', () => {
  const out = aavsoExtended({
    obscode: 'TST01', series: series({ layout: 'cfa', aavsoFilter: 'TG', check: null, measuredOn: 'green-channel', comparisonChartId: null }),
    rows: [row(0, { airmass: null, magErr: null })], starName: '#V1234, Cyg\nx',
  });
  assert.ok(out.ok);
  const lines = out.text.trimEnd().split('\n');
  assert.ok(lines.includes('#OBSTYPE=DSLR'));
  const fields = observations(lines)[0].split(',');
  assert.equal(fields.length, AAVSO_FIELDS.length);
  assert.deepEqual(fields.slice(0, 1), ['V1234 Cyg x']);
  assert.deepEqual([fields[3], fields[4], fields[9], fields[10], fields[11], fields[13]], ['na', 'TG', 'na', 'na', 'na', 'na']);
});

test('AAVSO export: refused without an observer code, standardized magnitudes or a used frame', () => {
  assert.deepEqual(aavsoExtended({ obscode: '', series: series(), rows: [row(0)] }), { ok: false, reason: 'no-obscode' });
  assert.deepEqual(aavsoExtended({ obscode: 'A B,C', series: series(), rows: [row(0)] }), { ok: false, reason: 'no-obscode' });
  assert.deepEqual(aavsoExtended({ obscode: 'TST01', series: series({ standardized: false }), rows: [row(0)] }), { ok: false, reason: 'not-standardized' });
  assert.deepEqual(aavsoExtended({ obscode: 'TST01', series: series({ aavsoFilter: null }), rows: [row(0)] }), { ok: false, reason: 'not-standardized' });
  assert.deepEqual(aavsoExtended({ obscode: 'TST01', series: series(), rows: [row(0, { used: false }), row(1, { mag: null }), row(2, { series: 1 })] }), { ok: false, reason: 'no-observations' });
});

// ------------------------------------------------------------ coverage

test('coverage: runs of used points, each counting its exposure, broken by gaps; clipped to the window', () => {
  const window = { startUtc: '2026-12-20T21:00:00.000Z', endUtc: '2026-12-20T23:00:00.000Z' };
  const at = (min: number) => new Date(Date.parse(window.startUtc) + min * 60_000).toISOString();
  // One point a minute from 0 to 30 and 60 to 90 (a 30-minute gap), 60 s exposures; a cloudy point and another series.
  const rows = [
    ...Array.from({ length: 31 }, (_, i) => row(i, { utc: at(i), exposureSeconds: 60 })),
    ...Array.from({ length: 31 }, (_, i) => row(100 + i, { utc: at(60 + i), exposureSeconds: 60 })),
    row(500, { utc: at(45), exposureSeconds: 60, used: false }),
    row(501, { utc: at(45), exposureSeconds: 60, series: 1 }),
    row(502, { utc: at(200), exposureSeconds: 60 }),
  ];
  const [c] = windowCoverage(rows, 0, [window]);
  assert.equal(c.points, 62);
  // 0–30.5 (clipped at the start) and 59.5–90.5 minutes.
  assert.equal(c.coveredMinutes, 61.5);
  assert.equal(c.share, Math.round((61.5 / 120) * 1000) / 1000);
  assert.deepEqual(windowCoverage([], 0, [window]), [{ ...window, points: 0, coveredMinutes: 0, share: 0 }]);
  assert.deepEqual(windowCoverage(rows, 0, []), []);
});
