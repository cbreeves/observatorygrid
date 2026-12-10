// SPDX-License-Identifier: Apache-2.0
// Inbox tab (docs/design/contact-inbox.md §6): list with filters and paging, message view, reply, and the
// GitHub issue dialog.
import { Fragment, useCallback, useEffect, useId, useRef, useState } from 'react';
import { LIMITS, SETTABLE_STATUSES, STATUSES, TOPICS, TOPIC_IDS, canonicalIssueUrl, type MessageStatus } from '../../../shared/contact';
import { ISSUE_REPOSITORY } from '../config';
import { Dialog, Field, Group, Stack, Toolbar } from '../ui';
import { SafeLink } from './ResearchersTab';
import {
  MAX_URL_LENGTH, announceInbox, findEmails, issueDraft, issueLink, mentions, replySubject,
  type InboxItem, type InboxPage, type IssueDraft, type MessageDetail,
} from './inbox';
import { ErrorNote, GuardedButton, errorText, useAdmin } from './shared';

const when = (iso: string) => new Date(iso).toLocaleString();

/** How long ago, in the largest whole unit. */
export function age(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const units: [number, string][] = [[86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [size, name] of units) if (s >= size) return `${Math.floor(s / size)} ${name}${Math.floor(s / size) === 1 ? '' : 's'} ago`;
  return 'just now';
}

export default function InboxTab() {
  const [openId, setOpenId] = useState<string | null>(null);
  return openId ? <MessageView id={openId} onBack={() => setOpenId(null)} /> : <MessageList onOpen={setOpenId} />;
}

// ------------------------------------------------------------ list

function MessageList({ onOpen }: { onOpen(id: string): void }) {
  const { get } = useAdmin();
  const [status, setStatus] = useState('');
  const [topic, setTopic] = useState('');
  const [items, setItems] = useState<InboxItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [newCount, setNewCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback(
    async (after: string | null) => {
      const mine = ++seq.current;
      setLoading(true);
      const q = new URLSearchParams();
      if (status) q.set('status', status);
      if (topic) q.set('topic', topic);
      if (after) q.set('cursor', after);
      try {
        const page = await get<InboxPage>(`/inbox${q.size ? `?${q}` : ''}`);
        if (mine !== seq.current) return;
        setItems((prev) => (after ? [...prev, ...page.messages] : page.messages));
        setCursor(page.cursor);
        setNewCount(page.newCount);
        setError(null);
      } catch (err) {
        if (mine === seq.current) setError(errorText(err));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [get, status, topic],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <Stack gap={4}>
      <h2>Inbox</h2>
      <Toolbar
        end={
          <button type="button" className="button button-secondary button-sm" onClick={() => void load(null)} disabled={loading}>
            Refresh
          </button>
        }
      >
        <label className="toolbar-field">
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="toolbar-field">
          Topic
          <select value={topic} onChange={(e) => setTopic(e.target.value)}>
            <option value="">All</option>
            {TOPIC_IDS.map((t) => (
              <option key={t} value={t}>{TOPICS[t]}</option>
            ))}
          </select>
        </label>
      </Toolbar>
      <ErrorNote error={error} />
      {newCount !== null && <p className="muted" role="status">{newCount === 1 ? '1 new message' : `${newCount} new messages`}</p>}
      {items.length === 0 && !loading && !error ? (
        <p className="muted">No messages{status || topic ? ' match these filters' : ' yet'}.</p>
      ) : (
        <table className="admin-table">
          <caption>Messages, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Subject</th>
              <th scope="col">Topic</th>
              <th scope="col">From</th>
              <th scope="col">Age</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {items.map((m) => (
              <tr key={m.id} data-status={m.status}>
                <th scope="row">
                  <button type="button" className="button button-quiet button-sm" onClick={() => onOpen(m.id)}>
                    {m.subject}
                  </button>
                  {m.priority && <span className="hint"> priority</span>}
                </th>
                <td>{TOPICS[m.topic]}</td>
                <td>{m.senderKind === 'account' ? 'Account' : 'Anonymous'}</td>
                <td><time dateTime={m.createdAt}>{age(m.createdAt)}</time></td>
                <td>{m.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {loading && <p className="muted">Loading…</p>}
      {cursor && !loading && (
        <div>
          <button type="button" className="button button-secondary" onClick={() => void load(cursor)}>
            Load more
          </button>
        </div>
      )}
    </Stack>
  );
}

// ------------------------------------------------------------ message

function MessageView({ id, onBack }: { id: string; onBack(): void }) {
  const { get, send } = useAdmin();
  const [m, setM] = useState<MessageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);

  const apply = (next: MessageDetail) => {
    setM(next);
    announceInbox();
  };

  useEffect(() => {
    let live = true;
    get<MessageDetail>(`/inbox/${encodeURIComponent(id)}`).then(
      (d) => {
        if (!live) return;
        setM(d);
        announceInbox(); // viewing a new message opens it
      },
      (err) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [get, id]);

  if (!m) {
    return (
      <Stack gap={4}>
        <button type="button" className="button button-secondary" onClick={onBack}>Back to the list</button>
        {error ? <ErrorNote error={error} /> : <p className="muted">Loading…</p>}
      </Stack>
    );
  }

  const setStatus = async (status: MessageStatus) => {
    try {
      apply(await send<MessageDetail>('PUT', `/inbox/${encodeURIComponent(id)}`, { status }));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <Stack gap={4}>
      <div>
        <button type="button" className="button button-secondary" onClick={onBack}>Back to the list</button>
      </div>
      <h2>{m.subject}</h2>
      <ErrorNote error={error} />
      <dl className="admin-dl">
        <dt>Reference</dt>
        <dd>{m.id}</dd>
        <dt>Topic</dt>
        <dd>{TOPICS[m.topic]}{m.priority ? ' (priority)' : ''}</dd>
        <dt>Status</dt>
        <dd>{m.status}</dd>
        <dt>Received</dt>
        <dd>{when(m.createdAt)}</dd>
        <dt>Sender</dt>
        <dd>
          {m.name ? `${m.name} ` : ''}
          <a href={`mailto:${m.email}`}>{m.email}</a>
          {' '}({m.sender.kind === 'account' ? 'signed in' : 'anonymous'})
        </dd>
        {m.expiresAt && (
          <>
            <dt>Deleted on</dt>
            <dd>{when(m.expiresAt)}</dd>
          </>
        )}
        {m.issueUrl && (
          <>
            <dt>GitHub issue</dt>
            <dd><SafeLink href={m.issueUrl} /></dd>
          </>
        )}
      </dl>
      <Group title="Message">
        {/* Plain text only: React escapes it, `preserve` keeps the line breaks. */}
        <p className="preserve">{m.message}</p>
      </Group>
      {m.details && (
        <Group title="Technical details">
          <dl className="admin-dl">
            {Object.entries(m.details).map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </Fragment>
            ))}
          </dl>
        </Group>
      )}
      <Group
        title="Status"
        actions={
          <>
            {SETTABLE_STATUSES.filter((s) => s !== m.status).map((s) => (
              <button key={s} type="button" className="button button-secondary button-sm" onClick={() => void setStatus(s)}>
                {s === 'open' ? (m.status === 'new' ? 'Mark open' : 'Reopen') : s === 'closed' ? 'Close' : 'Mark as spam'}
              </button>
            ))}
          </>
        }
      >
        <p>This message is <strong>{m.status}</strong>.</p>
      </Group>
      <Notes key={m.updatedAt} message={m} onSaved={apply} />
      <Group title="Replies">
        {m.replies.length === 0 && <p className="muted">No replies yet.</p>}
        <ol className="admin-replies">
          {m.replies.map((r) => (
            <li key={r.id}>
              <p className="hint">{when(r.at)}{r.mine ? ' · you' : ''}{r.state === 'sent' ? '' : ` · ${r.state}`}</p>
              <p className="preserve">{r.body}</p>
            </li>
          ))}
        </ol>
      </Group>
      <ReplyComposer message={m} onSent={apply} />
      <Group
        title="GitHub issue"
        actions={
          <button type="button" className="button button-secondary" onClick={() => setIssueOpen(true)}>
            Create GitHub issue…
          </button>
        }
      >
        <p className="hint">Opens a draft you edit first. Issues are public.</p>
      </Group>
      {issueOpen && (
        <IssueDialog
          message={m}
          onClose={() => setIssueOpen(false)}
          onSaved={(next) => {
            apply(next);
            setIssueOpen(false);
          }}
        />
      )}
    </Stack>
  );
}

function Notes({ message, onSaved }: { message: MessageDetail; onSaved(m: MessageDetail): void }) {
  const { send } = useAdmin();
  const [notes, setNotes] = useState(message.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = notes.trim() !== (message.notes ?? '');
  const save = async () => {
    setBusy(true);
    try {
      onSaved(await send<MessageDetail>('PUT', `/inbox/${encodeURIComponent(message.id)}`, { notes: notes.trim() || null }));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Group
      title="Notes"
      actions={
        <button type="button" className="button button-secondary button-sm" disabled={!changed || busy} onClick={() => void save()}>
          Save notes
        </button>
      }
    >
      <Field label="Internal notes (never sent to the sender)" id="inbox-notes" tip="inbox-notes" count={`${notes.length} / ${LIMITS.notes}`}>
        <textarea value={notes} maxLength={LIMITS.notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <ErrorNote error={error} />
    </Group>
  );
}

function ReplyComposer({ message, onSent }: { message: MessageDetail; onSent(m: MessageDetail): void }) {
  const { get, send } = useAdmin();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const text = body.trim();
  const subject = replySubject(message.subject, message.id);
  const spam = message.status === 'spam';

  const submit = async () => {
    setBusy(true);
    setSent(false);
    try {
      await send('POST', `/inbox/${encodeURIComponent(message.id)}/replies`, { body: text });
      setBody('');
      setError(null);
      setSent(true);
      onSent(await get<MessageDetail>(`/inbox/${encodeURIComponent(message.id)}`));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (text && !spam) void submit();
      }}
    >
      <Group
        title="Reply by email"
        actions={
          <GuardedButton type="submit" className="button" reason={spam ? 'Marked as spam: mark it open to reply.' : null} disabled={!text || busy}>
            {busy ? 'Sending…' : 'Send reply'}
          </GuardedButton>
        }
      >
        <Field label="Your reply" id="inbox-reply" tip="inbox-reply" count={`${body.length} / ${LIMITS.reply}`}>
          <textarea value={body} maxLength={LIMITS.reply} onChange={(e) => setBody(e.target.value)} />
        </Field>
        <section aria-label="The email that will be sent" className="review-preview">
          <p className="hint">To: {message.email}</p>
          <p className="hint">Subject: {subject}</p>
          <pre className="review-email">{text || '(your reply)'}</pre>
        </section>
        <ErrorNote error={error} />
        {sent && <p role="status">Reply sent.</p>}
      </Group>
    </form>
  );
}

// ------------------------------------------------------------ GitHub issue

function IssueDialog({ message, onClose, onSaved }: { message: MessageDetail; onClose(): void; onSaved(m: MessageDetail): void }) {
  const { send } = useAdmin();
  const [draft, setDraft] = useState<IssueDraft>(() => issueDraft(message));
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const meterId = useId();
  const warnId = useId();

  const link = issueLink(ISSUE_REPOSITORY, draft);
  const text = `${draft.title}\n${draft.body}`;
  const emails = findEmails(text);
  // The sender's own identity never goes into the link; anything else is the admin's call, with a warning.
  const identity = [
    mentions(text, message.email) && 'email address',
    mentions(text, message.name) && 'name',
    mentions(text, message.sender.sub) && 'account id',
  ].filter((x): x is string => !!x);
  const blocked = identity.length > 0 ? `The sender's ${identity.join(' and ')} is in the draft: remove it before opening GitHub.` : !draft.title.trim() ? 'Add a title.' : null;
  const canonical = pasted.trim() ? canonicalIssueUrl(pasted, ISSUE_REPOSITORY) : undefined;
  const pasteError = pasted.trim() && !canonical ? `Paste the address of the new issue: https://github.com/${ISSUE_REPOSITORY}/issues/<number>.` : null;

  const save = async () => {
    if (!canonical) return;
    setBusy(true);
    try {
      onSaved(await send<MessageDetail>('PUT', `/inbox/${encodeURIComponent(message.id)}/issue`, { url: canonical }));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Create a GitHub issue"
      onClose={onClose}
      dismissible={!busy}
      footer={
        <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>
          Close
        </button>
      }
    >
      <Stack gap={4}>
        <p className="error" role="note">
          <strong>This repository is public.</strong> Everything below, once you open GitHub and submit, is published at github.com/{ISSUE_REPOSITORY}. The sender&rsquo;s name, email and account are not included; check the text before you go on.
        </p>
        <Field label="Title" id="issue-title">
          <input type="text" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        </Field>
        <Field label="Body" id="issue-body" tip="issue-public" hint="Markdown. Edit out anything private.">
          <textarea rows={10} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
        </Field>
        <Field label="Labels" id="issue-labels" hint="Separated by commas.">
          <input type="text" value={draft.labels} onChange={(e) => setDraft({ ...draft, labels: e.target.value })} />
        </Field>
        {emails.length > 0 && (
          <p id={warnId} role="alert" className="error">
            Email addresses in the draft will be public:{' '}
            {emails.map((e, i) => (
              <span key={e}>
                {i > 0 && ', '}
                <mark>{e}</mark>
              </span>
            ))}
            .
          </p>
        )}
        <p id={meterId} className="hint" role="status">
          Link length: {link.length} of {MAX_URL_LENGTH} characters.
          {link.truncated && ' The body is too long for the link: it is cut at the end, with a note saying so.'}
        </p>
        <div className="cluster gap-2">
          {blocked ? (
            <GuardedButton reason={blocked} className="button">Open on GitHub</GuardedButton>
          ) : (
            <a className="button" href={link.url} target="_blank" rel="noopener noreferrer" aria-describedby={meterId}>
              Open on GitHub
            </a>
          )}
        </div>
        <Field label="Address of the issue you created" id="issue-url" tip="issue-url" hint={`After submitting on GitHub, paste the new issue's address here.`} error={pasteError}>
          <input type="url" value={pasted} onChange={(e) => setPasted(e.target.value)} />
        </Field>
        <div>
          <button type="button" className="button" disabled={!canonical || busy} onClick={() => void save()}>
            Save issue address
          </button>
        </div>
        <ErrorNote error={error} />
      </Stack>
    </Dialog>
  );
}
