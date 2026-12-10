// SPDX-License-Identifier: Apache-2.0
// The analysis results table (T-084; docs/design/frame-analysis.md §7).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ANALYSIS_CSV_COLUMNS, ANALYSIS_SCHEMA_VERSION, type AnalysisRow } from '../../../shared/responses';
import { expectNoAxeViolations } from '../test/helpers';
import { analysisCsv, creditLines, sortRows, columnsFor } from './analysisTable';

type Call = { path: string };
let calls: Call[];
let handler: (path: string) => unknown;
const stableCall = async (path: string) => { calls.push({ path }); return handler(path); };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call: stableCall }) }));

import AnalysisResults from './AnalysisResults';

const row = (o: Partial<AnalysisRow>): AnalysisRow => ({
  schemaVersion: ANALYSIS_SCHEMA_VERSION, fileId: 'f', entry: null, part: null, index: null, format: 'fits', conversion: null,
  name: 'a.fits', group: null, status: 'analyzed', reason: null, frameType: 'science', typeMethod: 'category', sha256: null,
  image: null, science: null, bias: null, dark: null, flat: null, headerHints: null, color: null, channels: null, stack: null,
  video: null, quality: null, flags: [], ...o,
});
const science = (name: string, fwhm: number, solved: boolean, extra: Partial<AnalysisRow> = {}): AnalysisRow => row({
  name, fileId: name,
  science: {
    starCount: 100, fwhmPx: fwhm, fwhmArcsec: fwhm * 2, hfrPx: 2, eccentricity: 0.2, backgroundMedian: 10, backgroundNoise: 2, medianSnr: 30,
    brightStarFlux: 1, elongationAngleDeg: null, trails: 0, saturatedFraction: 0.01,
    solve: {
      status: solved ? 'solved' : 'not-solved', reason: solved ? null : { code: 'no-solution', message: 'No match in the star database' },
      hintSource: 'request-target', raDeg: 10.5, decDeg: 20.25, rotationDeg: 0, scaleArcsecPerPx: 1.5, fovWidthDeg: 1, fovHeightDeg: 1, targetInField: solved,
    },
  }, ...extra,
});
const bias = row({ name: 'bias1.fits', fileId: 'b', frameType: 'bias', image: { width: 10, height: 10, sampleType: 'uint16', saturationAdu: 65535, median: 500, mean: 500.5, std: 3, min: 400, max: 600 }, bias: { readNoiseAdu: 3.2, noiseAdu: 3, rowPatternAdu: 0, columnPatternAdu: 0 } });
const failed = row({ name: 'notes.txt', fileId: 't', status: 'failed', frameType: null, reason: { code: 'unsupported-format', message: 'Not an image format we read' } });

const PAGE1 = [science('b.fits', 3, true, { flags: ['image-type-mismatch'] }), science('a.fits', 2, false)];
const base = { status: 'analyzed', progress: null };

