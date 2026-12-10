// SPDX-License-Identifier: Apache-2.0
// The comment thread of a response (docs/design/request-responses.md §7): plain text, shown as text. Authors may
// delete their own comment within 15 minutes.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { COMMENT_DELETE_WINDOW_MS, MAX_COMMENT } from '../../../shared/responses';
import { both } from '../requests/format';
import { ErrorNote, Field, Group, Stack } from '../ui';
import type { CommentView } from './types';

export default function Comments({ responseId, canPost }: { responseId: string; canPost: boolean }) {
  const { call } = useAuth();
  const [comments, setComments] = useState<CommentView[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/responses/${encodeURIComponent(responseId)}/comments`;

  const load = useCallback(() => {
    call<{ comments: CommentView[] }>(path)
      .then((r) => setComments(r.comments))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load the comments.'));
  }, [call, path]);
  useEffect(load, [load]);

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await call<{ comment: CommentView }>(path, { method: 'POST', body: { text } });
      setComments((c) => [...(c ?? []), out.comment]);
      setText('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not post your comment.');
    }
    setBusy(false);
  };

  const remove = async (c: CommentView) => {
    setError(null);
    try {
      await call(`${path}/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
      setComments((all) => (all ?? []).filter((x) => x.id !== c.id));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not delete the comment.');
    }
  };

  const deletable = (c: CommentView) => c.mine && Date.now() - Date.parse(c.createdAt) <= COMMENT_DELETE_WINDOW_MS;

  return (
    <Group title="Comments" actions={canPost ? <button type="button" className="button" disabled={busy || text.trim() === ''} onClick={() => void post()}>{busy ? 'Posting…' : 'Post comment'}</button> : undefined}>
      <Stack gap={3}>
        {error && <ErrorNote>{error}</ErrorNote>}
        {!comments && !error && <p className="muted">Loading…</p>}
        {comments && comments.length === 0 && <p className="muted">No comments yet.</p>}
        {comments && comments.length > 0 && (
          <ul className="plain-list comment-list">
            {comments.map((c) => (
              <li key={c.id} className="comment">
                <p className="muted">
                  <strong>{c.mine ? 'You' : c.role === 'researcher' ? 'The researcher' : 'The observer'}</strong> · {both(c.createdAt)}
                </p>
                <p className="comment-text">{c.text}</p>
                {deletable(c) && <button type="button" className="button button-quiet button-sm" onClick={() => void remove(c)}>Delete</button>}
              </li>
            ))}
          </ul>
        )}
        {canPost && (
          <Field id="comment-text" label="Your comment" hint="Plain text. Emails about new comments carry a link only." count={<span className="field-hint">{text.length} / {MAX_COMMENT}</span>}>
            <textarea rows={3} value={text} maxLength={MAX_COMMENT} onChange={(e) => setText(e.target.value)} />
          </Field>
        )}
      </Stack>
    </Group>
  );
}
