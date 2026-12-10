// SPDX-License-Identifier: Apache-2.0
// The comment thread of a response (docs/design/request-responses.md §7): plain text only, never HTML. The author may
// delete their own comment within 15 minutes.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { ErrorNote, Field, Stack } from '../ui';
import { instantText } from './format';
import type { CommentView } from './types';

const MAX = 4000;
const DELETE_WINDOW_MS = 15 * 60 * 1000;

export default function ResearcherComments({ responseId, closed }: { responseId: string; closed?: boolean }) {
  const { call } = useAuth();
  const base = `/responses/${encodeURIComponent(responseId)}/comments`;
  const [items, setItems] = useState<CommentView[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await call<{ comments: CommentView[] }>(base)).comments);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the comments.');
    }
  }, [call, base]);
  useEffect(() => { void load(); }, [load]);

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await call<{ comment: CommentView }>(base, { method: 'POST', body: { text: text.trim() } });
      setItems((prev) => [...(prev ?? []), out.comment]);
      setText('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not post the comment.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (c: CommentView) => {
    try {
      await call(`${base}/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
      setItems((prev) => (prev ?? []).filter((x) => x.id !== c.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the comment.');
    }
  };

  return (
    <Stack gap={3}>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!items && !error && <p className="muted">Loading…</p>}
      {items && items.length === 0 && <p className="muted">No comments yet.</p>}
      {items && items.length > 0 && (
        <ul className="comments">
          {items.map((c) => (
            <li key={c.id}>
              <p><strong>{c.mine ? 'You' : c.role === 'observer' ? 'The observer' : 'The researcher'}</strong> <span className="muted">{instantText(c.createdAt)}</span></p>
              {/* Text, never HTML. */}
              <p className="preserve">{c.text}</p>
              {c.mine && Date.now() - Date.parse(c.createdAt) <= DELETE_WINDOW_MS && (
                <button type="button" className="button button-quiet button-sm" onClick={() => void remove(c)}>Delete my comment</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!closed && (
        <>
          <Field label="Add a comment" id="response-comment" count={`${text.length} / ${MAX}`}>
            <textarea value={text} maxLength={MAX} onChange={(e) => setText(e.target.value)} />
          </Field>
          <div className="actions">
            <button type="button" className="button" disabled={busy || text.trim() === ''} onClick={() => void post()}>
              {busy ? 'Posting…' : 'Post comment'}
            </button>
          </div>
        </>
      )}
    </Stack>
  );
}
