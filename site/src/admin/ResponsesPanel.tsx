// SPDX-License-Identifier: Apache-2.0
// A request's responses for moderators (docs/design/request-responses.md §5, §8): metadata and nothing else: no file
// contents, no file names, no download. Removing a response's files, or running its frame analysis again (from
// `analysis-failed`, or `submitted` when it never started), needs a reason; both are audited by the API.
import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { CheckField, Dialog, Field, Stack } from '../ui';
import { STATUS_TEXT, bytesText, instantText, nightLabel } from '../responses/format';
import type { ResponseView } from '../responses/types';
import { ErrorNote, errorText, useAdmin, useLoad } from './shared';

/** Characters in a removal reason (api/src/handlers/responses.ts MAX_REASON). */
const REASON_MAX = 500;
/** Statuses the API re-runs the analysis from (api/src/handlers/responses.ts RERUNNABLE). */
const RERUNNABLE: readonly ResponseView['status'][] = ['analysis-failed', 'submitted'];

export default function ResponsesPanel({ requestId, title }: { requestId: string; title: string }) {
  const { get } = useAdmin();
  const list = useLoad(() => get<{ responses: ResponseView[] }>(`/requests/${encodeURIComponent(requestId)}/responses`));
  const [updated, setUpdated] = useState<Record<string, ResponseView>>({});
  const [target, setTarget] = useState<ResponseView | null>(null);
  const [rerun, setRerun] = useState<ResponseView | null>(null);
  const rows = (list.data?.responses ?? []).map((r) => updated[r.id] ?? r);

  return (
    <section aria-label={`Responses to ${title}`}>
      <h3>Responses</h3>
      <ErrorNote error={list.error} />
      {list.loading && <p className="muted">Loading…</p>}
      {!list.loading && !list.error && rows.length === 0 && <p className="muted">No submitted responses.</p>}
      {rows.length > 0 && (
        <table className="admin-table">
          <caption>Responses to {title}</caption>
          <thead>
            <tr>
              <th scope="col">Observer</th>
              <th scope="col">Night</th>
              <th scope="col">Status</th>
              <th scope="col">Files</th>
              <th scope="col">Size</th>
              <th scope="col">Submitted</th>
              <th scope="col"><span className="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-status={r.status}>
                <th scope="row">{r.observerName}</th>
                <td>{nightLabel(r.night)}</td>
                <td>
                  {STATUS_TEXT[r.status]}
                  {r.removal && <span className="hint"> removed: {r.removal.reason}</span>}
                </td>
                <td className="num">{r.fileCount}</td>
                <td className="num">{bytesText(r.bytes)}</td>
                <td>{r.submittedAt ? instantText(r.submittedAt) : '—'}</td>
                <td>
                  {RERUNNABLE.includes(r.status) && (
                    <button type="button" className="button button-quiet button-sm" aria-label={`Re-run analysis of ${r.observerName}, ${nightLabel(r.night)}`} onClick={() => setRerun(r)}>
                      Re-run analysis
                    </button>
                  )}
                  {r.status !== 'removed' && r.status !== 'files-expired' && (
                    <button type="button" className="button button-quiet button-sm" aria-label={`Remove files of ${r.observerName}, ${nightLabel(r.night)}`} onClick={() => setTarget(r)}>
                      Remove files
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rerun && (
        <RerunDialog
          response={rerun}
          onClose={() => setRerun(null)}
          onDone={(r) => setUpdated((prev) => ({ ...prev, [r.id]: r }))}
        />
      )}
      {target && (
        <RemoveDialog
          response={target}
          onClose={() => setTarget(null)}
          onDone={(r) => setUpdated((prev) => ({ ...prev, [r.id]: r }))}
        />
      )}
    </section>
  );
}

function RemoveDialog({ response, onClose, onDone }: { response: ResponseView; onClose(): void; onDone(r: ResponseView): void }) {
  const { call } = useAuth();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = reason.trim() === '';

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      // Not under /admin: the responses API's own moderation route (requests:moderate).
      const out = await call<{ response: ResponseView }>(`/responses/${encodeURIComponent(response.id)}/remove`, { method: 'POST', body: { reason: reason.trim() } });
      onDone(out.response);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Remove the files of ${response.observerName}’s response`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="button button-danger" onClick={() => void submit()} disabled={busy || missing}>
            {busy ? 'Working…' : 'Remove files'}
          </button>
        </>
      }
    >
      <Stack gap={3}>
        <p>All files of this response are deleted and cannot be restored. The record stays, marked removed, with your reason.</p>
        <Field label="Reason" id="remove-files-reason" count={`${reason.length} / ${REASON_MAX}`}>
          <textarea value={reason} maxLength={REASON_MAX} required onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorNote error={error} />
      </Stack>
    </Dialog>
  );
}

function RerunDialog({ response, onClose, onDone }: { response: ResponseView; onClose(): void; onDone(r: ResponseView): void }) {
  const { call } = useAuth();
  const [reason, setReason] = useState('');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = reason.trim() === '';

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await call<{ response: ResponseView }>(`/responses/${encodeURIComponent(response.id)}/analysis/rerun`, {
        method: 'POST',
        body: { reason: reason.trim(), ...(all ? { reanalyzeAll: true } : {}) },
      });
      onDone(out.response);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Re-run the analysis of ${response.observerName}’s response`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="button" onClick={() => void submit()} disabled={busy || missing}>
            {busy ? 'Working…' : 'Re-run analysis'}
          </button>
        </>
      }
    >
      <Stack gap={3}>
        <p>The analysis starts again. By default it skips files that already have results, including ones that failed.</p>
        <CheckField label="Re-analyze everything" hint="Deletes this response’s analysis results first, so every file is analyzed again.">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
        </CheckField>
        <Field label="Reason" id="rerun-analysis-reason" count={`${reason.length} / ${REASON_MAX}`}>
          <textarea value={reason} maxLength={REASON_MAX} required onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ErrorNote error={error} />
      </Stack>
    </Dialog>
  );
}
