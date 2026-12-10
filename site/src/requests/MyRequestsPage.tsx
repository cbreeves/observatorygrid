// SPDX-License-Identifier: Apache-2.0
// /requests/mine (docs/design/science-requests.md §9): the researcher's requests, with the actions each status allows.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Gate } from '../features/access';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { TEMPLATES } from '../../../shared/requests';
import { Dialog, ErrorNote, PageHeader, Stack } from '../ui';
import { timeText, type OwnerRequest } from './view';

interface Mine {
  requests: OwnerRequest[];
  active: number;
  limits: { active: number };
}

type Action = 'publish' | 'close' | 'cancel' | 'delete';
const VERBS: Record<Action, string> = { publish: 'Publish', close: 'Close', cancel: 'Cancel', delete: 'Delete' };
const CONFIRM: Record<Exclude<Action, 'publish'>, string> = {
  close: 'Close this request? Observers stop seeing it as open, because you have enough data. Commitments stay visible to you.',
  cancel: 'Cancel this request? Observers who committed are no longer needed.',
  delete: 'Delete this draft? This cannot be undone.',
};

export default function MyRequestsPage() {
  usePageTitle('My requests');
  const { call } = useAuth();
  const [data, setData] = useState<Mine | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ request: OwnerRequest; action: Exclude<Action, 'publish'> } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const mine = await call<Mine>('/requests/mine');
      setData(mine);
      setError(null);
      // How many observers committed, for the requests that have been open.
      const open = mine.requests.filter((r) => r.status !== 'draft');
      const out = await Promise.all(
        open.map(async (r) => {
          try {
            const c = await call<{ commitments: unknown[] }>(`/requests/${encodeURIComponent(r.id)}/commitments`);
            return [r.id, c.commitments.length] as const;
          } catch {
            return undefined;
          }
        }),
      );
      setCounts(Object.fromEntries(out.filter((x): x is readonly [string, number] => x !== undefined)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load your requests.');
    }
  }, [call]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (r: OwnerRequest, action: Action) => {
    setBusy(true);
    setActionError(null);
    try {
      if (action === 'delete') await call(`/requests/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
      else await call(`/requests/${encodeURIComponent(r.id)}/${action}`, { method: 'POST' });
      setPending(null);
      await load();
    } catch (err) {
      setPending(null);
      setActionError(err instanceof ApiError ? `${r.title}: ${err.message}` : `Could not ${action} the request.`);
    }
    setBusy(false);
  };
  const ask = (request: OwnerRequest, action: Action) => (action === 'publish' ? void run(request, action) : setPending({ request, action }));

  return (
    <Stack gap={4}>
      <PageHeader
        title="My requests"
        description="Science requests you have written, and who committed to them."
        actions={<Link className="button" to="/requests/new">New request</Link>}
      />
      {error && <ErrorNote>{error}</ErrorNote>}
      {actionError && <ErrorNote>{actionError}</ErrorNote>}
      {!data && !error && <p className="muted">Loading…</p>}
      {data && (
        <>
          <p className="muted">{data.active} of {data.limits.active} active (draft or published) requests used.</p>
          {data.requests.length === 0 ? (
            <p className="muted">You haven’t written a request yet.</p>
          ) : (
            <table className="table">
              <caption>Your requests, most recently changed first</caption>
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Science case</th>
                  <th scope="col">Status</th>
                  <th scope="col">Time</th>
                  <th scope="col">Commitments</th>
                  <th scope="col"><span className="visually-hidden">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.requests.map((r) => (
                  <tr key={r.id} data-status={r.status}>
                    <th scope="row">{r.title}</th>
                    <td>{TEMPLATES[r.scienceCase]?.label ?? r.scienceCase}</td>
                    <td>
                      <span className="badge">{r.status}</span>
                      {r.moderation && r.status === 'draft' && <p className="error" role="note">Unpublished by an administrator: {r.moderation.reason}</p>}
                    </td>
                    <td>{timeText(r)}</td>
                    <td>{r.status === 'draft' ? '—' : `${counts[r.id] ?? '…'} / ${r.observersWanted}`}</td>
                    <td>
                      <div className="cluster gap-1">
                        {(r.status === 'draft' || r.status === 'published') && (
                          <Link className="button button-quiet button-sm" to={`/requests/${r.id}/edit`} aria-label={`Edit ${r.title}`}>Edit</Link>
                        )}
                        {r.status === 'draft' && <ActionButton r={r} action="publish" ask={ask} busy={busy} />}
                        {r.status === 'published' && <ActionButton r={r} action="close" ask={ask} busy={busy} />}
                        {(r.status === 'draft' || r.status === 'published') && <ActionButton r={r} action="cancel" ask={ask} busy={busy} />}
                        {r.status === 'draft' && <ActionButton r={r} action="delete" ask={ask} busy={busy} />}
                        {r.status !== 'draft' && (
                          <Link className="button button-quiet button-sm" to={`/requests/${r.id}/commitments`} aria-label={`Commitments to ${r.title}`}>Commitments</Link>
                        )}
                        {r.status !== 'draft' && (
                          <Gate item="request-responses">
                            <Link className="button button-quiet button-sm" to={`/requests/${r.id}/responses`} aria-label={`Responses to ${r.title}`}>Responses</Link>
                          </Gate>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {pending && (
        <Dialog
          title={`${VERBS[pending.action]} “${pending.request.title}”?`}
          onClose={() => setPending(null)}
          dismissible={!busy}
          footer={
            <>
              <button type="button" className="button button-secondary" disabled={busy} onClick={() => setPending(null)}>Keep it</button>
              <button type="button" className="button button-danger" disabled={busy} onClick={() => void run(pending.request, pending.action)}>
                {busy ? 'Working…' : VERBS[pending.action]}
              </button>
            </>
          }
        >
          <p>{CONFIRM[pending.action]}</p>
        </Dialog>
      )}
    </Stack>
  );
}

function ActionButton({ r, action, ask, busy }: { r: OwnerRequest; action: Action; ask(r: OwnerRequest, a: Action): void; busy: boolean }) {
  return (
    <button type="button" className="button button-quiet button-sm" disabled={busy} aria-label={`${VERBS[action]} ${r.title}`} onClick={() => ask(r, action)}>
      {VERBS[action]}
    </button>
  );
}
