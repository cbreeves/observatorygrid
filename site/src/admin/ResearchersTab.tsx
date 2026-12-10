// SPDX-License-Identifier: Apache-2.0
// Researchers tab (docs/design/researcher-applications.md §8): queue, detail, decide.
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { ApiError } from '../auth/api';
import { useAuth } from '../auth/AuthContext';
import { INSTITUTION_KINDS, OBSERVATION_KINDS, POSITIONS, RESEARCH_AREAS, type ApplicationForm } from '../../../shared/researcher-application';
import { CheckField, Field, FieldGroup, Group, Stack, Tip, Toolbar } from '../ui';
import { announceDecision } from '../components/PendingCount';
import {
  DEFAULT_DAYS,
  PREVIEW_DELAY_MS,
  dateText,
  isObserverField,
  storedTermsText,
  termsText,
  waiting,
  type Detail,
  type EmailPreview,
  type QueuePage,
  type ResubmissionChoice,
  type Status,
  type Summary,
} from './researchers';
import { ErrorNote, GuardedButton, errorText, useConfirm } from './shared';

const STATUSES: Status[] = ['pending', 'rejected', 'approved', 'withdrawn'];

const lookup = (table: Record<string, string>, key: string | null | undefined) => (key ? (table[key] ?? key) : '');

/** A link that opens safely in a new tab; anything but an https URL is shown as plain text. */
export function SafeLink({ href, children }: { href: string; children?: ReactNode }) {
  if (!/^https:\/\//i.test(href)) return <span>{children ?? href}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children ?? href}
    </a>
  );
}

// ------------------------------------------------------------ answers

interface Row {
  field: keyof ApplicationForm;
  label: string;
  group: string;
  render(form: ApplicationForm): ReactNode;
}

const text = (v: string | undefined) => v || null;
const ROWS: Row[] = [
  { group: 'About your institution', field: 'institution', label: 'Institution or organisation', render: (f) => text(f.institution) },
  { group: 'About your institution', field: 'institutionKind', label: 'Kind', render: (f) => lookup(INSTITUTION_KINDS, f.institutionKind) },
  { group: 'About your institution', field: 'country', label: 'Country', render: (f) => f.country },
  { group: 'About your institution', field: 'department', label: 'Department, group or project', render: (f) => text(f.department) },
  { group: 'About your institution', field: 'institutionWebsite', label: 'Institution website', render: (f) => (f.institutionWebsite ? <SafeLink href={f.institutionWebsite} /> : null) },
  { group: 'About you', field: 'position', label: 'Position', render: (f) => lookup(POSITIONS, f.position) },
  { group: 'About you', field: 'title', label: 'Title', render: (f) => text(f.title) },
  {
    group: 'About you',
    field: 'orcid',
    label: 'ORCID iD',
    render: (f) => (f.orcid ? <SafeLink href={`https://orcid.org/${encodeURIComponent(f.orcid)}`}>{f.orcid}</SafeLink> : null),
  },
  { group: 'About you', field: 'supervisor', label: 'Supervisor or PI', render: (f) => text(f.supervisor) },
  {
    group: 'About you',
    field: 'links',
    label: 'Links to your work',
    render: (f) =>
      f.links?.length ? (
        <ul>
          {f.links.map((l) => (
            <li key={l}>
              <SafeLink href={l} />
            </li>
          ))}
        </ul>
      ) : null,
  },
  { group: 'Your research', field: 'researchAreas', label: 'Research areas', render: (f) => (f.researchAreas ?? []).map((a) => lookup(RESEARCH_AREAS, a)).join(', ') || null },
  { group: 'Your research', field: 'nearTermGoals', label: 'Near-term goals', render: (f) => <span className="preserve">{f.nearTermGoals}</span> },
  { group: 'Your research', field: 'longTermGoals', label: 'Long-term goals', render: (f) => <span className="preserve">{f.longTermGoals}</span> },
  { group: 'Your research', field: 'observationKinds', label: 'Observations expected', render: (f) => (f.observationKinds ?? []).map((a) => lookup(OBSERVATION_KINDS, a)).join(', ') || null },
  { group: 'Your research', field: 'notesForReviewers', label: 'Anything else reviewers should know', render: (f) => <span className="preserve">{f.notesForReviewers}</span> },
];

