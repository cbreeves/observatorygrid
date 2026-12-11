// SPDX-License-Identifier: Apache-2.0
// Start a response from a commitment (docs/design/request-responses.md §1): the night or window, and how to upload.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { MAX_RESPONSES_PER_COMMITMENT, type ResponseMode, type ResponseNight } from '../../../shared/responses';
import { Dialog, ErrorNote, Field, FieldGroup, Stack } from '../ui';
import { windowText } from '../requests/format';
import type { DetailResult } from '../requests/types';
import type { ResponseView } from './types';

export default function NewResponseDialog({ requestId, title, onClose }: { requestId: string; title: string; onClose(): void }) {
  const { call } = useAuth();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<DetailResult | null>(null);
  const [windowIx, setWindowIx] = useState(0);
  const [date, setDate] = useState('');
  const [mode, setMode] = useState<ResponseMode>('frames');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call<DetailResult>(`/requests/${encodeURIComponent(requestId)}`)
      .then(setDetail)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the request.'));
  }, [call, requestId]);

  const time = detail?.request.time;
  const byWindow = time?.mode === 'windows';
  const night: ResponseNight | null = !time ? null : byWindow ? { kind: 'window', index: windowIx } : /^\d{4}-\d{2}-\d{2}$/.test(date) ? { kind: 'date', date } : null;

  const create = async () => {
    if (!night) return;
    setBusy(true);
    setError(null);
    try {
      const out = await call<{ response: ResponseView }>(`/requests/${encodeURIComponent(requestId)}/responses`, { method: 'POST', body: { night, mode } });
      void navigate(`/responses/${encodeURIComponent(out.response.id)}`);
    } catch (e) {
      setBusy(false);
      setError(e instanceof ApiError ? e.message : 'Could not start the response.');
    }
  };

  return (
    <Dialog
      title="New response"
      onClose={onClose}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="button" onClick={() => void create()} disabled={busy || !night}>{busy ? 'Working…' : 'Start response'}</button>
        </>
      }
    >
      <Stack gap={3}>
        <p>A response to “{title}”. You will read and accept the Observation License before you upload anything.</p>
        <p className="muted">You can have up to {MAX_RESPONSES_PER_COMMITMENT} responses to one request (for example, one per night).</p>
        {!detail && !error && <p className="muted">Loading…</p>}
        {time?.mode === 'windows' && (
          <Field id="new-window" label="Window" tip="time-windows" hint="The window this response covers.">
            <select value={windowIx} onChange={(e) => setWindowIx(Number(e.target.value))}>
              {time.windows.map((w, i) => <option key={w.startUtc} value={i}>{windowText(w)}</option>)}
            </select>
          </Field>
        )}
        {time && time.mode !== 'windows' && (
          <Field id="new-night" label="Night" tip="response-night" hint="The UTC date of the evening the night started (YYYY-MM-DD).">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        )}
        <FieldGroup legend="How you upload" id="new-mode" tip="upload-mode">
          <label className="checkbox">
            <input type="radio" name="new-mode" checked={mode === 'zip'} onChange={() => setMode('zip')} />
            <span>One zip file: pack everything into one .zip.</span>
          </label>
          <label className="checkbox">
            <input type="radio" name="new-mode" checked={mode === 'frames'} onChange={() => setMode('frames')} />
            <span>Organized frames: each file in its section (science by target and filter, calibration frames, other).</span>
          </label>
        </FieldGroup>
        {error && <ErrorNote>{error}</ErrorNote>}
      </Stack>
    </Dialog>
  );
}
