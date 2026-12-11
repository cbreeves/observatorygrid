// SPDX-License-Identifier: Apache-2.0
// The light curve on a response page, for both parties (docs/design/photometry.md §4; T-105): the chart, its
// keyboard zoom, a data table as the accessible alternative, CSV and AAVSO Extended File exports, the comparison
// stars and the credit lines. Rows are read page by page and polled while the photometry runs.
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { aavsoExtended } from '../../../shared/photometry/results';
import type { EquipmentData } from '../equipment/types';
import { ErrorNote, Field, Group, Stack, Tip, Toolbar } from '../ui';
import { downloadCsv } from './AnalysisResults';
import {
  COLUMNS, QUANTITY_LABEL, comparisonStarsCsv, exportName, fullRange, panRange, photometryCsv, plotData, quantitiesOf, reversedAxis,
  seriesLabel, zoomRange, type PhotometryPage, type PhotometryView, type Quantity, type Range,
} from './photometryTable';

const LightCurveChart = lazy(() => import('./LightCurveChart'));

const POLL_MS = 5000;
const SHOWN_AT_A_TIME = 100;
const MAX_PAGES = 20;
const ZOOM_STEP = 2;
const PAN_STEP = 0.25;

async function fetchAll(call: <T>(path: string) => Promise<T>, id: string): Promise<PhotometryPage> {
  let cursor: string | null = null;
  let first: PhotometryPage | null = null;
  const rows: PhotometryPage['rows'] = [];
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page: PhotometryPage = await call<PhotometryPage>(`/responses/${encodeURIComponent(id)}/photometry${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    first = first ?? page;
    rows.push(...page.rows);
    cursor = page.cursor;
    if (!cursor) return { ...page, rows, coverage: page.coverage ?? first.coverage };
  }
  return { ...(first as PhotometryPage), rows, cursor };
}

function downloadText(text: string, name: string): void {
  downloadCsv(text, name);
}

export default function PhotometryResults({ responseId, photometry }: { responseId: string; photometry: PhotometryView }) {
  const { call } = useAuth();
  const [page, setPage] = useState<PhotometryPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [seriesIndex, setSeriesIndex] = useState<number | null>(null);
  const [quantity, setQuantity] = useState<Quantity | null>(null);
  const [view, setView] = useState<Range | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [shown, setShown] = useState(SHOWN_AT_A_TIME);

  const load = useCallback(() => {
    fetchAll(call, responseId).then(
      (p) => { setPage(p); setError(null); },
      (e) => setError(e instanceof ApiError ? e.message : 'Could not load the light curve.'),
    );
  }, [call, responseId]);
  useEffect(load, [load]);
  const status = page?.status ?? photometry.status;
  useEffect(() => {
    if (status !== 'running') return undefined;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [status, load]);

  const summary = page?.summary ?? null;
  const measured = useMemo(() => (summary?.series ?? []).filter((s) => s.ok), [summary]);
  const current = measured.find((s) => s.index === seriesIndex) ?? measured[0];
  const rows = useMemo(() => (current ? (page?.rows ?? []).filter((r) => r.series === current.index) : []), [page, current]);
  const quantities = useMemo(() => quantitiesOf(rows), [rows]);
  const q: Quantity | undefined = quantity && quantities.includes(quantity) ? quantity : quantities[0];
  const windows = useMemo(() => page?.coverage?.find((c) => c.series === current?.index)?.windows ?? [], [page, current]);
  const data = useMemo(() => (current && q ? plotData(page?.rows ?? [], current.index, q, windows) : null), [page, current, q, windows]);
  const full = useMemo<Range>(() => fullRange(data?.x ?? []), [data]);
  const hasCheck = !!data && data.check.some((v) => v !== null);
  const sorted = useMemo(() => [...rows].sort((a, b) => (a.bjdTdb ?? Infinity) - (b.bjdTdb ?? Infinity) || a.n - b.n), [rows]);

  const exportAavso = async () => {
    if (!current) return;
    setNotice(null);
    let obscode = '';
    try {
      const eq = await call<EquipmentData>('/equipment');
      obscode = eq.profile.aavsoCode ?? '';
    } catch {
      setNotice('Could not read your profile to find your AAVSO observer code.');
      return;
    }
    const out = aavsoExtended({ obscode, series: current, rows: page?.rows ?? [] });
    if (!out.ok) {
      setNotice(
        out.reason === 'no-obscode' ? 'Add your AAVSO observer code to your profile first: the file carries it.'
          : out.reason === 'not-standardized' ? 'This light curve has no standardized magnitudes (no comparison-star sequence for the field), so there is nothing to submit to AAVSO.'
            : 'No measured points to export.',
      );
      return;
    }
    downloadText(out.text, exportName(responseId, current.index, 'txt'));
  };

  if (status === null || status === 'none') {
    return (
      <Group title="Light curve">
        <p className="muted">{status === 'none' ? (summary?.message ?? 'There was nothing to measure for the light curve.') : 'The light curve is made after the analysis.'}</p>
      </Group>
    );
  }
  const progress = page?.progress;

  return (
    <Group title={<>Light curve <Tip term="light-curve" /></>}>
      <Stack gap={3}>
        {error && <ErrorNote>{error}</ErrorNote>}
        {status === 'running' && (
          <div role="status">
            <label htmlFor="photometry-progress">
              {progress && progress.frames > 0 ? `Measuring: ${progress.framesDone} of ${progress.frames} frames done.` : 'Measuring the light curve…'}
            </label>
            <progress id="photometry-progress" max={progress && progress.frames > 0 ? progress.frames : undefined} value={progress && progress.frames > 0 ? progress.framesDone : undefined} />
          </div>
        )}
        {status === 'failed' && <p className="error" role="status">{summary?.message ?? 'The light curve could not be measured.'}</p>}
        {summary && summary.series.filter((s) => !s.ok).map((s) => (
          <p key={s.index} className="muted" data-testid="photometry-series-note">{seriesLabel(s)}: {s.message ?? 'not measured'}.</p>
        ))}
        {current && data && q && (
          <>
            <Toolbar>
              {measured.length > 1 && (
                <Field id="photometry-series" label="Series">
                  <select value={current.index} onChange={(e) => { setSeriesIndex(Number(e.target.value)); setView(null); setShown(SHOWN_AT_A_TIME); }}>
                    {measured.map((s) => <option key={s.index} value={s.index}>{seriesLabel(s)}</option>)}
                  </select>
                </Field>
              )}
              {quantities.length > 1 && (
                <Field id="photometry-quantity" label="Show" tip="relative-flux">
                  <select value={q} onChange={(e) => setQuantity(e.target.value as Quantity)}>
                    {quantities.map((x) => <option key={x} value={x}>{QUANTITY_LABEL[x]}</option>)}
                  </select>
                </Field>
              )}
            </Toolbar>
            <p data-testid="photometry-summary">
              <strong>{current.used} point{current.used === 1 ? '' : 's'} used</strong>
              {Object.values(current.excluded).reduce((a, b) => a + b, 0) > 0 ? `, ${Object.values(current.excluded).reduce((a, b) => a + b, 0)} excluded (grey)` : ''}
              {typeof current.rms === 'number' ? `; scatter (RMS) ${current.rms.toFixed(4)}` : ''}
              {typeof current.medianCadenceSeconds === 'number' ? `; median cadence ${Math.round(current.medianCadenceSeconds)} s` : ''}.
              {' '}Measured on {current.measuredOn ?? 'the image'}; times are mid-exposure BJD_TDB <Tip term="bjd-tdb" />{summary?.site === 'geocentre' ? ' (geocentric: the response has no site region)' : ''}.
              {!current.standardized && <> Differential photometry <Tip term="differential-photometry" />: no catalogue magnitudes for this field.</>}
            </p>
            <Toolbar>
              <button type="button" className="button button-secondary button-sm" onClick={() => setView((v) => zoomRange(full, v, ZOOM_STEP))}>Zoom in</button>
              <button type="button" className="button button-secondary button-sm" onClick={() => setView((v) => zoomRange(full, v, 1 / ZOOM_STEP))} disabled={!view}>Zoom out</button>
              <button type="button" className="button button-secondary button-sm" onClick={() => setView((v) => panRange(full, v, -PAN_STEP))} disabled={!view}>Earlier</button>
              <button type="button" className="button button-secondary button-sm" onClick={() => setView((v) => panRange(full, v, PAN_STEP))} disabled={!view}>Later</button>
              <button type="button" className="button button-secondary button-sm" onClick={() => setView(null)} disabled={!view}>Reset zoom</button>
            </Toolbar>
            <Suspense fallback={<p className="muted" role="status">Loading the chart…</p>}>
              <LightCurveChart
                title={`${current.target.name}: ${QUANTITY_LABEL[q].toLowerCase()} against time`}
                xLabel={`BJD_TDB − ${data.base} (days)`}
                yLabel={QUANTITY_LABEL[q]}
                data={data} kind="target" reversed={reversedAxis(q)} view={view}
              />
              {hasCheck && (
                <LightCurveChart
                  title={`${current.target.name}: check star`}
                  xLabel={`BJD_TDB − ${data.base} (days)`}
                  yLabel={q === 'flux' ? 'Check star flux' : 'Check star magnitude'}
                  data={data} kind="check" reversed={reversedAxis(q)} view={view} height={180}
                />
              )}
            </Suspense>
            {windows.length > 0 && (
              <p className="muted" data-testid="photometry-windows">
                Shaded: the request's time windows (shown by their UTC times, so up to a few minutes off BJD_TDB).{' '}
                {windows.map((w) => `${w.points} points, ${Math.round(w.share * 100)} % covered`).join('; ')}.
              </p>
            )}
            <Toolbar>
              <button type="button" className="button button-secondary" onClick={() => downloadText(photometryCsv(page?.rows ?? [], current.index), exportName(responseId, current.index, 'csv'))}>Export CSV</button>
              {photometry.case === 'variable' && (
                <button type="button" className="button button-secondary" onClick={() => { void exportAavso(); }}>Export AAVSO format</button>
              )}
              <button type="button" className="button button-secondary" aria-expanded={showTable} aria-controls="photometry-table" onClick={() => setShowTable((v) => !v)}>
                {showTable ? 'Hide data table' : 'Show data table'}
              </button>
            </Toolbar>
            {notice && <p className="error" role="status">{notice}</p>}
            {showTable && (
              <div id="photometry-table" className="analysis-scroll">
                <table className="table">
                  <caption className="visually-hidden">Light curve data: {sorted.length} frames</caption>
                  <thead><tr>{COLUMNS.map((c) => <th key={c.id} scope="col" className={c.numeric ? 'num' : undefined}>{c.label}</th>)}</tr></thead>
                  <tbody>
                    {sorted.slice(0, shown).map((r) => (
                      <tr key={`${r.series}-${r.n}`} className={r.used ? undefined : 'photometry-excluded'}>
                        {COLUMNS.map((c) => <td key={c.id} className={c.numeric ? 'num' : undefined}>{c.text(r)}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {sorted.length > shown && (
                  <p>
                    Showing {shown} of {sorted.length}.{' '}
                    <button type="button" className="button button-secondary button-sm" onClick={() => setShown((n) => n + SHOWN_AT_A_TIME)}>Show more</button>
                  </p>
                )}
              </div>
            )}
            <section aria-label="Comparison stars">
              <h3>Comparison stars <Tip term="comparison-star" /></h3>
              <p className="muted">{current.ensemble.length} star{current.ensemble.length === 1 ? '' : 's'} in the ensemble{current.check ? <>, and one check star <Tip term="check-star" /></> : ''}. Brightness is added up in an aperture <Tip term="photometry-aperture" /> with the sky taken from an annulus <Tip term="annulus" />; airmass <Tip term="frame-airmass" /> is in the data table.</p>
              <div className="analysis-scroll">
                <table className="table" data-testid="photometry-stars">
                  <caption className="visually-hidden">Comparison stars of the selected series</caption>
                  <thead><tr>
                    <th scope="col">Star</th><th scope="col">Role</th><th scope="col">RA (°)</th><th scope="col">Dec (°)</th>
                    <th scope="col" className="num">Catalogue magnitude</th><th scope="col">Catalogue label</th>
                  </tr></thead>
                  <tbody>
                    {[...current.ensemble.map((c) => ({ c, role: 'Ensemble' })), ...(current.check ? [{ c: current.check, role: 'Check' }] : [])].map(({ c, role }) => (
                      <tr key={`${role}-${c.id}`}>
                        <td>{c.id}</td><td>{role}</td>
                        <td>{c.raDeg === null ? '–' : c.raDeg.toFixed(5)}</td><td>{c.decDeg === null ? '–' : c.decDeg.toFixed(5)}</td>
                        <td className="num">{c.catalog?.mag != null ? `${c.catalog.mag.toFixed(3)}${c.catalog.band ? ` ${c.catalog.band}` : ''}` : '–'}</td>
                        <td>{c.catalog?.label ?? c.catalog?.auid ?? '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>
                <button type="button" className="button button-secondary button-sm" onClick={() => downloadText(comparisonStarsCsv(summary?.series ?? []), exportName(responseId, current.index, 'csv').replace(/^photometry-/, 'comparison-stars-'))}>
                  Export comparison stars CSV
                </button>
              </p>
            </section>
          </>
        )}
        <div className="muted analysis-credits" data-testid="photometry-credits">
          {(page?.credits ?? []).map((l) => <p key={l}>{l}</p>)}
        </div>
      </Stack>
    </Group>
  );
}