function Answers({ form, changed = [] }: { form: ApplicationForm; changed?: string[] }) {
  const groups = [...new Set(ROWS.map((r) => r.group))];
  return (
    <Stack gap={5} className="review-answers">
      {groups.map((g) => (
        <Group key={g} title={g}>
          <dl className="admin-dl">
            {ROWS.filter((r) => r.group === g).map((r) => {
              const value = r.render(form);
              const isChanged = changed.includes(r.field);
              if (value === null && !isChanged) return null;
              return (
                <div key={r.field} className={isChanged ? 'changed' : undefined} data-changed={isChanged || undefined}>
                  <dt>
                    {r.label} <span className="hint">{isObserverField(r.field) ? '👁 shown to observers' : 'reviewers only'}</span>
                    {isChanged && <strong> (changed since the rejection)</strong>}
                  </dt>
                  <dd>{value ?? <span className="muted">(removed)</span>}</dd>
                </div>
              );
            })}
          </dl>
        </Group>
      ))}
    </Stack>
  );
}

// ------------------------------------------------------------ history

function Decisions({ app }: { app: Summary }) {
  if (app.decisions.length === 0) return null;
  return (
    <ul>
      {app.decisions.map((d) => (
        <li key={d.at + d.decision}>
          <strong>{d.decision}</strong> on {d.at.slice(0, 10)}
          {d.version ? ` (version ${d.version})` : ''}
          {d.mine ? ' by you' : ''}
          {d.resubmission && <> — {storedTermsText(d.resubmission)}</>}
          {d.message && <p>Message to the applicant: “{d.message}”</p>}
          {d.note && <p>Internal note: “{d.note}”</p>}
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------ deciding

type Choice = 'approve' | 'reject';

/** "In the role admin, which excludes researcher" (docs/design/equipment.md §2). */
const excludedRolesText = (roles: string[]) =>
  `In ${roles.length === 1 ? 'the role' : 'the roles'} ${roles.join(', ')}, which ${roles.length === 1 ? 'excludes' : 'exclude'} the researcher permission`;

/**
 * The email the drafted decision would send, rendered by the API (researcher-email.ts), so the site keeps
 * no copy of its wording. Asked for PREVIEW_DELAY_MS after the last change to the draft; a reply to an
 * older draft is dropped.
 */
function useEmailPreview(id: string, draft: Record<string, unknown>, send: (method: string, path: string, body: unknown) => Promise<unknown>) {
  const [preview, setPreview] = useState<EmailPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(draft);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      send('POST', `/researcher-applications/${encodeURIComponent(id)}/email-preview`, JSON.parse(key))
        .then((p) => {
          if (!current) return;
          setPreview(p as EmailPreview);
          setError(null);
        })
        .catch((err: unknown) => {
          if (current) setError(errorText(err));
        });
    }, PREVIEW_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, key, send]);
  return { preview, error };
}

function DecisionPanel({ detail, onDone, onConflict, send }: {
  detail: Detail;
  onDone(): void;
  onConflict(message: string): void;
  send(method: string, path: string, body: unknown): Promise<unknown>;
}) {
  const app = detail.application;
  const who = detail.applicant.name || 'The applicant';
  const [choice, setChoice] = useState<Choice>('approve');
  const [resub, setResub] = useState<ResubmissionChoice>('edit');
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [message, setMessage] = useState('');
  const [note, setNote] = useState('');
  const { ask, dialog } = useConfirm();
  const daysOk = Number.isInteger(days) && days >= 1 && days <= 365;
  const invalid = choice === 'reject' && resub === 'after_days' && !daysOk;
  // The API refuses (409 `excluded`) to approve someone in a role that excludes researcher.
  const excludedBy = detail.account?.researcherExcludedBy ?? [];
  const excluded = choice === 'approve' && excludedBy.length > 0;
  const excludedId = useId();
  const now = Date.now();

  /** Runs a request; a 409 reloads the application and says why instead of failing the dialog. */
  const run = (method: string, body: Record<string, unknown>, path = `/researcher-applications/${encodeURIComponent(app.id)}/decision`) => async () => {
    try {
      await send(method, path, body);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onConflict(err.message);
        return;
      }
      throw err;
    }
    onDone();
  };

  const terms = (c: ResubmissionChoice) => (c === 'after_days' ? { resubmission: c, days } : { resubmission: c });

  const review = () => {
    const n = note.trim();
    if (choice === 'approve') {
      ask({
        title: 'Approve this application?',
        effects: [`${who} will become a researcher.`, 'They are told by email.'],
        confirmLabel: 'Approve',
        run: run('POST', { decision: 'approve', version: app.version, ...(n ? { note: n } : {}) }),
      });
      return;
    }
    const m = message.trim();
    ask({
      title: 'Reject this application?',
      effects: [`${who} will not become a researcher.`, `${who} ${termsText(resub, days, now)}.`, m ? 'Your message goes in the email to them.' : 'They get no message from you.'],
      confirmLabel: 'Reject',
      run: run('POST', { decision: 'reject', ...terms(resub), ...(m ? { message: m } : {}), ...(n ? { note: n } : {}), version: app.version }),
    });
  };

  // While the days field is out of range the preview uses the default; the button is disabled anyway.
  const draft =
    choice === 'approve'
      ? { decision: 'approve' }
      : {
          decision: 'reject',
          resubmission: resub,
          ...(resub === 'after_days' ? { days: daysOk ? days : DEFAULT_DAYS } : {}),
          ...(message.trim() ? { message } : {}),
        };
  const { preview: email, error: previewError } = useEmailPreview(app.id, draft, send);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid && !excluded) review();
      }}
    >
      <Group
        title="Decide"
        actions={
          <>
            <button type="submit" className="button" disabled={invalid || excluded} aria-describedby={excluded ? excludedId : undefined}>
              {choice === 'approve' ? 'Approve…' : 'Reject…'}
            </button>
            {excluded && (
              <span id={excludedId} className="hint">
                {excludedRolesText(excludedBy)}: approving would grant nothing usable. Remove them from {excludedBy.length === 1 ? 'that role' : 'those roles'} first, or reject.
              </span>
            )}
          </>
        }
      >
        <FieldGroup legend="Decision" id="decision">
          <CheckField label="Approve">
            <input type="radio" name="decision" checked={choice === 'approve'} onChange={() => setChoice('approve')} />
          </CheckField>
          <CheckField label="Reject">
            <input type="radio" name="decision" checked={choice === 'reject'} onChange={() => setChoice('reject')} />
          </CheckField>
        </FieldGroup>
        {choice === 'reject' && (
          <>
            <TermsFields resub={resub} setResub={setResub} days={days} setDays={setDays} />
            <Field label="Message to the applicant (optional, shown on their page and in the email)" tip="applicant-message" id="decision-message">
              <textarea value={message} maxLength={2000} onChange={(e) => setMessage(e.target.value)} />
            </Field>
          </>
        )}
        <Field label="Internal note (optional, never shown to the applicant)" tip="internal-note" id="decision-note">
          <textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <details className="review-preview">
          <summary>Preview of the email to the applicant</summary>
          {previewError ? (
            <ErrorNote error={previewError} />
          ) : email ? (
            <>
              <p className="hint">Subject: {email.subject}</p>
              <pre className="review-email">{email.text}</pre>
            </>
          ) : (
            <p className="muted">Loading the preview…</p>
          )}
        </details>
      </Group>
      {dialog}
    </form>
  );
}

