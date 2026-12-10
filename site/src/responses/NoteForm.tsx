// SPDX-License-Identifier: Apache-2.0
// The observer's note (conditions, problems, processing) and external links (e.g. the AAVSO submission).
import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { MAX_LINKS, MAX_NOTE, type ResponseLink } from '../../../shared/responses';
import { ErrorNote, Field, Group, Stack } from '../ui';
import type { ResponseView } from './types';

export default function NoteForm({ response, onSaved }: { response: ResponseView; onSaved(r: ResponseView): void }) {
  const { call } = useAuth();
  const [note, setNote] = useState(response.note ?? '');
  const [links, setLinks] = useState<ResponseLink[]>(response.externalLinks ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const out = await call<{ response: ResponseView }>(`/responses/${encodeURIComponent(response.id)}`, {
        method: 'PUT', body: { note, externalLinks: links.filter((l) => l.url.trim() !== '') },
      });
      onSaved(out.response);
      setSaved(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save.');
    }
    setBusy(false);
  };
  const setLink = (i: number, patch: Partial<ResponseLink>) => setLinks((all) => all.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <Group title="Note and links" actions={<button type="button" className="button" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save note and links'}</button>}>
      <Stack gap={3}>
        <Field id="response-note" label="Note for the researcher" hint="Conditions, problems, processing you did." count={<span className="field-hint">{note.length} / {MAX_NOTE}</span>}>
          <textarea rows={4} value={note} maxLength={MAX_NOTE} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {links.map((l, i) => (
          <Field key={i} id={`link-url-${i}`} label={`Link ${i + 1}`} hint="An https:// address, with an optional label.">
            <span className="cluster gap-2">
              <input type="text" aria-label={`Link ${i + 1} label`} placeholder="Label" value={l.label} maxLength={80} onChange={(e) => setLink(i, { label: e.target.value })} />
              <input type="url" id={`link-url-${i}`} placeholder="https://" value={l.url} onChange={(e) => setLink(i, { url: e.target.value })} />
              <button type="button" className="button button-quiet button-sm" onClick={() => setLinks((all) => all.filter((_, j) => j !== i))}>Remove link {i + 1}</button>
            </span>
          </Field>
        ))}
        {links.length < MAX_LINKS && <button type="button" className="button button-secondary" onClick={() => setLinks((all) => [...all, { label: '', url: '' }])}>Add a link</button>}
        {error && <ErrorNote>{error}</ErrorNote>}
        {saved && <p role="status" className="muted">Saved.</p>}
      </Stack>
    </Group>
  );
}