beforeEach(() => {
  calls = [];
  handler = (path) => {
    if (path.includes('cursor=c2')) return { ...base, rows: [bias, failed], cursor: null };
    return { ...base, rows: PAGE1, cursor: 'c2' };
  };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

test('follows the cursor, makes a tab per type and shows rows of the selected type', async () => {
  render(<AnalysisResults responseId="r.1" status="analyzed" />);
  expect(await screen.findByRole('tab', { name: 'Science (2)' })).toBeTruthy();
  expect(calls.map((c) => c.path)).toEqual(['/responses/r.1/analysis', '/responses/r.1/analysis?cursor=c2']);
  expect(screen.getByRole('tab', { name: 'Bias (1)' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Not typed (1)' })).toBeTruthy();
  const table = screen.getByRole('table');
  expect(within(table).getByText('a.fits')).toBeTruthy();
  expect(within(table).getByText('Not solved: No match in the star database')).toBeTruthy();
  expect(within(table).getByText('Header image type disagrees with the measurements')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Bias (1)' }));
  const bt = screen.getByRole('table');
  expect(within(bt).getByText('bias1.fits')).toBeTruthy();
  expect(within(bt).getAllByText('3.20')).toHaveLength(2); // the row and the summary row's median
  fireEvent.click(screen.getByRole('tab', { name: 'Not typed (1)' }));
  expect(screen.getByText('Not analyzed: Not an image format we read')).toBeTruthy();
});

test('sorts by a column and shows a summary row of medians', async () => {
  render(<AnalysisResults responseId="r.1" status="analyzed" />);
  await screen.findByRole('table');
  const names = () => within(screen.getByRole('table')).getAllByRole('row').slice(1, 3).map((r) => within(r).getAllByRole('cell')[0].textContent);
  expect(names()).toEqual(['b.fits', 'a.fits']);
  fireEvent.click(screen.getByRole('button', { name: 'FWHM (″)' }));
  expect(names()).toEqual(['a.fits', 'b.fits']);
  expect(screen.getByRole('columnheader', { name: /FWHM \(″\)/ }).getAttribute('aria-sort')).toBe('ascending');
  fireEvent.click(screen.getByRole('button', { name: /FWHM \(″\)/ }));
  expect(names()).toEqual(['b.fits', 'a.fits']);
  expect(screen.getByRole('rowheader', { name: /Summary: 2/ })).toBeTruthy();
});

test('shows progress while analyzing and polls', async () => {
  vi.useFakeTimers();
  let n = 0;
  handler = () => { n += 1; return { rows: n > 1 ? PAGE1 : [], cursor: null, status: n > 1 ? 'analyzed' : 'analyzing', progress: { files: 4, filesDone: 1, rows: 0 } }; };
  render(<AnalysisResults responseId="r.1" status="analyzing" />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText('Analyzing: 1 of 4 files done, 0 rows so far.')).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('1');
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.getByRole('tab', { name: 'Science (2)' })).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

test('explains a failed analysis', async () => {
  handler = () => ({ rows: [], cursor: null, status: 'analysis-failed', progress: null });
  render(<AnalysisResults responseId="r.1" status="analysis-failed" />);
  expect(await screen.findByText(/The analysis could not finish/)).toBeTruthy();
});

test('credits: ASTAP and Gaia always, Siril and FFmpeg only when used', async () => {
  expect(creditLines([science('a', 1, true)])).toEqual(['Plate solving by ASTAP, Han Kleijn, hnsky.org. Star data: ESA/Gaia/DPAC (Gaia DR3).']);
  expect(creditLines([row({ conversion: 'siril-cli' })])).toHaveLength(2);
  expect(creditLines([row({ conversion: 'siril-cli' }), row({ conversion: 'ffmpeg' })]).join(' ')).toContain('Video decoding by FFmpeg (ffmpeg.org).');
  render(<AnalysisResults responseId="r.1" status="analyzed" />);
  await screen.findByRole('table');
  const credits = screen.getByTestId('analysis-credits').textContent ?? '';
  expect(credits).toContain('Plate solving by ASTAP, Han Kleijn, hnsky.org.');
  expect(credits).toContain('ESA/Gaia/DPAC (Gaia DR3)');
  expect(credits).not.toContain('Siril');
  expect(credits).not.toContain('FFmpeg');
});

test('CSV export has the archive columns, quotes values and defuses formulas', () => {
  const csv = analysisCsv([science('=cmd,"x".fits', 2, true, { flags: ['clouds', 'trail'] }), bias]);
  const lines = csv.trimEnd().split('\r\n');
  expect(lines[0]).toBe(ANALYSIS_CSV_COLUMNS.join(','));
  expect(lines).toHaveLength(3);
  expect(lines[1]).toContain('"\'=cmd,""x"".fits"');
  expect(lines[1]).toContain('clouds;trail');
  expect(lines[1]).toContain(',solved,');
  expect(lines[2].split(',')[ANALYSIS_CSV_COLUMNS.indexOf('bias.readNoiseAdu')]).toBe('3.2');
});

test('sortRows puts empty values last in both directions', () => {
  const col = columnsFor('science').find((c) => c.id === 'fwhm')!;
  const rows = [science('x', 2, true), row({ name: 'none' }), science('y', 1, true)];
  expect(sortRows(rows, col, 'asc').map((r) => r.name)).toEqual(['y', 'x', 'none']);
  expect(sortRows(rows, col, 'desc').map((r) => r.name)).toEqual(['x', 'y', 'none']);
});

test('export button downloads the CSV; the table has no accessibility violations', async () => {
  const create = vi.fn(() => 'blob:x');
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() });
  const { container } = render(<AnalysisResults responseId="r.1" status="analyzed" />);
  await screen.findByRole('table');
  await expectNoAxeViolations(container);
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  expect(create).toHaveBeenCalledTimes(1);
});
