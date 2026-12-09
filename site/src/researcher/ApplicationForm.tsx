// SPDX-License-Identifier: Apache-2.0
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { COUNTRY_OPTIONS } from './countries';
import type { Draft } from './formState';
import {
  INSTITUTION_KINDS, LIMITS, OBSERVATION_KINDS, POSITIONS, RESEARCH_AREAS, validateApplication,
  type FieldErrors,
} from './rules';
import { RESEARCHER_NOTICE } from '../legal/researcherNotice';

const MESSAGES: Record<string, string> = {
  required: 'This is required.',
  invalid: 'This is not valid.',
  too_many: 'Too many entries.',
  duplicate: 'Each entry must be different.',
};

function errorMessage(field: string, code: string): string {
  if (code === 'too_long') return 'This is too long.';
  if (code === 'too_short') return `Please write at least ${LIMITS.nearTermGoalsMin} characters.`;
  if (field === 'orcid' && code === 'invalid') return 'Use the form 0000-0000-0000-000X, with a valid check character.';
  if ((field === 'institutionWebsite' || field === 'links') && code === 'invalid') return 'Use a full https:// address.';
  return MESSAGES[code] ?? 'This is not valid.';
}

export interface Props {
  name: string;
  email: string;
  draft: Draft;
  onChange(draft: Draft): void;
  submitLabel: string;
  busy: boolean;
  /** Errors from the server, by field (shown until the field changes). */
  serverErrors: FieldErrors;
  onSubmit(accepted: { noticeVersion: string; confirmAccurate: true }): void;
  /** A general error shown above the button. */
  error: string | null;
}

/** The text of a field, its observer marker and hint, and its error, linked with aria-describedby. */
function Field({
  id, label, observer, hint, error, count, children,
}: {
  id: string; label: string; observer?: boolean; hint?: string; error?: string; count?: ReactNode; children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {observer && <Eye />}
      </label>
      {children}
      {hint && <span id={`${id}-hint`} className="hint">{hint}</span>}
      {count}
      {error && <span id={`${id}-error`} className="error" role="alert">{error}</span>}
    </div>
  );
}

const Eye = () => <span className="eye" title="Shown to observers"> <span aria-hidden="true">👁</span><span className="sr-only"> (shown to observers)</span></span>;