function TermsFields({ resub, setResub, days, setDays }: { resub: ResubmissionChoice; setResub(c: ResubmissionChoice): void; days: number; setDays(n: number): void }) {
  return (
    <FieldGroup legend="What the applicant may do next" tip="resubmission" id="terms">
      <CheckField label="May edit and resubmit">
        <input type="radio" name="resub" checked={resub === 'edit'} onChange={() => setResub('edit')} />
      </CheckField>
      <CheckField
        label={
          <>
            May submit a new application after{' '}
            <input type="number" aria-label="Days" min={1} max={365} value={Number.isNaN(days) ? '' : days} disabled={resub !== 'after_days'} onChange={(e) => setDays(e.target.valueAsNumber)} className="control review-days" /> days
          </>
        }
      >
        <input type="radio" name="resub" checked={resub === 'after_days'} onChange={() => setResub('after_days')} />
      </CheckField>
      <CheckField label="Banned from resubmission">
        <input type="radio" name="resub" checked={resub === 'banned'} onChange={() => setResub('banned')} />
      </CheckField>
    </FieldGroup>
  );
}

function ChangeTerms({ detail, onDone, onConflict, send }: { detail: Detail; onDone(): void; onConflict(m: string): void; send(method: string, path: string, body: unknown): Promise<unknown> }) {
  const app = detail.application;
  const who = detail.applicant.name || 'The applicant';
  const [open, setOpen] = useState(false);
  const [resub, setResub] = useState<ResubmissionChoice>('edit');
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [note, setNote] = useState('');
  const { ask, dialog } = useConfirm();
  const daysOk = Number.isInteger(days) && days >= 1 && days <= 365;

  if (!open) {
    return (
      <Group
        actions={
          <button type="button" className="button button-secondary" onClick={() => setOpen(true)}>Change resubmission terms</button>
        }
      >
        <p>Current terms: {storedTermsText(app.resubmission)}.</p>
      </Group>
    );
  }
  const apply = () => {
    const n = note.trim();
    const body = { ...(resub === 'after_days' ? { resubmission: resub, days } : { resubmission: resub }), ...(n ? { note: n } : {}) };
    ask({
      title: 'Change resubmission terms?',
      effects: [`${who} ${termsText(resub, days, Date.now())}.`],
      confirmLabel: 'Change terms',
      run: async () => {
        try {
          await send('PUT', `/researcher-applications/${encodeURIComponent(app.id)}/resubmission`, body);
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            onConflict(err.message);
            return;
          }
          throw err;
        }
        setOpen(false);
        onDone();
      },
    });
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (daysOk || resub !== 'after_days') apply();
      }}
    >
      <Group
        title="Change resubmission terms"
        actions={
          <>
            <button type="submit" className="button" disabled={!daysOk && resub === 'after_days'}>Change terms…</button>
            <button type="button" className="button button-secondary" onClick={() => setOpen(false)}>Cancel</button>
          </>
        }
      >
        <TermsFields resub={resub} setResub={setResub} days={days} setDays={setDays} />
        <Field label="Internal note (optional)" id="terms-note">
          <textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </Group>
      {dialog}
    </form>
  );
}

