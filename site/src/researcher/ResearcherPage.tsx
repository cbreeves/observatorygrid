// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { ApiError } from '../auth/api';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import ApplicationForm from './ApplicationForm';
import ObserverPreview from './ObserverPreview';
import { draftFrom, emptyDraft, type Draft } from './formState';
import { INSTITUTION_KINDS, POSITIONS, RESEARCH_AREAS, type FieldErrors } from './rules';
import { countryName } from './countries';
import type { ApplicationResponse, ApplicationView } from './types';

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' });
const when = (iso: string) => dateFormat.format(new Date(iso));

export const NOTICE_CHANGED = 'The Researcher Privacy Notice has changed; please review it';

/** Does the draft differ from what was loaded (or from a blank form)? */
const isDirty = (draft: Draft, base: Draft) => JSON.stringify(draft) !== JSON.stringify(base);

/** Warns before the page is left with unsaved input: closing or reloading the tab, and following in-app links. */
function useLeaveWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!a || a.getAttribute('target') === '_blank' || e.defaultPrevented) return;
      const href = a.getAttribute('href') ?? '';
      if (!href.startsWith('/') && !href.startsWith('#')) return;
      if (href.startsWith('#')) return;
      if (!window.confirm('You have unsaved answers. Leave this page and lose them?')) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);
}

function ReadOnlyCopy({ form }: { form: ApplicationView['form'] }) {
  const rows: [string, string][] = [
    ['Institution or organisation', form.institution ?? ''],
    ['Kind of institution', INSTITUTION_KINDS[form.institutionKind]],
    ['Country', countryName(form.country)],
    ['Department, group or project', form.department ?? ''],
    ['Institution website', form.institutionWebsite ?? ''],
    ['Position', POSITIONS[form.position]],
    ['Title', form.title ?? ''],
    ['ORCID iD', form.orcid ?? ''],
    ['Supervisor or PI (reviewers only)', form.supervisor ?? ''],
    ['Links to your work', form.links.join(', ')],
    ['Research areas', form.researchAreas.map((a) => RESEARCH_AREAS[a]).join(', ')],
    ['Near-term goals', form.nearTermGoals],
    ['Long-term goals', form.longTermGoals],
    ['Anything else for reviewers (reviewers only)', form.notesForReviewers ?? ''],
  ];
  return (
    <dl className="readonly-copy" aria-label="Your application">
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd className="preserve">{v}</dd></div>
      ))}
    </dl>
  );
}

