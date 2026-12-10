// SPDX-License-Identifier: Apache-2.0
// The license step (docs/design/request-responses.md §1, §9.1): the full text, the grantees, the credit policy, the
// file-header warning (decision 3) and the analysis credit line (frame-analysis.md §7). Accepting records the
// version; nothing can be uploaded before it.
import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense';
import { CheckField, ErrorNote, Group, Stack, Tip } from '../ui';
import type { DetailResult } from '../requests/types';
import type { ResponseView } from './types';

const CREDIT = { 'co-authorship': 'co-authorship', acknowledgement: 'an acknowledgement', none: 'no credit' } as const;

/** Shown with the license and again in the archive (frame-analysis.md §7). */
export const ANALYSIS_CREDIT =
  'Your submission will be analyzed with ASTAP (Han Kleijn, hnsky.org) using star data from ESA/Gaia/DPAC (Gaia DR3); files are converted with Siril (siril.org) and FFmpeg (ffmpeg.org) where needed.';

export default function LicenseStep({ response, onAccepted, onStale }: { response: ResponseView; onAccepted(r: ResponseView): void; onStale(): void }) {
  const { call } = useAuth();
  const [detail, setDetail] = useState<DetailResult | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call<DetailResult>(`/requests/${encodeURIComponent(response.requestId)}`).then(setDetail).catch(() => undefined);
  }, [call, response.requestId]);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await call<{ response: ResponseView }>(`/responses/${encodeURIComponent(response.id)}/license`, {
        method: 'POST', body: { version: OBSERVATION_LICENSE.version },
      });
      onAccepted(out.response);
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.code === 'license_version') {
        setError(`${e.message} Reload this page to read the current version.`);
        onStale();
      } else setError(e instanceof ApiError ? e.message : 'Could not record your acceptance.');
    }
  };

  return (
    <Group
      title="Observation License"
      actions={<button type="button" className="button" disabled={!agreed || busy} onClick={() => void accept()}>{busy ? 'Working…' : 'Accept and continue'}</button>}
    >
      <Stack gap={3}>
        <p className="notice" role="note">
          <strong>File headers may contain your exact location and your name.</strong> <Tip term="file-headers" /> Astronomical files often record the observing
          site’s coordinates and the observer’s name. ObservatoryGrid doesn’t change your files, and the researcher will be able to
          see what your headers say. If you don’t want that, remove those values before uploading. We warn you about files that have them.
        </p>
        <p>
          <strong>Who gets the license:</strong> the researcher who published “{detail?.request.title ?? 'this request'}”
          {detail ? <> ({detail.researcher})</> : null} and the institution named on their approved application (shown on your response once you accept).
          {' '}<strong>Credit:</strong> {detail ? <>{CREDIT[detail.request.credit.kind]}{detail.request.credit.detail ? ` (${detail.request.credit.detail})` : ''}</> : 'as the request states'}.
        </p>
        <div className="license-text" role="region" aria-label="Observation License text" tabIndex={0}>
          {OBSERVATION_LICENSE.text.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
        </div>
        <p className="muted"><Tip term="observation-license" /> Version {OBSERVATION_LICENSE.version}, in effect from {OBSERVATION_LICENSE.effective}. After you submit, the license can’t be withdrawn.</p>
        <p className="muted">{ANALYSIS_CREDIT}</p>
        <CheckField label="I have read the Observation License and accept it for the files I upload in this response.">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        </CheckField>
        {error && <ErrorNote>{error}</ErrorNote>}
      </Stack>
    </Group>
  );
}
