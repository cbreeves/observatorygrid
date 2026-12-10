// SPDX-License-Identifier: Apache-2.0
// Quality flags, calibration panel and request-fit checklist (T-101; docs/design/frame-analysis.md §3.3–§3.5).
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ANALYSIS_SCHEMA_VERSION, type AnalysisReport, type AnalysisRow, type AnalysisSummary, type CompletenessGroup } from '../../../shared/responses';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import { markersOf } from './analysisTable';

const stableCall = async () => ({
  rows: [
    row({ name: 'ok.fits', fileId: 'a' }),
    row({ name: 'cloudy.fits', fileId: 'b', flags: ['clouds'] }),
    row({ name: 'master.fits', fileId: 'c', stack: { kind: 'master', method: 'category', framesFromHeader: null }, color: { layout: 'cfa', pattern: 'RGGB', method: 'conversion', measuredOn: 'superpixel' } }),
  ],
  cursor: null, status: 'analyzed', progress: null,
});
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call: stableCall }) }));
import AnalysisResults from './AnalysisResults';

function row(o: Partial<AnalysisRow>): AnalysisRow {
  return {
    schemaVersion: ANALYSIS_SCHEMA_VERSION, fileId: 'f', entry: null, part: null, index: null, format: 'fits', conversion: null,
    name: 'a.fits', group: null, status: 'analyzed', reason: null, frameType: 'science', typeMethod: 'category', sha256: null,
    image: null, science: null, bias: null, dark: null, flat: null, headerHints: null, color: null, channels: null, stack: null,
    video: null, quality: null, flags: [], ...o,
  };
}
const ok = { status: 'matched', frames: 5, masters: 0, message: null } as const;
const group: CompletenessGroup = {
  target: 'M67', filter: 'L', binningFromHeader: '1x1', exposureSecondsFromHeader: 60, temperatureCFromHeader: -10, width: 10, height: 10, layout: 'mono', frames: 20,
  status: 'incomplete', darks: { status: 'missing', frames: 0, masters: 0, message: 'No dark of 60 s.' }, flats: ok,
  flatCalibration: { status: 'matched', frames: 3, masters: 1, message: null }, fixes: ['Add darks of 60 s at -10 °C.'],
};
const summary = { calibration: { completeness: [group] }, byType: {}, flagged: {}, rows: 3, analyzed: 3, failed: 0, skipped: 0 } as unknown as AnalysisSummary;
const report = {
  version: 1, computedAt: '2026-12-01T00:00:00Z', outcome: 'fail',
  checks: [{ key: 'coverage', target: 'M67', window: 0, strength: null, outcome: 'fail', reason: 'Needs 90% coverage; this response covers 50%.' }],
  integration: [], consistency: [],
  excluded: { frames: 2, byFlag: {} },
  coverage: [{
    target: 'M67', window: 0, startUtc: '2026-12-01T01:00:00Z', endUtc: '2026-12-01T03:00:00Z', basis: 'period', basisMinutes: 120, coveredMinutes: 60,
    share: 0.5, longestContinuousMinutes: 30, frames: 12, gaps: [{ startUtc: '2026-12-01T01:30:00Z', endUtc: '2026-12-01T02:00:00Z', minutes: 30 }], gapsTruncated: false,
  }],
} as unknown as AnalysisReport;

afterEach(cleanup);

test('flag badges, master and CFA markers, and the hide-flagged filter', async () => {
  render(<AnalysisResults responseId="r" status="analyzed" />);
  const table = await screen.findByRole('table');
  expect(within(table).getByText('Clouds or poor transparency')).toBeTruthy();
  expect(within(table).getByText('Master')).toBeTruthy();
  expect(within(table).getByText('CFA RGGB')).toBeTruthy();
  const box = screen.getByRole('checkbox', { name: 'Hide flagged frames (1)' });
  fireEvent.click(box);
  expect(screen.queryByText('cloudy.fits')).toBeNull();
  expect(screen.getByText('ok.fits')).toBeTruthy();
  fireEvent.click(box);
  expect(screen.getByText('cloudy.fits')).toBeTruthy();
});

test('markersOf', () => {
  expect(markersOf(row({}))).toEqual([]);
  expect(markersOf(row({ stack: { kind: 'stacked', method: 'header-hint', framesFromHeader: 4 } }))).toEqual(['Stacked']);
});

test('calibration panel lists status and fixes per science group', async () => {
  const { container } = render(<AnalysisResults responseId="r" status="analyzed" summary={summary} />);
  await screen.findByRole('table');
  const g = screen.getByTestId('calibration-group');
  expect(within(g).getByText('Incomplete')).toBeTruthy();
  expect(within(g).getByText('Missing')).toBeTruthy();
  expect(g.textContent).toContain('No dark of 60 s.');
  expect(g.textContent).toContain('3 frames (1 master)');
  expect(within(g).getByText('Add darks of 60 s at -10 °C.')).toBeTruthy();
  await expectNoAxeViolations(container);
});

test('request fit: checklist, and coverage in words with gaps listed', async () => {
  const { container } = render(<AnalysisResults responseId="r" status="analyzed" report={report} />);
  await screen.findByRole('table');
  expect(screen.getByTestId('fit-outcome').textContent).toContain('Fail');
  expect(screen.getByTestId('fit-outcome').textContent).toContain('2 frames with a quality flag were left out');
  expect(screen.getByText(/Needs 90% coverage/)).toBeTruthy();
  const item = screen.getByTestId('coverage-item');
  expect(item.textContent).toContain('50% covered: 60 of 120 min, longest continuous stretch 30 min, 12 frames.');
  expect(item.textContent).toContain('Gaps: 2026-12-01 01:30 UTC to 2026-12-01 02:00 UTC (30 min)');
  expect(item.querySelector('[aria-hidden="true"]')).toBeTruthy(); // the bar is decoration; the text carries it
  await expectNoAxeViolations(container);
});

test('tab order: the tip, tabs, the terms with their tips, filter, sort buttons, then Export CSV; the bars are not focusable', async () => {
  const { container } = render(<AnalysisResults responseId="r" status="analyzed" summary={summary} report={report} />);
  await screen.findByRole('table');
  await expectNoAxeViolations(container);
  const tipLabels = ['The analysis', 'Plate solution', 'Field center', 'Rotation', 'FWHM', 'HFR', 'Eccentricity', 'SNR', 'Background'];
  await expectTabOrder(container, [
    /About The analysis/, /^Science/, ...tipLabels.slice(1).map((t) => new RegExp(`About ${t}`)), /^Hide flagged/,
    ...Array.from(container.querySelectorAll('thead button')).map((b) => (b.textContent ?? '').trim()),
    /About Calibration completeness/, /About Request fit/, 'Export CSV',
  ]);
  expect(container.querySelectorAll('.coverage-bar [tabindex]')).toHaveLength(0);
});
