// SPDX-License-Identifier: Apache-2.0
// /responses/:id (observer): the whole flow in one page, driven by the response's status: license, then (once
// licensed) upload mode, uploaders, note and links, review and submit; after submitting, the files and the comments.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { isEditable, type ResponseMode } from '../../../shared/responses';
import { usePageTitle } from '../usePageTitle';
import { Dialog, ErrorNote, Group, PageHeader, Stack } from '../ui';
import { both } from '../requests/format';
import AnalysisResults, { ANALYSIS_STATUSES } from './AnalysisResults';
import PhotometryResults from './PhotometryResults';
import Comments from './Comments';
import { formatBytes, nightText, STATUS_LABEL } from './format';
import LicenseStep from './LicenseStep';
import NoteForm from './NoteForm';
import Review, { Warnings } from './Review';
import type { FileView, ResponseDetail, ResponseView, UploadView } from './types';
import { FramesUploader, ZipUploader } from './Uploaders';
import { UploadController } from './uploader';

const MODE_TEXT: Record<ResponseMode, string> = {
  zip: 'One zip file: pack everything into one .zip and upload it.',
  frames: 'Organized frames: upload each file in its section (science by target and filter, bias, darks, flats, dark-flats, other).',
};

function ModeSwitch({ response, locked, onChange }: { response: ResponseView; locked: boolean; onChange(mode: ResponseMode): void }) {
  return (
    <Group title="How you upload">
      <fieldset className="field-group" disabled={locked}>
        <legend className="visually-hidden">Upload mode</legend>
        <Stack gap={2}>
          {(['zip', 'frames'] as const).map((m) => (
            <label key={m} className="checkbox">
              <input type="radio" name="mode" checked={response.mode === m} onChange={() => onChange(m)} />
              <span>{MODE_TEXT[m]}</span>
            </label>
          ))}
          {locked && <p className="muted">Finish or cancel the uploads in progress to change this.</p>}
        </Stack>
      </fieldset>
    </Group>
  );
}

