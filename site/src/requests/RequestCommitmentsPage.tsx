// SPDX-License-Identifier: Apache-2.0
// /requests/:id/commitments (docs/design/science-requests.md §6, §2 decision 3): who committed, with what. Only the
// fields the API shares with the researcher: display name, train summary, location rounded to 1°, window, status.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader, Stack } from '../ui';
import { regionText, trainText, type OwnerRequest, type SharedCommitment } from './view';

const STATUS_TEXT: Record<SharedCommitment['status'], string> = {
  committed: 'Committed',
  'needs-recheck': 'Asked to re-check',
  withdrawn: 'Withdrawn',
};

const when = (iso: string) => iso.slice(0, 16).replace('T', ' ');

export default function RequestCommitmentsPage() {
  const { id = '' } = useParams();
  usePageTitle('Commitments');
  const { call } = useAuth();
  const [request, setRequest] = useState<OwnerRequest | null>(null);
  const [rows, setRows] = useState<SharedCommitment[] | null>(null);
  const [wanted, setWanted] = useState<number | undefined>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([
      call<{ request: OwnerRequest }>(`/requests/${encodeURIComponent(id)}`),
      call<{ commitments: SharedCommitment[]; observersWanted: number }>(`/requests/${encodeURIComponent(id)}/commitments`),
    ])
      .then(([r, c]) => {
        if (!live) return;
        setRequest(r.request);
        setRows(c.commitments);
        setWanted(c.observersWanted);
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not load the commitments.'));
    return () => {
      live = false;
    };
  }, [call, id]);

  const active = rows?.filter((c) => c.status !== 'withdrawn').length ?? 0;
  return (
    <Stack gap={4}>
      <PageHeader title={request ? `Commitments to “${request.title}”` : 'Commitments'} description="Observers who committed to this request. Locations are rounded to the nearest degree; exact locations and equipment lists are never shared." />
      <p><Link to="/requests/mine">← My requests</Link></p>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && (
        <>
          <p className="muted">{active} of {wanted ?? '?'} observers wanted.</p>
          {rows.length === 0 ? (
            <p className="muted">Nobody has committed yet.</p>
          ) : (
            <table className="table">
              <caption>Commitments, earliest first</caption>
              <thead>
                <tr>
                  <th scope="col">Observer</th>
                  <th scope="col">Equipment</th>
                  <th scope="col">Region</th>
                  <th scope="col">Window</th>
                  <th scope="col">Status</th>
                  <th scope="col">Responses</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((c, i) => (
                  <tr key={i} data-status={c.status}>
                    <th scope="row">{c.displayName}</th>
                    <td>{trainText(c.summary)}</td>
                    <td>{regionText(c.location)}</td>
                    <td>{c.window ? `${when(c.window.startUtc)} to ${when(c.window.endUtc)} UTC` : 'Any'}</td>
                    <td>{STATUS_TEXT[c.status]}{c.status === 'needs-recheck' && c.recheckSince ? ` since ${when(c.recheckSince)} UTC` : ''}</td>
                    <td className="num">{c.responses ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Stack>
  );
}