// ------------------------------------------------------------ detail

function DetailView({ id, onChanged }: { id: string; onChanged(): void }) {
  const { call } = useAuth();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDetail(await call<Detail>(`/researcher-applications/${encodeURIComponent(id)}`));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, [call, id]);
  useEffect(() => {
    setDetail(null);
    setNotice(null);
    void load();
  }, [load]);

  const send = useCallback((method: string, path: string, body: unknown) => call(path, { method, body }), [call]);
  const changed = () => {
    setNotice(null);
    void load();
    onChanged();
    announceDecision();
  };
  const conflict = (message: string) => {
    setNotice(`${message} The application has been reloaded.`);
    void load();
    onChanged();
    announceDecision();
  };

  if (!detail) return error ? <ErrorNote error={error} /> : <p className="muted">Loading…</p>;
  const app = detail.application;
  const sinceRejection = detail.changedSinceLastRejection;
  const account = detail.account;

  return (
    <Stack gap={5} className="review-detail">
      <ErrorNote error={error} />
      {notice && <p className="info" role="status">{notice}</p>}
      <header className="admin-user-head">
        <h3>{detail.applicant.name || 'Applicant'}</h3>
        <p>
          Status: <strong>{app.status}</strong>, version {app.version}, submitted {app.submittedAt.slice(0, 10)}
          {app.status === 'rejected' && <>; {storedTermsText(app.resubmission)}</>}
        </p>
      </header>

      <Group title="Account">
        {account ? (
          <ul>
            <li>Account age: {account.ageDays ?? '?'} days</li>
            <li>Email {account.emailVerified ? 'verified' : 'not verified'}</li>
            <li>MFA {account.mfaEnabled ? 'on' : 'off'}</li>
            <li>Sign-in method: {account.signInMethod}</li>
            {account.isResearcher && <li>Already has the researcher role</li>}
            {(account.researcherExcludedBy?.length ?? 0) > 0 && <li>{excludedRolesText(account.researcherExcludedBy!)}</li>}
          </ul>
        ) : (
          <p className="muted">The account no longer exists.</p>
        )}
        <p>
          Researcher Privacy Notice accepted: version <code>{app.noticeVersion}</code> on {app.noticeAcceptedAt.slice(0, 10)}.
        </p>
      </Group>

      <Stack gap={3}>
        <h3>Answers</h3>
        {sinceRejection && (
          <p className="info">
            {sinceRejection.fields.length === 0
              ? `Nothing changed since version ${sinceRejection.rejectedVersion}, which was rejected.`
              : `Changed since version ${sinceRejection.rejectedVersion}, which was rejected: highlighted below.`}
          </p>
        )}
        <Answers form={app.form} changed={sinceRejection?.fields ?? []} />
      </Stack>

      {detail.versions.length > 1 && (
        <Group title="Version history">
          <ul>
            {[...detail.versions].reverse().map((v) => (
              <li key={v.version}>
                <details>
                  <summary>
                    Version {v.version}{v.current ? ' (current)' : ''}, submitted {v.submittedAt.slice(0, 10)}, notice {v.noticeVersion}
                  </summary>
                  <Answers form={v.form} />
                </details>
              </li>
            ))}
          </ul>
        </Group>
      )}

      <Group title="Decisions on this application">
        {app.decisions.length === 0 ? <p className="muted">None yet.</p> : <Decisions app={app} />}
      </Group>

      {detail.otherApplications.length > 0 && (
        <Group title="Earlier applications">
          <ul>
            {detail.otherApplications.map((o) => (
              <li key={o.id}>
                <details>
                  <summary>{o.status}, submitted {o.submittedAt.slice(0, 10)}</summary>
                  <Decisions app={o} />
                  <Answers form={o.form} />
                </details>
              </li>
            ))}
          </ul>
        </Group>
      )}

      {app.mine ? (
        <p className="muted">This is your own application, so someone else has to decide it.</p>
      ) : app.status === 'pending' ? (
        <DecisionPanel detail={detail} send={send} onDone={changed} onConflict={conflict} />
      ) : app.status === 'rejected' ? (
        <ChangeTerms detail={detail} send={send} onDone={changed} onConflict={conflict} />
      ) : null}
    </Stack>
  );
}