export default function ResponsePage() {
  usePageTitle('Response');
  const { id = '' } = useParams();
  const { call } = useAuth();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<ResponseDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingMode, setPendingMode] = useState<ResponseMode | null>(null);
  const [modeError, setModeError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(() => {
    call<ResponseDetail>(`/responses/${encodeURIComponent(id)}`)
      .then((d) => { setDetail(d); setError(null); })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this response.'));
  }, [call, id]);
  useEffect(load, [load]);

  const controller = useMemo(() => new UploadController(call, id, () => load()), [call, id, load]);
  useEffect(() => () => controller.destroy(), [controller]);
  const items = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  if (error && !detail) return <ErrorNote>{error}</ErrorNote>;
  if (!detail) return <p className="muted">Loading…</p>;
  const { response, files } = detail;
  const editable = isEditable(response.status);
  const tracked = new Set(items.map((i) => i.uploadId));
  const unfinished: UploadView[] = detail.uploads.filter((u) => !tracked.has(u.id));
  const title = detail.request?.title ?? 'Response';
  const api = `/responses/${encodeURIComponent(response.id)}`;

  const deleteFile = (f: FileView) => {
    call(`${api}/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' }).then(load, (e) => setError(e instanceof ApiError ? e.message : 'Could not delete the file.'));
  };
  const recheckFile = (f: FileView): Promise<void> =>
    call(`${api}/files/${encodeURIComponent(f.id)}/inspect`, { method: 'POST' }).then(load, (e) => setError(e instanceof ApiError ? e.message : 'Could not check the file again.'));
  const cancelUnfinished = (u: UploadView) => {
    call(`${api}/uploads/${encodeURIComponent(u.id)}`, { method: 'DELETE' }).then(load, (e) => setError(e instanceof ApiError ? e.message : 'Could not cancel the upload.'));
  };

  const switchMode = async (mode: ResponseMode, confirm: boolean) => {
    setModeError(null);
    try {
      await call(api, { method: 'PUT', body: { mode, ...(confirm ? { confirm: true } : {}) } });
      setPendingMode(null);
      load();
    } catch (e) {
      setPendingMode(null);
      if (e instanceof ApiError && e.code === 'confirm_required') setPendingMode(mode);
      else setModeError(e instanceof ApiError ? e.message : 'Could not change the mode.');
    }
  };
  const requestMode = (mode: ResponseMode) => {
    if (mode === response.mode) return;
    if (response.fileCount > 0) setPendingMode(mode);
    else void switchMode(mode, false);
  };

  const submit = async (): Promise<string | null> => {
    try {
      await call(`${api}/submit`, { method: 'POST' });
      load();
      return null;
    } catch (e) {
      load();
      return e instanceof ApiError ? e.message : 'Could not submit.';
    }
  };

  const deleteResponse = async () => {
    try {
      await call(api, { method: 'DELETE' });
      void navigate('/responses');
    } catch (e) {
      setConfirmDelete(false);
      setError(e instanceof ApiError ? e.message : 'Could not delete the response.');
    }
  };

  const busyUploads = items.length > 0 || unfinished.length > 0 || (response.uploadsInProgress ?? 0) > 0;
  const uploaderProps = { mode: response.mode, files, unfinished, items, controller, onDeleteFile: deleteFile, onRecheckFile: recheckFile, onCancelUnfinished: cancelUnfinished };

  return (
    <Stack gap={4}>
      <PageHeader
        title={`Response to “${title}”`}
        description={<>For {nightText(response.night)} · <strong>{STATUS_LABEL[response.status]}</strong></>}
        actions={<Link to="/responses">My responses</Link>}
      />
      {error && <ErrorNote>{error}</ErrorNote>}

      {response.status === 'draft' && (
        <LicenseStep response={response} onAccepted={() => load()} onStale={() => undefined} />
      )}

      {response.status === 'licensed' && (
        <>
          <ModeSwitch response={response} locked={busyUploads} onChange={requestMode} />
          {modeError && <ErrorNote>{modeError}</ErrorNote>}
          {response.mode === 'zip' ? <ZipUploader {...uploaderProps} /> : <FramesUploader {...uploaderProps} />}
          <NoteForm response={response} onSaved={() => load()} />
          <Review response={response} observerUsedBytes={detail.observerUsedBytes} files={files} blockers={detail.submit?.reasons ?? []} busyUploads={busyUploads} onSubmit={submit} />
        </>
      )}

      {editable && (
        <Group title="Delete this response" tone="danger" actions={<button type="button" className="button button-danger" onClick={() => setConfirmDelete(true)}>Delete response…</button>}>
          <p>Before you submit, you may delete the response and everything uploaded to it. Nothing is licensed.</p>
        </Group>
      )}

      {!editable && (
        <>
          <Group title="Your submission">
            <Stack gap={2}>
              {response.license && (
                <p>
                  License accepted {both(response.license.acceptedAt)}, version {response.license.version}. Granted to {response.license.grantees.researcherName}
                  {response.license.grantees.institution ? ` and ${response.license.grantees.institution}` : ''}.
                </p>
              )}
              <p>{response.fileCount} file{response.fileCount === 1 ? '' : 's'}, {formatBytes(response.bytes)}.{response.receivedAt ? ` The researcher marked it received on ${both(response.receivedAt)}.` : ''}</p>
              {response.note && <p className="comment-text">{response.note}</p>}
              {response.externalLinks && response.externalLinks.length > 0 && (
                <ul>{response.externalLinks.map((l) => <li key={l.url}><a href={l.url} rel="noopener noreferrer nofollow" target="_blank">{l.label || l.url}</a></li>)}</ul>
              )}
              <ul className="plain-list">
                {files.map((f) => <li key={f.id}>{f.name} <span className="muted">({f.category}{f.group ? ` · ${f.group}` : ''}, {formatBytes(f.bytes)})</span></li>)}
              </ul>
              <Warnings files={files} />
            </Stack>
          </Group>
          {ANALYSIS_STATUSES.includes(response.status) && <AnalysisResults responseId={response.id} status={response.status} summary={response.analysis?.summary} report={response.analysis?.report} />}
          {ANALYSIS_STATUSES.includes(response.status) && response.photometry && <PhotometryResults responseId={response.id} photometry={response.photometry} />}
          {response.status !== 'removed' && <Comments responseId={response.id} canPost />}
        </>
      )}

      {pendingMode && (
        <Dialog
          title="Change how you upload?"
          onClose={() => setPendingMode(null)}
          footer={
            <>
              <button type="button" className="button button-secondary" onClick={() => setPendingMode(null)}>Keep what I have</button>
              <button type="button" className="button button-danger" onClick={() => void switchMode(pendingMode, true)}>Delete my files and switch</button>
            </>
          }
        >
          <p>Switching to {pendingMode === 'zip' ? 'one zip file' : 'organized frames'} deletes the {response.fileCount} file{response.fileCount === 1 ? '' : 's'} uploaded so far.</p>
        </Dialog>
      )}
      {confirmDelete && (
        <Dialog
          title="Delete this response?"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button type="button" className="button button-secondary" onClick={() => setConfirmDelete(false)}>Cancel</button>
              <button type="button" className="button button-danger" onClick={() => void deleteResponse()}>Delete response</button>
            </>
          }
        >
          <p>This deletes the response and all its files. It can’t be undone.</p>
        </Dialog>
      )}
    </Stack>
  );
}
