// SPDX-License-Identifier: Apache-2.0
// /contact (docs/design/contact-inbox.md §3): anyone may send; signed-in senders use /contact/me with their
// account's email. Rules come from shared/contact.ts, the same ones the API applies.
import { useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError, apiFetch } from '../auth/api';
import { ErrorNote, ErrorSummary, Field, CheckField, Group, PageHeader, Stack } from '../ui';
import { usePageTitle } from '../usePageTitle';
import {
  HONEYPOT_FIELD,
  LIMITS,
  TOPICS,
  TOPIC_IDS,
  validateContact,
  type DetailField,
  type TechnicalDetails,
  type Topic,
} from '../../../shared/contact';

const LABELS: Record<string, string> = { topic: 'Topic', subject: 'Subject', message: 'Message', email: 'Email', name: 'Name', details: 'Technical details' };

const DETAIL_LABELS: Record<DetailField, string> = {
  page: 'Page you came from',
  appVersion: 'App version',
  browser: 'Browser',
  screen: 'Screen size',
};

/** What the form would send as technical details, gathered from the browser. */
function gatherDetails(from: string | undefined): TechnicalDetails {
  const clip = (v: string) => v.slice(0, LIMITS.detail);
  const details: TechnicalDetails = {};
  if (from) details.page = clip(from);
  details.appVersion = clip(typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown');
  if (typeof navigator !== 'undefined' && navigator.userAgent) details.browser = clip(navigator.userAgent);
  if (typeof window !== 'undefined') details.screen = `${window.innerWidth} × ${window.innerHeight}`;
  return details;
}

export default function Contact() {
  usePageTitle('Contact us');
  const { status, profile, call } = useAuth();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  const signedIn = status === 'signedIn';
  const accountEmail = signedIn ? profile?.email ?? '' : '';

  const [topic, setTopic] = useState<Topic | ''>('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [name, setName] = useState('');
  const [typedEmail, setTypedEmail] = useState('');
  const [otherAddress, setOtherAddress] = useState(false);
  const [withDetails, setWithDetails] = useState(false);
  const [honey, setHoney] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ref, setRef] = useState<string | null>(null);

  // Signed in: the account's address, read-only until they choose another.
  const emailLocked = Boolean(accountEmail) && !otherAddress;
  const email = emailLocked ? accountEmail : typedEmail;
  const details = useMemo(() => gatherDetails(from), [from]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFailure(null);
    const body: Record<string, unknown> = { topic, subject, message, email, name, [HONEYPOT_FIELD]: honey };
    if (withDetails) body.details = details;
    const check = validateContact(body);
    if (!check.ok) {
      setErrors(check.errors);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const sent = signedIn
        ? await call<{ ref: string }>('/contact/me', { method: 'POST', body })
        : await apiFetch<{ ref: string }>('/contact', { body });
      setRef(sent.ref);
    } catch (err) {
      if (err instanceof ApiError && err.status === 400 && err.body.fields && typeof err.body.fields === 'object') {
        setErrors(err.body.fields as Record<string, string>);
      } else if (err instanceof ApiError && err.status === 429) {
        setFailure('You have sent several messages recently. Please wait a while before sending another.');
      } else if (err instanceof ApiError && err.status === 404) {
        setFailure('The contact form is not available right now. Please try again later.');
      } else {
        setFailure(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  if (ref) {
    return (
      <div className="page">
        <PageHeader title="Thank you" />
        <Group title="Your message was sent">
          <Stack gap={3}>
            <p role="status">
              Your reference is <strong>{ref}</strong>. Keep it if you write to us about this message.
            </p>
            <p>What happens next: an administrator reads your message and replies by email to {email}. We have also sent you a short acknowledgement email, which does not repeat your message.</p>
            <p><Link to="/">Back to the home page</Link></p>
          </Stack>
        </Group>
      </div>
    );
  }

  const summary = Object.entries(errors).map(([id, msg]) => ({ id: id === 'details' ? 'contact-details' : `contact-${id}`, label: LABELS[id] ?? id, message: msg }));

  return (
    <div className="page">
      <PageHeader title="Contact us" description="Questions, problems, ideas and data requests. Anyone can write to us, signed in or not." />
      <form onSubmit={submit} noValidate>
        <Group
          actions={<button className="button" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send message'}</button>}
        >
          <Stack gap={3}>
            <ErrorSummary items={summary} />
            {failure && <ErrorNote>{failure}</ErrorNote>}
            <Field id="contact-topic" label="Topic" tip="contact-topic" error={errors.topic}>
              <select value={topic} onChange={(e) => setTopic(e.target.value as Topic | '')}>
                <option value="">Choose a topic…</option>
                {TOPIC_IDS.map((t) => <option key={t} value={t}>{TOPICS[t]}</option>)}
              </select>
            </Field>
            {topic === 'privacy' && (
              <p className="muted">
                To delete your account, use <Link to="/profile">your profile</Link>. How we treat your data is in the <Link to="/privacy">Privacy Policy</Link>. Data requests are handled first.
              </p>
            )}
            <Field id="contact-subject" label="Subject" error={errors.subject} count={<span className="field-hint">{subject.length}/{LIMITS.subject}</span>}>
              <input type="text" value={subject} maxLength={LIMITS.subject} onChange={(e) => setSubject(e.target.value)} />
            </Field>
            <Field id="contact-message" label="Message" error={errors.message} count={<span className="field-hint">{message.length}/{LIMITS.message}</span>}>
              <textarea rows={8} value={message} maxLength={LIMITS.message} onChange={(e) => setMessage(e.target.value)} />
            </Field>
            <Field
              id="contact-email"
              label="Email"
              tip="contact-email"
              error={errors.email}
              hint={signedIn ? 'We reply to this address.' : 'Required, so we can reply. We do not use it for anything else.'}
            >
              <input
                type="email"
                autoComplete="email"
                value={email}
                readOnly={emailLocked}
                maxLength={LIMITS.email}
                onChange={(e) => setTypedEmail(e.target.value)}
              />
            </Field>
            {emailLocked && (
              <p>
                <button type="button" className="link-button" onClick={() => { setOtherAddress(true); setTypedEmail(''); }}>
                  Use a different address
                </button>
              </p>
            )}
            <Field id="contact-name" label="Name (optional)" error={errors.name}>
              <input type="text" autoComplete="name" value={name} maxLength={LIMITS.name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <CheckField label="Include technical details" hint="Helps us fix problems. Off unless you choose it.">
              <input id="contact-details" type="checkbox" checked={withDetails} onChange={(e) => setWithDetails(e.target.checked)} />
            </CheckField>
            {withDetails && (
              <section aria-labelledby="contact-preview-title">
                <h2 id="contact-preview-title" className="group-title">Exactly what will be sent</h2>
                <dl className="contact-preview">
                  {(Object.keys(DETAIL_LABELS) as DetailField[]).map((k) =>
                    details[k] === undefined ? null : (
                      <div key={k}>
                        <dt>{DETAIL_LABELS[k]}</dt>
                        <dd>{details[k]}</dd>
                      </div>
                    ),
                  )}
                </dl>
                {errors.details && <span className="field-error" role="alert">{errors.details}</span>}
              </section>
            )}
            {/* The honeypot: hidden from people and assistive technology, never focusable (§4). */}
            <div className="hp-field" aria-hidden="true">
              <input
                type="text"
                name={HONEYPOT_FIELD}
                tabIndex={-1}
                autoComplete="off"
                value={honey}
                onChange={(e) => setHoney(e.target.value)}
              />
            </div>
          </Stack>
        </Group>
      </form>
    </div>
  );
}