// ------------------------------------------------------------ queue

export default function ResearchersTab() {
  const { call } = useAuth();
  const [status, setStatus] = useState<Status | ''>('pending');
  const [pages, setPages] = useState<QueuePage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const now = Date.now();

  const fetchPage = useCallback(
    async (cursor?: string) => {
      const q = new URLSearchParams();
      if (status) q.set('status', status);
      if (cursor) q.set('cursor', cursor);
      return call<QueuePage>(`/researcher-applications${q.size ? `?${q}` : ''}`);
    },
    [call, status],
  );
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setPages([await fetchPage()]);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
    setLoading(false);
  }, [fetchPage]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const more = async (cursor: string) => {
    try {
      const page = await fetchPage(cursor);
      setPages((p) => [...p, page]);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const items = pages.flatMap((p) => p.applications);
  const last = pages[pages.length - 1];

  if (selected) {
    return (
      <Stack gap={5}>
        <Toolbar>
          <button type="button" className="button button-secondary" onClick={() => setSelected(null)}>← Back to the queue</button>
        </Toolbar>
        <DetailView id={selected} onChanged={() => void reload()} />
      </Stack>
    );
  }

  return (
    <Stack gap={5}>
      <Toolbar>
        <label className="toolbar-field">
          Status
          <select className="control" value={status} onChange={(e) => setStatus(e.target.value as Status | '')}>
            <option value="">All (pending first)</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
      </Toolbar>
      <ErrorNote error={error} />
      {loading && items.length === 0 ? (
        <p className="muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="muted">No applications{status ? ` with status ${status}` : ''}.</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <caption>Researcher applications, oldest first</caption>
            <thead>
              <tr><th>Name</th><th>Institution</th><th>Position</th><th>Status</th><th>Waiting <Tip term="review-waiting" /></th><th><span className="visually-hidden">Open</span></th></tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id}>
                  <td>{a.name ?? '—'}{a.mine ? ' (you)' : ''}</td>
                  <td>{a.institution ?? lookup(INSTITUTION_KINDS, a.institutionKind) ?? '—'}</td>
                  <td>{lookup(POSITIONS, a.position)}</td>
                  <td>{a.status}</td>
                  <td>{a.status === 'pending' ? waiting(a.submittedAt, now) : dateText(Date.parse(a.submittedAt))}</td>
                  <td><GuardedButton onClick={() => setSelected(a.id)}>Review<span className="visually-hidden"> {a.name ?? 'application'}</span></GuardedButton></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {last?.cursor && (
        <Toolbar>
          <button type="button" className="button button-secondary" onClick={() => void more(last.cursor!)}>Load more</button>
        </Toolbar>
      )}
    </Stack>
  );
}
