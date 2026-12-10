// SPDX-License-Identifier: Apache-2.0
// /requests/committed: the observer's commitments and their status (responding: T-075).
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { Gate } from '../features/access';
import NewResponseDialog from '../responses/NewResponseDialog';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader } from '../ui';
import { Tip } from '../ui/Tip';
import { both } from './format';
import { caseLabel } from './RequestsPage';
import type { CommittedRow } from './types';

const STATUS = { committed: 'Committed', 'needs-recheck': 'Needs a re-check', withdrawn: 'Withdrawn' } as const;

export default function CommitmentsPage() {
  usePageTitle('My commitments');
  const { call } = useAuth();
  const [rows, setRows] = useState<CommittedRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [responding, setResponding] = useState<CommittedRow | null>(null);

  useEffect(() => {
    call<{ commitments: CommittedRow[] }>('/requests/committed')
      .then((r) => setRows(r.commitments))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load your commitments.'));
  }, [call]);

  return (
    <>
      <PageHeader title="My commitments" description="The requests you have committed to." actions={<Link to="/requests">Find requests</Link>} />
      {error && <ErrorNote>{error}</ErrorNote>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && rows.length === 0 && <p className="muted">You have no commitments yet. <Link to="/requests">Find requests</Link>.</p>}
      {rows && rows.length > 0 && (
        <ul className="plain-list">
          {rows.map((c) => (
            <li key={c.requestId} className="request-row" data-status={c.status}>
              <h2><Link to={`/requests/${c.requestId}`}>{c.request.title}</Link></h2>
              <p>
                {caseLabel(c.request.scienceCase)} · <strong>{STATUS[c.status]}</strong>{c.status === 'needs-recheck' && <> <Tip term="needs-recheck" /></>} · request {c.request.status}
              </p>
              <p className="muted">Committed {both(c.committedAt)}{c.responses > 0 ? ` · ${c.responses} response${c.responses === 1 ? '' : 's'} submitted` : ''}</p>
              {c.status !== 'withdrawn' && ['published', 'closed', 'expired'].includes(c.request.status) && (
                <Gate item="my-responses">
                  <p><button type="button" className="button button-secondary" onClick={() => setResponding(c)}>New response</button></p>
                </Gate>
              )}
              {c.status === 'needs-recheck' && (
                <p>
                  The researcher changed this request{c.request.changedAt ? ` on ${both(c.request.changedAt)}` : c.recheckSince ? ` on ${both(c.recheckSince)}` : ''}.{' '}
                  <Link to={`/requests/${c.requestId}`}>See what changed and re-check</Link>.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {responding && <NewResponseDialog requestId={responding.requestId} title={responding.request.title} onClose={() => setResponding(null)} />}
    </>
  );
}
