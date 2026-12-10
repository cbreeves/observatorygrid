// SPDX-License-Identifier: Apache-2.0
// /requests: every published request, grouped by what the observer can do (docs/design/science-requests.md §2, §6).
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader, Stack, Toolbar } from '../ui';
import { Tip } from '../ui/Tip';
import type { GlossaryKey } from '../help/glossary';
import { SCIENCE_CASES } from '../../../shared/requests';
import { TEMPLATES } from '../../../shared/requests/templates';
import type { EquipmentData } from '../equipment/types';
import { OUTCOME_LABEL, OUTCOME_ORDER, timeLines } from './format';
import type { MatchOutcome, SearchResult, SearchRow } from './types';

const OUTCOME_TIP: Record<MatchOutcome, GlossaryKey> = { match: 'outcome-match', 'match-if': 'outcome-match-if', no: 'outcome-no' };

export const caseLabel = (c: string) => TEMPLATES[c as keyof typeof TEMPLATES]?.label ?? c;

export function RequestRow({ row, trainName }: { row: SearchRow; trainName(id: string): string }) {
  const trains = [...new Set(row.matchingPairs.map((p) => p.trainId))].map(trainName);
  return (
    <li className="request-row">
      <h3><Link to={`/requests/${row.id}`}>{row.title}</Link></h3>
      <p className="muted">
        {caseLabel(row.scienceCase)} · priority {row.priority}
        {row.commitment && row.commitment !== 'withdrawn' && <> · <span className="badge badge-good">You committed</span></>}
      </p>
      <ul className="plain-list">
        {timeLines(row.time).map((l) => <li key={l}>{l}</li>)}
      </ul>
      {trains.length > 0 && <p>Matching trains: {trains.join(', ')}</p>}
      {row.outcome === 'match' && <p>Researcher: {row.researcher}</p>}
    </li>
  );
}

export default function RequestsPage() {
  usePageTitle('Find requests');
  const { call } = useAuth();
  const [scienceCase, setScienceCase] = useState('');
  const [outcome, setOutcome] = useState('');
  const [train, setTrain] = useState('');
  const [text, setText] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [trains, setTrains] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call<EquipmentData>('/equipment').then((d) => setTrains(d.trains.map((t) => ({ id: t.id, name: t.name })))).catch(() => undefined);
  }, [call]);

  useEffect(() => {
    const q = new URLSearchParams();
    if (scienceCase) q.set('scienceCase', scienceCase);
    if (outcome) q.set('outcome', outcome);
    if (train) q.set('train', train);
    if (text.trim()) q.set('text', text.trim());
    const qs = q.toString();
    const handle = setTimeout(() => {
      call<SearchResult>(`/requests/search${qs ? `?${qs}` : ''}`)
        .then((r) => { setResult(r); setError(null); })
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load requests.'));
    }, text ? 250 : 0);
    return () => clearTimeout(handle);
  }, [call, scienceCase, outcome, train, text]);

  const trainName = (id: string) => trains.find((t) => t.id === id)?.name ?? id;
  const groups = OUTCOME_ORDER.map((o) => ({ o, rows: (result?.requests ?? []).filter((r) => r.outcome === o) }));

  return (
    <>
      <PageHeader title="Find requests" description="Published science requests, and whether your equipment and sites can do them." actions={<Link to="/requests/committed">My commitments</Link>} />
      <Stack gap={4}>
        <Toolbar>
          <label className="toolbar-field">
            Science case
            <select value={scienceCase} onChange={(e) => setScienceCase(e.target.value)}>
              <option value="">All</option>
              {SCIENCE_CASES.map((c) => <option key={c} value={c}>{caseLabel(c)}</option>)}
            </select>
          </label>
          <label className="toolbar-field">
            Outcome
            <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
              <option value="">All</option>
              {OUTCOME_ORDER.map((o: MatchOutcome) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}
            </select>
          </label>
          <label className="toolbar-field">
            Imaging train
            <select value={train} onChange={(e) => setTrain(e.target.value)}>
              <option value="">All</option>
              {trains.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="toolbar-field">
            Search
            <input type="search" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} />
          </label>
        </Toolbar>
        {error && <ErrorNote>{error}</ErrorNote>}
        {!result && !error && <p className="muted">Loading…</p>}
        {result && result.pairs === 0 && (
          <p className="muted">You have no imaging train and site yet, so nothing can match. <Link to="/equipment">Add your equipment</Link>.</p>
        )}
        {result && result.requests.length === 0 && <p className="muted">No requests found.</p>}
        {groups.map(({ o, rows }) => rows.length > 0 && (
          <section key={o} aria-labelledby={`group-${o}`} data-outcome={o}>
            <h2><span id={`group-${o}`}>{OUTCOME_LABEL[o]}</span> <Tip term={OUTCOME_TIP[o]} /></h2>
            <ul className="plain-list">
              {rows.map((r) => <RequestRow key={r.id} row={r} trainName={trainName} />)}
            </ul>
          </section>
        ))}
      </Stack>
    </>
  );
}
