// SPDX-License-Identifier: Apache-2.0
// Review before submitting (docs/design/request-responses.md §1, §4, §6): totals against the quotas, the inspection
// warnings per file, the blocking items, and Submit with its irrevocability confirmation.
import { useRef, useState } from 'react';
import { MAX_FILES_PER_RESPONSE, OBSERVER_QUOTA_BYTES, RESPONSE_QUOTA_BYTES, canRecheck } from '../../../shared/responses';
import { Dialog, ErrorNote, Group, Stack, Tip } from '../ui';
import { formatBytes } from './format';
import type { FileView, ResponseView } from './types';

/** `recheck`: the files can still be checked again (before submit), so the note points to the action. */
export function Warnings({ files, recheck = false }: { files: FileView[]; recheck?: boolean }) {
  const flagged = files.filter((f) => f.warnings.length > 0);
  const now = Date.now();
  const unchecked = files.filter((f) => !f.inspection);
  // A check that didn't finish (§6): the observer's file list offers "Check again".
  const stuck = unchecked.filter((f) => canRecheck(f, now));
  const checking = unchecked.length - stuck.length;
  return (
    <Stack gap={2}>
      {checking > 0 && <p className="muted">{checking} file{checking === 1 ? ' is' : 's are'} still being checked. Warnings appear here when that finishes.</p>}
      {stuck.length > 0 && <p className="muted">{stuck.length} file{stuck.length === 1 ? '' : 's'} couldn’t be checked.{recheck ? ` Use Check again beside ${stuck.length === 1 ? 'it' : 'them'} in your files.` : ''}</p>}
      {flagged.length === 0 && unchecked.length === 0 && <p>No warnings: every file matches what you said it is.</p>}
      {flagged.length > 0 && (
        <ul className="plain-list" aria-label="Warnings by file">
          {flagged.map((f) => (
            <li key={f.id}>
              <strong>{f.name}</strong> <span className="muted">({f.category}{f.group ? ` · ${f.group}` : ''})</span>
              <ul>
                {f.warnings.map((w) => (
                  <li key={w.code} className={w.blocking ? 'error' : undefined} data-blocking={w.blocking || undefined}>
                    {w.blocking && <strong>Blocks submitting: </strong>}{w.message}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Stack>
  );
}

export default function Review({ response, observerUsedBytes, files, blockers, busyUploads, onSubmit }: {
  response: ResponseView;
  /** What the observer has stored or reserved in all their responses (undefined: not known). */
  observerUsedBytes?: number;
  files: FileView[];
  /** Why submitting is refused now (from the API), without the "uploads in progress" case. */
  blockers: string[];
  busyUploads: boolean;
  onSubmit(): Promise<string | null>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const reasons = [...(busyUploads ? ['Wait for the uploads in progress to finish, or cancel them.'] : []), ...blockers];
  const blocked = reasons.length > 0;

  const go = async () => {
    setBusy(true);
    const problem = await onSubmit();
    setBusy(false);
    if (problem) { setError(problem); setConfirming(false); }
  };

  return (
    <Group title="Review and submit" actions={<button type="button" className="button" disabled={blocked} onClick={() => setConfirming(true)}>Submit response…</button>}>
      <Stack gap={3}>
        <p>
          {response.fileCount} of {MAX_FILES_PER_RESPONSE.toLocaleString('en-US')} files, {formatBytes(response.bytes)} of {formatBytes(RESPONSE_QUOTA_BYTES)} for this response
          (and {observerUsedBytes === undefined ? '' : `${formatBytes(observerUsedBytes)} of `}{formatBytes(OBSERVER_QUOTA_BYTES)} in all your responses). <Tip term="quota" />
        </p>
        <Warnings files={files} recheck />
        {blocked && (
          <div role="group" aria-label="Why you can't submit yet">
            <p><strong>You can’t submit yet:</strong></p>
            <ul>{reasons.map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
      </Stack>
      {confirming && (
        <Dialog
          title="Submit this response?"
          onClose={() => setConfirming(false)}
          dismissible={!busy}
          initialFocus={cancel}
          footer={
            <>
              <button ref={cancel} type="button" className="button button-secondary" onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
              <button type="button" className="button button-danger" onClick={() => void go()} disabled={busy}>{busy ? 'Submitting…' : 'Submit and license'}</button>
            </>
          }
        >
          <Stack gap={2}>
            <p>Submitting <strong>makes the Observation License irrevocable</strong>: you can’t withdraw it, and your files are frozen. You can’t add or delete files afterwards.</p>
            <p>The researcher will be able to see your files’ details, including anything the headers say about your location or name.</p>
          </Stack>
        </Dialog>
      )}
    </Group>
  );
}