export default function ResearcherPage() {
  usePageTitle('Researcher status');
  const { status, call } = useAuth();
  const [data, setData] = useState<ApplicationResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The draft lives here, in memory only. Nothing is written to browser storage.
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [base, setBase] = useState<Draft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  const load = (): Promise<void> =>
    call<ApplicationResponse>('/researcher/application').then(
      (r) => {
        setData(r);
        setLoadError(null);
        // Prefill the editable form from the rejected application; otherwise keep any typed input.
        if (r.current?.status === 'rejected' && r.next.canEdit) {
          const d = draftFrom(r.current.form);
          setBase(d);
          setDraft((cur) => (isDirty(cur, emptyDraft()) ? cur : d));
        }
      },
      (err) => setLoadError(err instanceof ApiError ? err.message : 'Could not load your application. Please try again.'),
    );

  useEffect(() => {
    if (status === 'signedIn') void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const dirty = isDirty(draft, base);
  useLeaveWarning(dirty);

  if (status === 'signedOut') return <Navigate to="/signin" replace />;
  if (loadError) {
    return (
      <div className="page researcher-page">
        <h1>Researcher status</h1>
        <p className="error" role="alert">{loadError}</p>
        <button className="button" type="button" onClick={() => void load()}>Try again</button>
      </div>
    );
  }
  if (!data) return <div className="page"><p>Loading…</p></div>;

  const { current, next, applicant } = data;

  async function send(method: 'POST' | 'PUT', accepted: { noticeVersion: string; confirmAccurate: true }) {
    setBusy(true);
    setError(null);
    setServerErrors({});
    try {
      await call('/researcher/application', {
        method,
        body: {
          ...draft,
          links: draft.links.filter((l) => l.trim()),
          ...accepted,
        },
      });
      setDraft(emptyDraft());
      setBase(emptyDraft());
      await load();
    } catch (err) {
      // The form and every answer stay as typed.
      if (err instanceof ApiError && err.status === 409 && err.code === 'notice_changed') {
        setError(NOTICE_CHANGED);
      } else if (err instanceof ApiError && err.code === 'invalid_application' && err.body.fields && typeof err.body.fields === 'object') {
        setServerErrors(err.body.fields as FieldErrors);
        setError('Some answers need attention.');
      } else {
        setError(err instanceof ApiError ? err.message : 'Could not send your application. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    setBusy(true);
    setError(null);
    try {
      await call('/researcher/application/withdraw', { method: 'POST' });
      setConfirmWithdraw(false);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not withdraw. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const form = (label: string, method: 'POST' | 'PUT') => (
    <ApplicationForm
      name={applicant.name} email={applicant.email} draft={draft} onChange={setDraft}
      submitLabel={label} busy={busy} serverErrors={serverErrors} error={error}
      onSubmit={(accepted) => void send(method, accepted)}
    />
  );

  const message = current?.status === 'rejected' && current.message && (
    <section className="panel reviewer-message" aria-label="Message from the reviewer">
      <h2>Message from the reviewer</h2>
      <p className="preserve">{current.message}</p>
    </section>
  );

  let body;
  if (next.isResearcher) {
    body = (
      <section className="panel" aria-labelledby="approved-h">
        <h2 id="approved-h">You're an approved researcher</h2>
        {current?.status === 'approved' ? (
          <>
            <p>
              When you publish a request, observers matched to it by their equipment profiles can see the details
              below in a pop-up on that request, and only then. There is no directory of researchers. Your account
              email is not shown.
            </p>
            <ObserverPreview form={current.form} name={applicant.name} />
          </>
        ) : (
          <p>Your account has researcher status.</p>
        )}
      </section>
    );
  } else if (current?.status === 'pending') {
    body = (
      <section className="panel" aria-labelledby="pending-h">
        <h2 id="pending-h">Application pending</h2>
        <p>Submitted on {when(current.submittedAt)}; we'll email you when it has been reviewed.</p>
        <ReadOnlyCopy form={current.form} />
        {error && <p className="error" role="alert">{error}</p>}
        {next.canWithdraw && !confirmWithdraw && (
          <button className="button button-quiet" type="button" onClick={() => setConfirmWithdraw(true)}>Withdraw application</button>
        )}
        {confirmWithdraw && (
          <div role="group" aria-label="Confirm withdrawal">
            <p>Withdraw this application? You can submit a new one afterwards.</p>
            <button className="button" type="button" disabled={busy} onClick={() => void withdraw()}>Yes, withdraw</button>{' '}
            <button className="button button-quiet" type="button" onClick={() => setConfirmWithdraw(false)}>Keep it</button>
          </div>
        )}
      </section>
    );
  } else if (current?.status === 'rejected' && next.banned) {
    body = (
      <>
        {message}
        <section className="panel"><h2>Application not approved</h2><p>You can't submit further applications.</p></section>
      </>
    );
  } else if (current?.status === 'rejected' && next.canSubmitAfter) {
    body = (
      <>
        {message}
        <section className="panel">
          <h2>Application not approved</h2>
          <p>You can apply again from {when(next.canSubmitAfter)}.</p>
        </section>
      </>
    );
  } else if (next.canEdit) {
    body = (
      <>
        {message}
        <section className="panel"><h2>Application not approved</h2><p>You can edit your application and resubmit it.</p></section>
        {form('Resubmit application', 'PUT')}
      </>
    );
  } else if (next.canSubmitNew) {
    body = (
      <>
        {current?.status === 'rejected' && (
          <>
            {message}
            <section className="panel"><h2>Application not approved</h2><p>You can submit a new application.</p></section>
          </>
        )}
        {current?.status === 'withdrawn' && <p className="muted">You withdrew your earlier application. You can submit a new one.</p>}
        {form('Submit application', 'POST')}
      </>
    );
  } else {
    body = <p>You can't submit an application right now.</p>;
  }

  return (
    <div className="page researcher-page">
      <h1>Researcher status</h1>
      <p>
        Researchers can ask observers for telescope time. This is a light check that you are who you say you are and
        want time for research; it takes about five minutes, and reviewers make one decision. Read the{' '}
        <Link to="/privacy/researchers">Researcher Privacy Notice</Link> to see who can see what.
      </p>
      {body}
    </div>
  );
}
