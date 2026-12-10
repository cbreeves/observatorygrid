// SPDX-License-Identifier: Apache-2.0
// Requests tab (docs/design/science-requests.md §9): the published requests (and recent ones that are no longer),
// and unpublishing one with a reason the researcher sees.
import { Fragment, useState } from 'react';
import { REQUEST_STATUSES } from '../../../shared/requests/types';
import { TEMPLATES } from '../../../shared/requests/templates';
import { Gate } from '../features/access';
import { Dialog, Field, Stack, Toolbar } from '../ui';
import ResponsesPanel from './ResponsesPanel';
import type { AdminRequest, AdminRequestList } from './requests';
import { ErrorNote, errorText, useAdmin, useLoad } from './shared';

/** Characters in an unpublish reason (api/src/handlers/requests.ts REQUESTS_LIMITS.reason). */
const REASON_MAX = 500;

const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString() : '—');

export default function RequestsTab() {
  const { get } = useAdmin();
  const list = useLoad(() => get<AdminRequestList>('/requests'));
  const [rows, setRows] = useState<Record<string, AdminRequest>>({});
  const [status, setStatus] = useState('');
  const [target, setTarget] = useState<AdminRequest | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const requests = (list.data?.requests ?? []).map((r) => rows[r.id] ?? r).filter((r) => !status || r.status === status);

  return (
    <Stack gap={4}>
      <h2>Requests</h2>
      <Toolbar
        end={
          <button type="button" className="button button-secondary button-sm" onClick={list.reload} disabled={list.loading}>
            Refresh
          </button>
        }
      >
        <label className="toolbar-field">
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {REQUEST_STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
      </Toolbar>
      <ErrorNote error={list.error} />
      {list.data && list.data.recentDays > 0 && (
        <p className="muted">Published requests, and those published in the last {list.data.recentDays} days.</p>
      )}
      {requests.length === 0 && !list.loading && !list.error ? (
        <p className="muted">No requests{status ? ' match this filter' : ' yet'}.</p>
      ) : (
        <table className="admin-table">
          <caption>Requests, newest published first</caption>
          <thead>
            <tr>
              <th scope="col">Title</th>
              <th scope="col">Science case</th>
              <th scope="col">Researcher</th>
              <th scope="col">Status</th>
              <th scope="col">Published</th>
              <th scope="col">Commitments</th>
              <th scope="col"><span className="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {requests.map((r) => (
              <Fragment key={r.id}>
              <tr data-status={r.status}>
                <th scope="row">{r.title}</th>
                <td>{TEMPLATES[r.scienceCase]?.label ?? r.scienceCase}</td>
                <td>{r.ownerName ?? '—'}</td>
                <td>
                  {r.status}
                  {r.moderation && <span className="hint"> unpublished: {r.moderation.reason}</span>}
                </td>
                <td>{day(r.publishedAt)}</td>
                <td>{r.commitments ?? '—'}</td>
                <td>
                  <Gate item="admin.responses">
                    <button type="button" className="button button-quiet button-sm" aria-expanded={open === r.id} aria-label={`Responses to ${r.title}`} onClick={() => setOpen(open === r.id ? null : r.id)}>
                      Responses
                    </button>
                  </Gate>
                  {r.status === 'published' && (
                    <button type="button" className="button button-quiet button-sm" aria-label={`Unpublish ${r.title}`} onClick={() => setTarget(r)}>
                      Unpublish
                    </button>
                  )}
                </td>
              </tr>
              {open === r.id && (
                <tr>
                  <td colSpan={7}><Gate item="admin.responses"><ResponsesPanel requestId={r.id} title={r.title} /></Gate></td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      {list.loading && <p className="muted">Loading…</p>}
      {target && (
        <UnpublishDialog
          request={target}
          onClose={() => setTarget(null)}
          onDone={(updated) => setRows((prev) => ({ ...prev, [updated.id]: updated }))}
        />
      )}
    </Stack>
  );
}

function UnpublishDialog({ request, onClose, onDone }: { request: AdminRequest; onClose(): void; onDone(r: AdminRequest): void }) {
  const { send } = useAdmin();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = reason.trim() === '';

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await send<{ request: AdminRequest }>('POST', `/requests/${encodeURIComponent(request.id)}/unpublish`, { reason: reason.trim() });
      onDone({ ...request, ...out.request });
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Unpublish “${request.title}”`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="button" onClick={() => void submit()} disabled={busy || missing}>
            {busy ? 'Working…' : 'Unpublish'}
          </button>
        </>
      }
    >
      <Stack gap={3}>
        <p>The request goes back to draft and observers no longer see it. The researcher sees your reason.</p>
        <Field label="Reason" id="unpublish-reason" tip="unpublish-reason" count={`${reason.length} / ${REASON_MAX}`}>
          <textarea value={reason} maxLength={REASON_MAX} required onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorNote error={error} />
      </Stack>
    </Dialog>
  );
}
