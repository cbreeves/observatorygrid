// SPDX-License-Identifier: Apache-2.0
// The light-curve view and its exports (T-105; docs/design/photometry.md §4).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PHOTOMETRY_ROW_FIELDS, type PhotometryRow, type PhotometrySeries } from '../../../shared/photometry/results';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import { comparisonStarsCsv, fullRange, panRange, photometryCsv, plotData, quantitiesOf, zoomRange, type PhotometryPage } from './photometryTable';

let page: PhotometryPage;
let profile: { aavsoCode?: string };
const calls: string[] = [];
const stableCall = async (path: string) => {
  calls.push(path);
  if (path === '/equipment') return { profile };
  return page;
};
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call: stableCall }) }));

// jsdom has no canvas: the chart is replaced by a stub that shows what it was given.
vi.mock('./LightCurveChart', () => ({
  default: (p: { title: string; kind: string; reversed: boolean; view: number[] | null; data: { x: number[]; used: (number | null)[]; excluded: (number | null)[]; windows: number[][] } }) => (
    <div role="img" aria-label={p.title} data-kind={p.kind} data-reversed={String(p.reversed)} data-view={p.view ? p.view.map((v) => v.toFixed(6)).join(',') : ''}
      data-used={p.data.used.filter((v) => v !== null).length} data-excluded={p.data.excluded.filter((v) => v !== null).length} data-windows={p.data.windows.length} />
  ),
}));

import PhotometryResults from './PhotometryResults';

const BASE = 2461000;
const row = (n: number, o: Partial<PhotometryRow> = {}): PhotometryRow => {
  const r = Object.fromEntries(PHOTOMETRY_ROW_FIELDS.map((f) => [f, null])) as unknown as PhotometryRow;
  const t = Date.parse('2026-12-01T01:00:00Z') + n * 60_000;
  return Object.assign(r, {
    series: 0, n, fileId: 'f', name: `frame${n}.fits`, utc: new Date(t).toISOString(), jdUtc: t / 86_400_000 + 2440587.5,
    bjdTdb: BASE + 0.5 + n / 1440, exposureSeconds: 30, airmass: 1.2, used: true, excluded: [],
    relativeFlux: 1 - (n === 3 ? 0.01 : 0), relativeFluxErr: 0.002, diffMag: 0.01 * n, diffMagErr: 0.002, mag: 12 + 0.01 * n, magErr: 0.003,
    checkRelativeFlux: 1, checkMag: 13.1, fwhmPx: 3.1,
  }, o);
};
const star = (id: string, mag: number | null): PhotometrySeries['ensemble'][number] => ({
  id, x: 1, y: 2, raDeg: 10.123456, decDeg: 20.5, referenceFlux: 1000, scatter: 0.01, inEnsemble: true,
  catalog: mag === null ? null : { source: 'aavso-vsp', auid: `000-${id}`, label: `${mag}`, chartId: 'X1', band: 'V', mag, magErr: 0.02, bands: [] },
});
const series = (o: Partial<PhotometrySeries> = {}): PhotometrySeries => ({
  index: 0, targetIndex: 0, target: { name: 'WASP-12', raDeg: 1, decDeg: 2 }, filter: 'V', layout: 'mono', frames: 5, ok: true, reason: null, message: null,
  measuredOn: 'image', used: 4, excluded: { clouds: 1 }, rms: 0.0042, medianCadenceSeconds: 60, ensemble: [star('C1', 12.5), star('C2', null)],
  check: star('K1', 13.1), standardized: true, band: 'V', aavsoFilter: 'V', comparisonChartId: 'X1', ...o,
});
const ROWS = [row(0), row(1), row(2), row(3), row(4, { used: false, excluded: ['clouds'] })];
const makePage = (o: Partial<PhotometryPage> = {}): PhotometryPage => ({
  case: 'variable', status: 'done', progress: null, rows: ROWS, cursor: null,
  credits: ['Comparison stars: AAVSO Variable Star Plotter.'],
  summary: { schemaVersion: 1, run: 1, case: 'variable', status: 'done', series: [series()], comparisonSources: ['aavso-vsp'], site: 'rounded-1deg', message: null },
  coverage: [{ series: 0, windows: [{ startUtc: '2026-12-01T00:50:00Z', endUtc: '2026-12-01T01:30:00Z', points: 4, coveredMinutes: 4, share: 0.1 }] }],
  ...o,
});

