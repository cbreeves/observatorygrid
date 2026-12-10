// SPDX-License-Identifier: Apache-2.0
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { COUNTRY_OPTIONS } from './countries';
import type { Draft } from './formState';
import {
  INSTITUTION_KINDS, LIMITS, OBSERVATION_KINDS, POSITIONS, RESEARCH_AREAS, validateApplication,
  type FieldErrors,
} from '../../../shared/researcher-application';
import type { GlossaryKey } from '../help/glossary';
import { RESEARCHER_NOTICE } from '../legal/researcherNotice';
import { CheckField, ErrorNote, ErrorSummary, Field, FieldGroup, Group, Stack, type ErrorSummaryItem } from '../ui';

/** The fields in form order, with the names the error summary shows. */
const SUMMARY_FIELDS: [keyof FieldErrors, string][] = [
  ['institutionKind', 'Kind of institution'], ['institution', 'Institution or organisation'], ['country', 'Country'],
  ['department', 'Department, group or project'], ['institutionWebsite', 'Institution website'], ['position', 'Position'],
  ['title', 'Title'], ['orcid', 'ORCID iD'], ['supervisor', 'Supervisor or PI'], ['links', 'Links to your work'],
  ['researchAreas', 'Research areas'], ['nearTermGoals', 'Near-term goals'], ['longTermGoals', 'Long-term goals'],
  ['observationKinds', 'Kinds of observations'], ['notesForReviewers', 'Notes for reviewers'],
];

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

