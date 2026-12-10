// SPDX-License-Identifier: Apache-2.0
// /responses: the observer's responses, newest first.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader } from '../ui';
import { both } from '../requests/format';
import { formatBytes, nightText, STATUS_LABEL } from './format';
import type { ResponseRow } from './types';

export default function MyResponsesPage() {
  usePageTitle('My responses');
  const { call } = useAuth();
  const [rows, setRows] = useState<ResponseRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call<{ responses: ResponseRow[] }>('/responses/mine')
      .then((r) => setRows(r.responses))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load your responses.'));
  }, [call]);

  return (
    <>
      <PageHeader title="My responses" description="Your imagery for the requests you committed to." actions={<Link to="/requests/committed">My commitments</Link>} />
      {error && <ErrorNote>{error}</ErrorNote>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && rows.length === 0 && <p className="muted">You have no responses yet. Start one from <Link to="/requests/committed">My commitments</Link>.</p>}
      {rows && rows.length > 0 && (
        <ul className="plain-list">
          {rows.map((r) => (
            <li key={r.id} className="request-row" data-status={r.status}>
              <h2><Link to={`/responses/${encodeURIComponent(r.id)}`}>{r.request.title ?? 'A request that is no longer available'}</Link></h2>
              <p><strong>{STATUS_LABEL[r.status]}</strong> · {nightText(r.night)}</p>
              <p className="muted">
                {r.fileCount} file{r.fileCount === 1 ? '' : 's'}, {formatBytes(r.bytes)} · started {both(r.createdAt)}
                {r.submittedAt ? ` · submitted ${both(r.submittedAt)}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