let blobs: Blob[];
beforeEach(() => {
  calls.length = 0;
  page = makePage();
  profile = { aavsoCode: 'abcd' };
  blobs = [];
  URL.createObjectURL = (b: Blob | MediaSource) => { blobs.push(b as Blob); return 'blob:x'; };
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = vi.fn();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const view = { case: 'variable', status: 'done' } as const;
const text = async (b: Blob) => new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(b); });

test('pure: CSV has every column, excluded points and check star are kept, formulas are defanged', () => {
  const csv = photometryCsv([row(0, { name: '=cmd', excluded: ['clouds', 'trail'], used: false }), row(1, { series: 1 })], 0);
  const lines = csv.trim().split('\r\n');
  expect(lines).toHaveLength(2);
  expect(lines[0].split(',')).toEqual([...PHOTOMETRY_ROW_FIELDS]);
  expect(lines[1]).toContain("'=cmd");
  expect(lines[1]).toContain('clouds;trail');
  expect(comparisonStarsCsv([series()]).trim().split('\r\n')).toHaveLength(4);
});

test('pure: plot data separates used and excluded points, shades windows, and zoom stays inside the data', () => {
  const d = plotData(ROWS, 0, 'flux', [{ startUtc: '2026-12-01T00:50:00Z', endUtc: '2026-12-01T01:30:00Z' }]);
  expect(d.base).toBe(BASE);
  expect(d.used.filter((v) => v !== null)).toHaveLength(4);
  expect(d.excluded.filter((v) => v !== null)).toHaveLength(1);
  expect(d.windows).toHaveLength(1);
  expect(d.windows[0][1]).toBeGreaterThan(d.windows[0][0]);
  expect(quantitiesOf(ROWS)).toEqual(['flux', 'diffMag', 'mag']);
  const full = fullRange(d.x);
  const z = zoomRange(full, null, 2);
  expect(z).not.toBeNull();
  const [a, b] = z as [number, number];
  expect(b - a).toBeCloseTo((full[1] - full[0]) / 2);
  const left = panRange(full, [full[0], full[0] + 0.001], -1);
  expect(left?.[0]).toBeCloseTo(full[0]);
  expect(zoomRange(full, z, 0.5)).toBeNull();
  expect(panRange(full, null, 1)).toBeNull();
});

test('renders the light curve from fixture data: chart, check star, summary, windows and credits', async () => {
  render(<PhotometryResults responseId="r.1" photometry={view} />);
  const chart = await screen.findByRole('img', { name: /WASP-12: relative flux against time/ });
  expect(chart.getAttribute('data-used')).toBe('4');
  expect(chart.getAttribute('data-excluded')).toBe('1');
  expect(chart.getAttribute('data-windows')).toBe('1');
  expect(screen.getByRole('img', { name: 'WASP-12: check star' }).getAttribute('data-kind')).toBe('check');
  expect(calls).toEqual(['/responses/r.1/photometry']);
  expect(screen.getByTestId('photometry-summary').textContent).toMatch(/4 points used, 1 excluded \(grey\); scatter \(RMS\) 0\.0042; median cadence 60 s/);
  expect(screen.getByTestId('photometry-windows').textContent).toMatch(/4 points, 10 % covered/);
  expect(screen.getByTestId('photometry-credits').textContent).toContain('AAVSO Variable Star Plotter');
  const stars = within(screen.getByTestId('photometry-stars'));
  expect(stars.getByText('K1')).toBeTruthy();
  expect(stars.getByText('12.500 V')).toBeTruthy();
});

test('magnitudes plot with a reversed axis', async () => {
  render(<PhotometryResults responseId="r.1" photometry={view} />);
  await screen.findByRole('img', { name: /relative flux/ });
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'mag' } });
  expect(screen.getByRole('img', { name: /magnitude \(catalogue zero point\) against time/ }).getAttribute('data-reversed')).toBe('true');
});