const Eye = () => <span className="eye" title="Shown to observers"><span aria-hidden="true">👁</span><span className="sr-only"> (shown to observers)</span></span>;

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

  const err = (key: keyof FieldErrors) => (errors[key] ? errorMessage(key, errors[key]!) : undefined);

  const text = (key: keyof Draft & string, label: string, o: { observer?: boolean; max?: number; hint?: string; type?: string; autoComplete?: string; labelText?: string; tip?: GlossaryKey } = {}) => (
    <Field id={id(key)} tip={o.tip} label={o.labelText ?? label} marker={o.observer && <Eye />} hint={o.hint} error={err(key as keyof FieldErrors)}>
      <input
        type={o.type ?? 'text'} value={d[key] as string} maxLength={o.max} autoComplete={o.autoComplete ?? 'off'}
        onChange={(e) => set(key, e.target.value as never)}
      />
    </Field>
  );

  const select = (key: 'institutionKind' | 'country' | 'position', label: string, options: [string, string][], autoComplete?: string, tip?: GlossaryKey) => (
    <Field id={id(key)} tip={tip} label={label} marker={<Eye />} error={err(key)}>
      <select value={d[key]} autoComplete={autoComplete} onChange={(e) => set(key, e.target.value)}>
        <option value="">Choose…</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </Field>
  );

  const area = (key: 'nearTermGoals' | 'longTermGoals' | 'notesForReviewers', label: string, max: number, o: { observer?: boolean; hint?: string; tip?: GlossaryKey }) => (
    <Field
      id={id(key)} tip={o.tip} label={label} marker={o.observer && <Eye />} hint={o.hint} error={err(key)}
      count={<span className="field-hint count" aria-live="off">{d[key].length} / {max}</span>}
    >
      <textarea rows={5} value={d[key]} onChange={(e) => set(key, e.target.value)} />
    </Field>
  );

  const choices = (key: 'researchAreas' | 'observationKinds', legend: string, options: Record<string, string>, required: boolean, tip?: GlossaryKey) => (
    <FieldGroup
      id={id(key)} tip={tip} legend={<>{legend}{required && <span className="field-hint"> (choose at least one)</span>}</>} marker={<Eye />} error={err(key)}
    >
      <div className="choice-grid">
        {Object.entries(options).map(([value, label]) => (
          <label key={value} className="checkbox">
            <input type="checkbox" checked={d[key].includes(value)} onChange={() => toggle(key, value)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </FieldGroup>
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

  const summary: ErrorSummaryItem[] = SUMMARY_FIELDS.filter(([k]) => errors[k]).map(([k, label]) => ({
    id: id(k), label, message: errorMessage(k, errors[k]!),
  }));
  if (checkErr) summary.push({ id: id('accept'), label: 'Accept and submit', message: checkErr });

  const linkErr = errors.links && errorMessage('links', errors.links);

  return (
    <form className="application-form" onSubmit={submit} noValidate>
      <Stack gap={5}>
        <ErrorSummary items={summary} />
        <p className="legend" role="note">
          <Eye /> <strong>= shown to observers matched to your requests; never listed publicly.</strong>
        </p>

        <Group title="About your institution">
          <div className="readonly">
            <p><strong>Name:</strong> {p.name}</p>
            <p><strong>Account email:</strong> {p.email}</p>
            <p className="field-hint">Change these on your <Link to="/profile">profile</Link>. Your email is not shown to observers.</p>
          </div>
          {select('institutionKind', 'Kind of institution', Object.entries(INSTITUTION_KINDS), undefined, 'institution-kind')}
          {text('institution', 'Institution or organisation', {
            observer: true, max: LIMITS.institution,
            labelText: independent ? 'Affiliation, if any' : 'Institution or organisation',
          })}
          {select('country', 'Country', COUNTRY_OPTIONS, 'country')}
          {text('department', 'Department, group or project (optional)', { observer: true, max: LIMITS.department })}
          {text('institutionWebsite', 'Institution website (optional)', { observer: true, max: LIMITS.url, type: 'url', hint: 'Starts with https://' })}
        </Group>

        <Group title="About you">
          {select('position', 'Position', Object.entries(POSITIONS), undefined, 'position')}
          {text('title', "Title, as you'd like it shown (optional)", { observer: true, max: LIMITS.title })}
          {text('orcid', 'ORCID iD (optional, recommended)', { tip: 'orcid', observer: true, max: 19, hint: 'For example 0000-0002-1825-0097' })}
          {text('supervisor', 'Supervisor or PI (optional)', {
            tip: 'supervisor', max: LIMITS.supervisor,
            hint: 'Name only, no email. Shown to reviewers only; for students.',
          })}
          <FieldGroup
            id={id('links')} tip="work-links" legend={`Links to your work (optional, up to ${LIMITS.links})`} marker={<Eye />} error={linkErr}
            hint="Publications (ADS, arXiv), a lab or personal page, or an AAVSO, MPC or BAA observer page. Each starts with https://"
          >
            <Stack gap={1}>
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
            </Stack>
          </FieldGroup>
        </Group>

        <Group title="Your research">
          {choices('researchAreas', 'Research areas', RESEARCH_AREAS, true, 'research-areas')}
          {area('nearTermGoals', 'Near-term goals: what would you like to observe in the next 6–12 months, and why?', LIMITS.nearTermGoals, {
            tip: 'goals', observer: true, hint: `At least ${LIMITS.nearTermGoalsMin} characters.`,
          })}
          {area('longTermGoals', 'Long-term goals: where is this work heading?', LIMITS.longTermGoals, { tip: 'goals', observer: true })}
          {choices('observationKinds', 'Kinds of observations you expect to request (optional)', OBSERVATION_KINDS, false, 'observation-kinds')}
          {area('notesForReviewers', 'Anything else reviewers should know (optional)', LIMITS.notesForReviewers, {
            tip: 'reviewer-notes', hint: 'Shown to reviewers only.',
          })}
        </Group>

        <Group
          title="Accept and submit"
          actions={<button className="button" type="submit" disabled={p.busy}>{p.busy ? 'Sending…' : p.submitLabel}</button>}
        >
          <CheckField label={
            <>
              I have read and accept the{' '}
              <a href="/privacy/researchers" target="_blank" rel="noopener noreferrer">Researcher Privacy Notice<span className="sr-only"> (opens in a new tab)</span></a>{' '}
              <span className="field-hint">(version {RESEARCHER_NOTICE.version})</span>
            </>
          }>
            <input id={id('accept')} type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
          </CheckField>
          <CheckField label="The information above is accurate, and I'm applying on my own behalf.">
            <input type="checkbox" checked={accurate} onChange={(e) => setAccurate(e.target.checked)} />
          </CheckField>
          {checkErr && <p className="error" role="alert">{checkErr}</p>}
          {p.error && !checkErr && <ErrorNote>{p.error}</ErrorNote>}
        </Group>
      </Stack>
    </form>
  );
}
