// SPDX-License-Identifier: Apache-2.0
// The analysis results on a response page, for both parties (docs/design/frame-analysis.md §7): a tab per frame type,
// sortable columns, a summary row, progress while the analysis runs, reasons for what was not analyzed, flags, a CSV
// export and the credit lines. Rows are polled while the response is `analyzing`.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import type { AnalysisReport, AnalysisRow, AnalysisSummary, ResponseStatus } from '../../../shared/responses';
import { CalibrationPanel, FitReport } from './QualityPanels';
import { CheckField, ErrorNote, Group, Stack, Tabs, Tip, tabDomId, type TabItem } from '../ui';
import type { GlossaryKey } from '../help/glossary';
import {
  FLAG_TEXT, TAB_LABEL, TAB_ORDER, analysisCsv, markersOf, columnsFor, creditLines, medianOf, sortRows, tabOf, type Column, type TabType,
} from './analysisTable';

export interface AnalysisPage {
  rows: AnalysisRow[];
  cursor: string | null;
  status: ResponseStatus;
  progress: { files: number; filesDone: number; rows: number } | null;
}

/** Statuses that have analysis rows to show. */
export const ANALYSIS_STATUSES: readonly ResponseStatus[] = ['analyzing', 'analyzed', 'analysis-failed', 'archived'];
const POLL_MS = 5000;
const SHOWN_AT_A_TIME = 100;
const MAX_PAGES = 500;

/** Reads every page of the response's rows (100 per page, following the cursor). */
async function fetchAll(call: <T>(path: string) => Promise<T>, id: string): Promise<AnalysisPage> {
  const rows: AnalysisRow[] = [];
  let cursor: string | null = null;
  let last: AnalysisPage | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const q: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    last = await call<AnalysisPage>(`/responses/${encodeURIComponent(id)}/analysis${q}`);
    rows.push(...last.rows);
    cursor = last.cursor;
    if (!cursor) break;
  }
  return { rows, cursor, status: last?.status ?? 'analyzing', progress: last?.progress ?? null };
}

/** Terms that the columns of a tab use: one tip each, in a line above the table (not in the sortable headings). */
const TAB_TERMS: Partial<Record<TabType, [string, GlossaryKey][]>> = {
  science: [['Plate solution', 'plate-solution'], ['Field center', 'field-center'], ['Rotation', 'rotation'], ['FWHM', 'fwhm'], ['HFR', 'hfr'], ['Eccentricity', 'eccentricity'], ['SNR', 'snr'], ['Background', 'background']],
  dark: [['Hot pixels', 'hot-pixel']],
  'dark-flat': [['Hot pixels', 'hot-pixel']],
  flat: [['Vignetting', 'vignetting']],
};