const describedBy = (id: string, hint: boolean, error: boolean) =>
  [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

export default function ApplicationForm(p: Props) {
  const uid = useId();
  const [shown, setShown] = useState<FieldErrors | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [accurate, setAccurate] = useState(false);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const d = p.draft;
  const errors: FieldErrors = { ...p.serverErrors, ...(shown ?? {}) };
  const independent = d.institutionKind === 'independent';
  const id = (n: string) => `${uid}-${n}`;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    p.onChange({ ...d, [key]: value });
    if (shown?.[key as keyof FieldErrors] || p.serverErrors[key as keyof FieldErrors]) {
      setShown((s) => {
        const next = { ...(s ?? {}) };
        delete next[key as keyof FieldErrors];
        return next;
      });
    }
  };
  const toggle = (key: 'researchAreas' | 'observationKinds', value: string) =>
    set(key, d[key].includes(value) ? d[key].filter((v) => v !== value) : [...d[key], value]);

  const text = (key: keyof Draft & string, label: string, o: { observer?: boolean; max?: number; hint?: string; type?: string; autoComplete?: string; labelText?: string } = {}) => (
    <Field id={id(key)} label={o.labelText ?? label} observer={o.observer} hint={o.hint} error={errors[key as keyof FieldErrors] && errorMessage(key, errors[key as keyof FieldErrors]!)}>
      <input
        id={id(key)} type={o.type ?? 'text'} value={d[key] as string} maxLength={o.max} autoComplete={o.autoComplete ?? 'off'}
        aria-invalid={errors[key as keyof FieldErrors] ? true : undefined}
        aria-describedby={describedBy(id(key), !!o.hint, !!errors[key as keyof FieldErrors])}
        onChange={(e) => set(key, e.target.value as never)}
      />
    </Field>
  );

  const area = (key: 'nearTermGoals' | 'longTermGoals' | 'notesForReviewers', label: string, max: number, o: { observer?: boolean; hint?: string }) => (
    <Field
      id={id(key)} label={label} observer={o.observer} hint={o.hint}
      error={errors[key] && errorMessage(key, errors[key]!)}
      count={<span className="hint count" aria-live="off">{d[key].length} / {max}</span>}
    >
      <textarea
        id={id(key)} rows={5} value={d[key]}
        aria-invalid={errors[key] ? true : undefined}
        aria-describedby={describedBy(id(key), !!o.hint, !!errors[key])}
        onChange={(e) => set(key, e.target.value)}
      />
    </Field>
  );

  const choices = (key: 'researchAreas' | 'observationKinds', legend: string, options: Record<string, string>, observer: boolean, required: boolean) => (
    <fieldset className="choices" aria-describedby={errors[key] ? id(`${key}-error`) : undefined}>
      <legend>{legend}{required && <span className="hint"> (choose at least one)</span>}{observer && <Eye />}</legend>
      <div className="choice-grid">
        {Object.entries(options).map(([value, label]) => (
          <label key={value} className="checkbox">
            <input type="checkbox" checked={d[key].includes(value)} onChange={() => toggle(key, value)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {errors[key] && <span id={id(`${key}-error`)} className="error" role="alert">{errorMessage(key, errors[key]!)}</span>}
    </fieldset>
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const result = validateApplication({
      ...d,
      links: d.links.filter((l) => l.trim()),
    });
    const problems: FieldErrors = result.ok ? {} : result.errors;
    setShown(problems);
    const missing = !accepted || !accurate;
    setCheckErr(missing ? 'Both boxes must be ticked to submit.' : null);
    if (!result.ok || missing) {
      // Move to the first problem so keyboard and screen reader users land on it.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"], fieldset [role="alert"], #' + CSS.escape(id('accept')))?.focus?.());
      return;
    }
    p.onSubmit({ noticeVersion: RESEARCHER_NOTICE.version, confirmAccurate: true });
  };

  const linkErr = errors.links && errorMessage('links', errors.links);

  return (
    <form className="form application-form" onSubmit={submit} noValidate>
      <p className="legend" role="note">
        <Eye /> <strong>= shown to observers matched to your requests; never listed publicly.</strong>
      </p>

      <fieldset className="panel">
        <legend><h2>About your institution</h2></legend>
        <div className="readonly">
          <p><strong>Name:</strong> {p.name}</p>
          <p><strong>Account email:</strong> {p.email}</p>
          <p className="hint">Change these on your <Link to="/profile">profile</Link>. Your email is not shown to observers.</p>
        </div>
        <Field id={id('institutionKind')} label="Kind of institution" observer error={errors.institutionKind && errorMessage('institutionKind', errors.institutionKind)}>
          <select
            id={id('institutionKind')} value={d.institutionKind} aria-invalid={errors.institutionKind ? true : undefined}
            aria-describedby={describedBy(id('institutionKind'), false, !!errors.institutionKind)}
            onChange={(e) => set('institutionKind', e.target.value)}
          >
            <option value="">Choose…</option>
            {Object.entries(INSTITUTION_KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        {text('institution', 'Institution or organisation', {
          observer: true, max: LIMITS.institution,
          labelText: independent ? 'Affiliation, if any' : 'Institution or organisation',
        })}
        <Field id={id('country')} label="Country" observer error={errors.country && errorMessage('country', errors.country)}>
          <select
            id={id('country')} value={d.country} autoComplete="country" aria-invalid={errors.country ? true : undefined}
            aria-describedby={describedBy(id('country'), false, !!errors.country)}
            onChange={(e) => set('country', e.target.value)}
          >
            <option value="">Choose…</option>
            {COUNTRY_OPTIONS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
          </select>
        </Field>
        {text('department', 'Department, group or project (optional)', { observer: true, max: LIMITS.department })}
        {text('institutionWebsite', 'Institution website (optional)', { observer: true, max: LIMITS.url, type: 'url', hint: 'Starts with https://' })}
      </fieldset>

      <fieldset className="panel">
        <legend><h2>About you</h2></legend>
        <Field id={id('position')} label="Position" observer error={errors.position && errorMessage('position', errors.position)}>
          <select
            id={id('position')} value={d.position} aria-invalid={errors.position ? true : undefined}
            aria-describedby={describedBy(id('position'), false, !!errors.position)}
            onChange={(e) => set('position', e.target.value)}
          >
            <option value="">Choose…</option>
            {Object.entries(POSITIONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        {text('title', "Title, as you'd like it shown (optional)", { observer: true, max: LIMITS.title })}
        {text('orcid', 'ORCID iD (optional, recommended)', { observer: true, max: 19, hint: 'For example 0000-0002-1825-0097' })}
        {text('supervisor', 'Supervisor or PI (optional)', {
          max: LIMITS.supervisor,
          hint: 'Name only, no email. Shown to reviewers only; for students.',
        })}
        <fieldset className="choices" aria-describedby={linkErr ? id('links-error') : undefined}>
          <legend>Links to your work (optional, up to {LIMITS.links}) <Eye /></legend>
          <p className="hint">Publications (ADS, arXiv), a lab or personal page, or an AAVSO, MPC or BAA observer page. Each starts with https://</p>
          {[0, 1, 2].map((i) => (
            <input
              key={i} type="url" aria-label={`Link ${i + 1} to your work`} value={d.links[i]} maxLength={LIMITS.url} autoComplete="off"
              aria-invalid={linkErr ? true : undefined}
              onChange={(e) => {
                const links = [...d.links] as Draft['links'];
                links[i] = e.target.value;
                set('links', links);
              }}
            />
          ))}
          {linkErr && <span id={id('links-error')} className="error" role="alert">{linkErr}</span>}
        </fieldset>
      </fieldset>

      <fieldset className="panel">
        <legend><h2>Your research</h2></legend>
        {choices('researchAreas', 'Research areas', RESEARCH_AREAS, true, true)}
        {area('nearTermGoals', 'Near-term goals: what would you like to observe in the next 6–12 months, and why?', LIMITS.nearTermGoals, {
          observer: true, hint: `At least ${LIMITS.nearTermGoalsMin} characters.`,
        })}
        {area('longTermGoals', 'Long-term goals: where is this work heading?', LIMITS.longTermGoals, { observer: true })}
        {choices('observationKinds', 'Kinds of observations you expect to request (optional)', OBSERVATION_KINDS, true, false)}
        {area('notesForReviewers', 'Anything else reviewers should know (optional)', LIMITS.notesForReviewers, {
          hint: 'Shown to reviewers only.',
        })}
      </fieldset>

      <fieldset className="panel">
        <legend><h2>Accept and submit</h2></legend>
        <label className="checkbox">
          <input id={id('accept')} type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
          <span>
            I have read and accept the{' '}
            <a href="/privacy/researchers" target="_blank" rel="noopener noreferrer">Researcher Privacy Notice<span className="sr-only"> (opens in a new tab)</span></a>{' '}
            <span className="hint">(version {RESEARCHER_NOTICE.version})</span>
          </span>
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={accurate} onChange={(e) => setAccurate(e.target.checked)} />
          <span>The information above is accurate, and I'm applying on my own behalf.</span>
        </label>
        {checkErr && <p className="error" role="alert">{checkErr}</p>}
        {p.error && <p className="error" role="alert">{p.error}</p>}
        <button className="button" type="submit" disabled={p.busy}>{p.busy ? 'Sending…' : p.submitLabel}</button>
      </fieldset>
    </form>
  );
}
