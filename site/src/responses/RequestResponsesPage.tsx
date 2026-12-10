// SPDX-License-Identifier: Apache-2.0
// /requests/:id/responses (docs/design/request-responses.md §5): the request owner's list of submitted responses.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader, Stack } from '../ui';
import type { OwnerRequest } from '../requests/view';
import { STATUS_TEXT, bytesText, dayText, nightLabel, regionText } from './format';
import type { ResponseView } from './types';

export default function RequestResponsesPage() {
  const { id = '' } = useParams();
  usePageTitle('Responses');
  const { call } = useAuth();
  const [request, setRequest] = useState<OwnerRequest | null>(null);
  const [rows, setRows] = useState<ResponseView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([
      call<{ request: OwnerRequest }>(`/requests/${encodeURIComponent(id)}`),
      call<{ responses: ResponseView[] }>(`/requests/${encodeURIComponent(id)}/responses`),
    ])
      .then(([r, list]) => {
        if (!live) return;
        setRequest(r.request);
        setRows(list.responses);
      })
      .catch((err) => live && setError(err instanceof ApiError ? err.message : 'Could not load the responses.'));
    return () => {
      live = false;
    };
  }, [call, id]);

  return (
    <Stack gap={4}>
      <PageHeader
        title={request ? `Responses to “${request.title}”` : 'Responses'}
        description="Observers' submitted responses. You can see the files and their checks, and read the license, but not download yet."
      />
      <p><Link to="/requests/mine">← My requests</Link></p>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && (rows.length === 0 ? (
        <p className="muted">Nobody has submitted a response yet.</p>
      ) : (
        <table className="table">
          <caption>Submitted responses, earliest first</caption>
          <thead>
            <tr>
              <th scope="col">Observer</th>
              <th scope="col">Night</th>
              <th scope="col">Equipment</th>
              <th scope="col">Region</th>
              <th scope="col">Files</th>
              <th scope="col">Size</th>
              <th scope="col">Status</th>
              <th scope="col"><span className="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-status={r.status}>
                <th scope="row">{r.observerName}</th>
                <td>{nightLabel(r.night, request?.time)}</td>
                <td>{r.trainSummary}</td>
                <td>{regionText(r.siteRegion)}</td>
                <td className="num">{r.fileCount}</td>
                <td className="num">{bytesText(r.bytes)}</td>
                <td>
                  {STATUS_TEXT[r.status]}
                  {r.receivedAt && <span className="hint"> received {dayText(r.receivedAt)}</span>}
                </td>
                <td><Link className="button button-quiet button-sm" to={`/responses/${encodeURIComponent(r.id)}`} aria-label={`Open the response of ${r.observerName}, ${nightLabel(r.night, request?.time)}`}>Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </Stack>
  );
}