export function downloadCsv(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const STATE_TEXT: Partial<Record<ResponseStatus, string>> = {
  'analysis-failed': 'The analysis could not finish. The rows below are from the files that were read; an administrator can run it again.',
};

function SummaryLine({ summary, rows }: { summary: AnalysisSummary | null; rows: AnalysisRow[] }) {
  const s = summary;
  const types = s ? TAB_ORDER.filter((t) => (s.byType[t] ?? 0) > 0).map((t) => `${s.byType[t]} ${TAB_LABEL[t].toLowerCase()}`) : [];
  const analyzed = s ? s.analyzed : rows.filter((r) => r.status === 'analyzed').length;
  const total = s ? s.rows : rows.length;
  return (
    <p data-testid="analysis-summary">
      <strong>{total} row{total === 1 ? '' : 's'}</strong>: {analyzed} analyzed
      {s && s.failed > 0 ? `, ${s.failed} not analyzed` : ''}{s && s.skipped > 0 ? `, ${s.skipped} skipped` : ''}
      {types.length > 0 ? ` (${types.join(', ')})` : ''}.
      {s && s.flagged && Object.values(s.flagged).some((n) => n > 0) ? ` ${Object.values(s.flagged).reduce((a, b) => a + b, 0)} flagged for quality.` : ''}
    </p>
  );
}

function ResultsTable({ type, rows: all }: { type: TabType; rows: AnalysisRow[] }) {
  const cols = columnsFor(type);
  const [hide, setHide] = useState(false);
  const flagged = all.filter((r) => r.flags.length > 0).length;
  const rows = useMemo(() => (hide ? all.filter((r) => r.flags.length === 0) : all), [all, hide]);
  const [sort, setSort] = useState<{ id: string; dir: 'asc' | 'desc' } | null>(null);
  const [shown, setShown] = useState(SHOWN_AT_A_TIME);
  const col = sort ? cols.find((c) => c.id === sort.id) : undefined;
  const sorted = useMemo(() => (col && sort ? sortRows(rows, col, sort.dir) : rows), [rows, col, sort]);
  const toggle = (c: Column) => setSort((s) => (s?.id === c.id ? (s.dir === 'asc' ? { id: c.id, dir: 'desc' } : null) : { id: c.id, dir: 'asc' }));
  const hasNumeric = cols.some((c) => c.numeric);
  return (
    <div className="analysis-scroll">
      {TAB_TERMS[type] && (
        <p className="muted" data-testid="analysis-terms">
          Terms:{' '}
          {TAB_TERMS[type].map(([label, key]) => <span key={key}>{label} <Tip term={key} />{' '}</span>)}
        </p>
      )}
      {flagged > 0 && (
        <CheckField label={`Hide flagged frames (${flagged})`}>
          <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
        </CheckField>
      )}
      <table className="table analysis-table">
        <caption className="visually-hidden">{TAB_LABEL[type]} frames: {rows.length} row{rows.length === 1 ? '' : 's'}</caption>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.id} scope="col" className={c.numeric ? 'num' : undefined} aria-sort={sort?.id === c.id ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="button button-quiet button-sm" onClick={() => toggle(c)}>
                  {c.label}{sort?.id === c.id ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.slice(0, shown).map((r, i) => (
            <tr key={`${r.fileId}-${r.entry ?? ''}-${r.index ?? ''}-${i}`}>
              {cols.map((c) => (
                <td key={c.id} className={c.numeric ? 'num' : undefined}>
                  {c.id === 'flags' && r.flags.length > 0
                    ? <span className="flag-badges">{r.flags.map((f) => <span key={f} className="badge badge-over">{FLAG_TEXT[f]}</span>)}</span>
                    : c.text ? c.text(r) : String(c.value(r) ?? '–')}
                  {c.id === 'name' && markersOf(r).map((m) => <span key={m} className="badge">{m}</span>)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {hasNumeric && (
          <tfoot>
            <tr>
              {cols.map((c, i) => {
                if (i === 0) return <th key={c.id} scope="row">Summary: {rows.length} · median</th>;
                const m = c.numeric ? medianOf(rows, c) : null;
                return <td key={c.id} className={c.numeric ? 'num' : undefined}>{m === null ? '' : m.toFixed(c.id === 'stars' || c.id === 'frames' ? 0 : 2)}</td>;
              })}
            </tr>
          </tfoot>
        )}
      </table>
      {sorted.length > shown && (
        <p>
          Showing {shown} of {sorted.length}.{' '}
          <button type="button" className="button button-secondary button-sm" onClick={() => setShown((n) => n + SHOWN_AT_A_TIME)}>Show more</button>
        </p>
      )}
    </div>
  );
}

export default function AnalysisResults({ responseId, status, summary = null, report = null }: { responseId: string; status: ResponseStatus; summary?: AnalysisSummary | null; report?: AnalysisReport | null }) {
  const { call } = useAuth();
  const [page, setPage] = useState<AnalysisPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabType | null>(null);

  const load = useCallback(() => {
    fetchAll(call, responseId).then(
      (p) => { setPage(p); setError(null); },
      (e) => setError(e instanceof ApiError ? e.message : 'Could not load the analysis.'),
    );
  }, [call, responseId]);
  useEffect(load, [load]);
  const live = (page?.status ?? status) === 'analyzing';
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [live, load]);

  const rows = useMemo(() => page?.rows ?? [], [page]);
  const byTab = useMemo(() => {
    const m = new Map<TabType, AnalysisRow[]>();
    for (const r of rows) m.set(tabOf(r), [...(m.get(tabOf(r)) ?? []), r]);
    return m;
  }, [rows]);
  const tabs: TabItem[] = TAB_ORDER.filter((t) => byTab.has(t)).map((t) => ({ id: t, label: `${TAB_LABEL[t]} (${byTab.get(t)?.length})` }));
  const selected = tab && byTab.has(tab) ? tab : (tabs[0]?.id as TabType | undefined);
  const progress = page?.progress;
  const current = page?.status ?? status;

  return (
    <Group
      title={<>Analysis <Tip term="analysis-results" /></>}
      actions={rows.length > 0 ? <button type="button" className="button button-secondary" onClick={() => downloadCsv(analysisCsv(rows), `analysis-${responseId}.csv`)}>Export CSV</button> : undefined}
    >
      <Stack gap={3}>
        {error && <ErrorNote>{error}</ErrorNote>}
        {current === 'analyzing' && (
          <div role="status">
            <label htmlFor="analysis-progress">
              {progress && progress.files > 0 ? `Analyzing: ${progress.filesDone} of ${progress.files} files done, ${progress.rows} rows so far.` : 'Analyzing your submission…'}
            </label>
            <progress id="analysis-progress" max={progress && progress.files > 0 ? progress.files : undefined} value={progress && progress.files > 0 ? progress.filesDone : undefined} />
          </div>
        )}
        {STATE_TEXT[current] && <p className="error" role="status">{STATE_TEXT[current]}</p>}
        {current === 'analyzed' && page && rows.length === 0 && <p className="muted">The analysis found nothing to report.</p>}
        {rows.length > 0 && <SummaryLine summary={summary} rows={rows} />}
        {selected && (
          <>
            <Tabs tabs={tabs} selected={selected} onSelect={(id) => setTab(id as TabType)} label="Frame types" idPrefix="analysis-tab" panelId="analysis-panel" />
            <div id="analysis-panel" role="tabpanel" aria-labelledby={tabDomId('analysis-tab', selected)}>
              <ResultsTable key={selected} type={selected} rows={byTab.get(selected) ?? []} />
            </div>
          </>
        )}
        {summary && summary.calibration.completeness.length > 0 && <CalibrationPanel groups={summary.calibration.completeness} />}
        {report && <FitReport report={report} />}
        <div className="muted analysis-credits" data-testid="analysis-credits">
          {creditLines(rows).map((l) => <p key={l}>{l}</p>)}
        </div>
      </Stack>
    </Group>
  );
}
