// SPDX-License-Identifier: Apache-2.0
// /requests/:id: the request, a checklist per train–site pair, the researcher popup (matched only) and commit.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader, Stack } from '../ui';
import { Tip } from '../ui/Tip';
import type { GlossaryKey } from '../help/glossary';
import type { EquipmentData } from '../equipment/types';
import Checklist from './Checklist';
import CommitDialog from './CommitDialog';
import { OUTCOME_LABEL, both, timeLines } from './format';
import ResearcherDialog from './ResearcherDialog';
import { caseLabel } from './RequestsPage';
import type { Commitment, DetailResult } from './types';

const CREDIT = { 'co-authorship': 'Co-authorship', acknowledgement: 'Acknowledgement', none: 'No credit' } as const;
const REPORTS = { aavso: 'AAVSO', mpc: 'Minor Planet Center', exoclock: 'ExoClock', url: 'A web page' } as const;

export default function RequestDetailPage() {
  const { id = '' } = useParams();
  const { call } = useAuth();
  const [detail, setDetail] = useState<DetailResult | null>(null);
  const [equipment, setEquipment] = useState<EquipmentData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [popup, setPopup] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [commitment, setCommitment] = useState<Commitment | null>(null);
  usePageTitle(detail?.request.title ?? 'Request');

  const load = useCallback(async () => {
    try {
      const [d, e] = await Promise.all([
        call<DetailResult>(`/requests/${encodeURIComponent(id)}`),
        call<EquipmentData>('/equipment'),
      ]);
      setDetail(d);
      setEquipment(e);
      setCommitment(d.commitment);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load this request.');
    }
  }, [call, id]);
  useEffect(() => { void load(); }, [load]);

  const withdraw = async () => {
    try {
      const out = await call<{ commitment: Commitment }>(`/requests/${encodeURIComponent(id)}/commitments/withdraw`, { method: 'POST' });
      setCommitment(out.commitment);
      setConfirmWithdraw(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not withdraw.');
    }
  };

  if (error && !detail) return <><PageHeader title="Request" /><ErrorNote>{error}</ErrorNote><p><Link to="/requests">Back to Find requests</Link></p></>;
  if (!detail || !equipment) return <p className="muted">Loading…</p>;

  const { request, outcome } = detail;
  const holds = commitment && commitment.status !== 'withdrawn' ? commitment : null;
  const returnTo = `/requests/${request.id}`;
  const trainName = (tid: string) => equipment.trains.find((t) => t.id === tid)?.name ?? tid;
  const siteName = (sid: string) => equipment.sites.find((s) => s.id === sid)?.name ?? sid;
  const report = request.delivery.externalReport;

  return (
    <>
      <PageHeader title={request.title} description={`${caseLabel(request.scienceCase)} · priority ${request.priority}`} actions={<Link to="/requests">All requests</Link>} />
      <Stack gap={4}>
        {error && <ErrorNote>{error}</ErrorNote>}
        <p><span className="badge" data-outcome={outcome}>{OUTCOME_LABEL[outcome]}</span></p>
        {holds?.status === 'needs-recheck' && (
          <p className="error" role="status">The researcher changed this request{holds.recheckSince ? ` on ${both(holds.recheckSince)}` : ''}. Please check that your commitment still fits, then change or withdraw it.</p>
        )}
        <section aria-label="Summary">
          <h2>Summary</h2>
          <p className="preserve">{request.summary}</p>
          {request.program && <p>Program: {request.program.url ? <a href={request.program.url} target="_blank" rel="noopener noreferrer">{request.program.name}</a> : request.program.name}</p>}
        </section>
        <section aria-label="Targets">
          <h2>Targets</h2>
          <ul>
            {request.targets.map((t) => (
              <li key={t.name}>{t.name}{t.magMin !== undefined && t.magMax !== undefined ? `, magnitude ${t.magMin}–${t.magMax}${t.band ? ` ${t.band}` : ''}` : ''}{t.notes ? `: ${t.notes}` : ''}</li>
            ))}
          </ul>
        </section>
        <section aria-label="Time">
          <h2>Time <Tip term={`time-${request.time.mode}` as GlossaryKey} /></h2>
          <ul>{timeLines(request.time).map((l) => <li key={l}>{l}</li>)}</ul>
          {request.reportBy && <p>Wanted by {request.reportBy}.</p>}
        </section>
        <section aria-label="Credit and delivery">
          <h2>Credit and delivery</h2>
          <p>Credit: {CREDIT[request.credit.kind]}{request.credit.detail ? `: ${request.credit.detail}` : ''}</p>
          {report && <p>Also report to: {REPORTS[report.kind]}{report.url ? <> (<a href={report.url} target="_blank" rel="noopener noreferrer">{report.url}</a>)</> : null}</p>}
          {request.delivery.formatNotes && <p>Format notes: {request.delivery.formatNotes}</p>}
          <p>Imagery you submit is covered by the Observation License.</p>
        </section>
        <section aria-label="Researcher">
          <h2>Researcher</h2>
          <p>{detail.researcher}</p>
          {outcome === 'match' && (
            <button type="button" className="button button-secondary" onClick={() => setPopup(true)}>About the researcher</button>
          )}
        </section>

        <section aria-label="Commitment">
          <h2>Your commitment <Tip term="commitment" /></h2>
          {holds ? (
            <>
              <p>
                You committed with {trainName(holds.trainId)} at {siteName(holds.siteId)} ({holds.status}).
                {holds.window ? ` Window: ${both(holds.window.startUtc)}.` : ''}
              </p>
              <div className="actions">
                <button type="button" className="button button-secondary" onClick={() => setCommitting(true)}>Change commitment</button>
                {confirmWithdraw ? (
                  <>
                    <button type="button" className="button button-danger" onClick={() => void withdraw()}>Confirm withdraw</button>
                    <button type="button" className="button button-quiet" onClick={() => setConfirmWithdraw(false)}>Keep it</button>
                  </>
                ) : (
                  <button type="button" className="button button-quiet" onClick={() => setConfirmWithdraw(true)}>Withdraw</button>
                )}
              </div>
            </>
          ) : outcome === 'match' ? (
            <button type="button" className="button" onClick={() => setCommitting(true)}>Commit</button>
          ) : (
            <p className="muted">You can commit once one of your train and site pairs meets every hard requirement.</p>
          )}
        </section>

        <section aria-label="Checklist">
          <h2>Checklist <Tip term="pair" /></h2>
          {detail.pairs.length === 0 && <p className="muted">You have no imaging train and site yet. <Link to="/equipment">Add your equipment</Link>.</p>}
          {detail.pairs.map((p) => (
            <Checklist key={`${p.trainId}/${p.siteId}`} pair={p} returnTo={returnTo} label={`${trainName(p.trainId)} at ${siteName(p.siteId)}: ${OUTCOME_LABEL[p.outcome]}`} />
          ))}
        </section>
      </Stack>
      {popup && <ResearcherDialog requestId={request.id} onClose={() => setPopup(false)} />}
      {committing && (
        <CommitDialog
          detail={detail}
          equipment={equipment}
          existing={holds}
          onClose={() => setCommitting(false)}
          onDone={(c) => { setCommitment(c); setCommitting(false); }}
        />
      )}
    </>
  );
}
