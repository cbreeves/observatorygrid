// SPDX-License-Identifier: Apache-2.0
// /responses/:id (docs/design/request-responses.md §5): a submitted response for its request's owner: files by
// category and group with their inspection and warnings, the license record, comments, and Mark received.
// There is deliberately no way to download a file (decision 7).
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader, Stack, Tip } from '../ui';
import type { OwnerRequest } from '../requests/view';
import AnalysisResults, { ANALYSIS_STATUSES } from './AnalysisResults';
import PhotometryResults from './PhotometryResults';
import Comments from './ResearcherComments';
import FileTree from './FileTree';
import LicenseRecord from './LicenseRecord';
import { STATUS_TEXT, bytesText, instantText, nightLabel, regionText } from './format';
import type { FileView, ResponseView } from './types';

export default function ResearcherResponsePage() {
  const { id = '' } = useParams();
  usePageTitle('Response');
  const { call } = useAuth();
  const [response, setResponse] = useState<ResponseView | null>(null);
  const [files, setFiles] = useState<FileView[]>([]);
  const [request, setRequest] = useState<OwnerRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const out = await call<{ response: ResponseView; files: FileView[] }>(`/responses/${encodeURIComponent(id)}`);
      setResponse(out.response);
      setFiles(out.files);
      setRequest((await call<{ request: OwnerRequest }>(`/requests/${encodeURIComponent(out.response.requestId)}`)).request);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load this response.');
    }
  }, [call, id]);
  useEffect(() => { void load(); }, [load]);

  const received = async () => {
    setBusy(true);
    try {
      const out = await call<{ response: ResponseView }>(`/responses/${encodeURIComponent(id)}/received`, { method: 'POST' });
      setResponse(out.response);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not mark this response received.');
    } finally {
      setBusy(false);
    }
  };

  if (!response) {
    return error
      ? <><PageHeader title="Response" /><ErrorNote>{error}</ErrorNote><p><Link to="/requests/mine">Back to My requests</Link></p></>
      : <p className="muted">Loading…</p>;
  }
  const removed = response.status === 'removed';
  const warnings = files.reduce((n, f) => n + f.warnings.length, 0);

  return (
    <Stack gap={4}>
      <PageHeader title={`Response from ${response.observerName}`} description={nightLabel(response.night, request?.time)} />
      <p><Link to={`/requests/${response.requestId}/responses`}>← All responses{request ? ` to “${request.title}”` : ''}</Link></p>
      {error && <ErrorNote>{error}</ErrorNote>}
      {removed && <p className="error" role="status">An administrator removed this response’s files{response.removal ? `: ${response.removal.reason}` : ''}.</p>}

      <section aria-label="Summary">
        <h2>Summary</h2>
        <dl className="facts">
          <dt>Status</dt><dd>{STATUS_TEXT[response.status]}</dd>
          <dt>Equipment</dt><dd>{response.trainSummary}</dd>
          <dt>Region</dt><dd>{regionText(response.siteRegion)}</dd>
          <dt>Files</dt><dd>{response.fileCount} ({bytesText(response.bytes)}), {response.mode === 'zip' ? 'one zip archive' : 'by frame type'}</dd>
          {response.submittedAt && <><dt>Submitted</dt><dd>{instantText(response.submittedAt)}</dd></>}
          {response.retainUntil && <><dt>Files kept until</dt><dd>{response.retainUntil.slice(0, 10)}</dd></>}
        </dl>
        {response.note && <p className="preserve">{response.note}</p>}
        {response.externalLinks && response.externalLinks.length > 0 && (
          <ul>
            {response.externalLinks.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a></li>)}
          </ul>
        )}
        <div className="actions">
          {response.receivedAt ? (
            <p role="status">Marked received on {response.receivedAt.slice(0, 10)}.</p>
          ) : (
            !removed && <><button type="button" className="button" disabled={busy} onClick={() => void received()}>Mark received</button><Tip term="mark-received" /></>
          )}
        </div>
      </section>

      <section aria-label="Files">
        <h2>Files</h2>
        <p className="muted">Downloads are not available yet. {warnings > 0 ? `${warnings} warning${warnings === 1 ? '' : 's'} below.` : ''}</p>
        <FileTree files={files} />
      </section>

      {ANALYSIS_STATUSES.includes(response.status) && <AnalysisResults responseId={response.id} status={response.status} summary={response.analysis?.summary} report={response.analysis?.report} />}

      {ANALYSIS_STATUSES.includes(response.status) && response.photometry && <PhotometryResults responseId={response.id} photometry={response.photometry} />}

      <section aria-label="License">
        <h2>License record</h2>
        <LicenseRecord license={response.license} />
      </section>

      <section aria-label="Comments">
        <h2>Comments</h2>
        <Comments responseId={response.id} closed={removed} />
      </section>
    </Stack>
  );
}