test('zoom, move and reset work from buttons', async () => {
  render(<PhotometryResults responseId="r.1" photometry={view} />);
  const chart = () => screen.getByRole('img', { name: /relative flux/ });
  await screen.findByRole('img', { name: /relative flux/ });
  expect(chart().getAttribute('data-view')).toBe('');
  expect((screen.getByRole('button', { name: 'Reset zoom' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  const zoomed = chart().getAttribute('data-view');
  expect(zoomed).not.toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Later' }));
  expect(chart().getAttribute('data-view')).not.toBe(zoomed);
  fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
  expect(chart().getAttribute('data-view')).toBe('');
});

test('the data table is the alternative to the chart and greys excluded rows', async () => {
  render(<PhotometryResults responseId="r.1" photometry={view} />);
  await screen.findByRole('img', { name: /relative flux/ });
  expect(screen.queryByTestId('photometry-table')).toBeNull();
  const toggle = screen.getByRole('button', { name: 'Show data table' });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const table = screen.getByRole('table', { name: /Light curve data: 5 frames/ });
  expect(within(table).getAllByRole('row')).toHaveLength(6);
  expect(within(table).getByText('Excluded: clouds')).toBeTruthy();
  expect(within(table).getAllByText('Used')).toHaveLength(5); // 1 heading + 4 used rows
});

test('exports CSV for the series and the comparison stars', async () => {
  render(<PhotometryResults responseId="r.1" photometry={view} />);
  await screen.findByRole('img', { name: /relative flux/ });
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  expect((await text(blobs[0])).trim().split('\r\n')).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: 'Export comparison stars CSV' }));
  expect(await text(blobs[1])).toContain('series,id,role');
});

test('AAVSO export uses the profile code and says why it cannot', async () => {
  render(<PhotometryResults responseId="r.1" photometry={view} />);
  await screen.findByRole('img', { name: /relative flux/ });
  fireEvent.click(screen.getByRole('button', { name: 'Export AAVSO format' }));
  await waitFor(() => expect(blobs).toHaveLength(1));
  const out = await text(blobs[0]);
  expect(out).toContain('#TYPE=Extended');
  expect(out).toContain('#OBSCODE=ABCD');
  expect(out.trim().split('\n').filter((l) => !l.startsWith('#'))).toHaveLength(4);
  profile = {};
  fireEvent.click(screen.getByRole('button', { name: 'Export AAVSO format' }));
  expect(await screen.findByText(/Add your AAVSO observer code/)).toBeTruthy();
  expect(blobs).toHaveLength(1);
});

test('AAVSO export is offered only for variable-star requests, and differential light curves say so', async () => {
  page = makePage({ case: 'transit', summary: { ...makePage().summary!, case: 'transit', series: [series({ standardized: false, aavsoFilter: null })] } });
  render(<PhotometryResults responseId="r.1" photometry={{ case: 'transit', status: 'done' }} />);
  await screen.findByRole('img', { name: /relative flux/ });
  expect(screen.queryByRole('button', { name: 'Export AAVSO format' })).toBeNull();
  expect(screen.getByTestId('photometry-summary').textContent).toMatch(/Differential photometry/);
});

test('shows progress while measuring, failure text, and nothing for none', async () => {
  page = makePage({ status: 'running', summary: null, rows: [], progress: { series: 1, seriesDone: 0, frames: 10, framesDone: 4 } });
  render(<PhotometryResults responseId="r.1" photometry={{ case: 'variable', status: 'running' }} />);
  expect(await screen.findByText('Measuring: 4 of 10 frames done.')).toBeTruthy();
  cleanup();
  page = makePage({ status: 'failed', rows: [], summary: { ...makePage().summary!, status: 'done', series: [], message: 'No frame had a measurable target.' } });
  render(<PhotometryResults responseId="r.1" photometry={{ case: 'variable', status: 'failed' }} />);
  expect(await screen.findByText('No frame had a measurable target.')).toBeTruthy();
});

test('tab order follows reading order and there are no axe violations', async () => {
  const { container } = render(<PhotometryResults responseId="r.1" photometry={view} />);
  await screen.findByRole('img', { name: /relative flux/ });
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' })); // enables the movement buttons
  await expectTabOrder(container, [
    'ⓘAbout Light curve', 'ⓘAbout Relative flux', 'Show', 'ⓘAbout BJD_TDB', 'Zoom in', 'Zoom out', 'Earlier', 'Later', 'Reset zoom', 'Export CSV', 'Export AAVSO format', 'Show data table', 'ⓘAbout Comparison star', 'ⓘAbout Check star', 'ⓘAbout Aperture', 'ⓘAbout Annulus', 'ⓘAbout Airmass', 'Export comparison stars CSV',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Show data table' }));
  await expectNoAxeViolations(container);
});
