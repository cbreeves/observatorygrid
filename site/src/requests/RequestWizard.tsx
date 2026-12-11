// SPDX-License-Identifier: Apache-2.0
// The template wizard (docs/design/science-requests.md §9): science case → basics → targets → time → requirements
// → review → save draft / publish. /requests/new and /requests/:id/edit.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import {
  CREDIT_KINDS, DARKNESS, EXTERNAL_REPORTS, PRIORITIES, SCIENCE_CASES, TEMPLATES, TIME_MODES,
  type RequirementKey, type ScienceCase, type Strength,
} from '../../../shared/requests';
import type { GlossaryKey } from '../help/glossary';
import { CheckField, Dialog, ErrorNote, ErrorSummary, Field, Group, PageHeader, Stack, Tip } from '../ui';
import {
  ADDABLE_REQUIREMENTS, checkForm, emptyTarget, fieldId, FILTER_KINDS, labelOf, newForm, REQ_INFO, STEPS, stepOf, toForm,
  type Form, type FormErrors, type ReqForm,
} from './form';
import { CASE_BLURB, CREDIT_LABELS, DARKNESS_LABELS, EXTERNAL_LABELS, MODE_LABELS, summaryRows, targetTable, type OwnerRequest } from './view';

type Errors = FormErrors;

interface RowProps {
  path: string;
  label: ReactNode;
  errors: Errors;
  hint?: ReactNode;
  tip?: GlossaryKey;
}

/** The change confirmation's names for the parts of a published request. */
const CHANGED_LABELS: Record<string, string> = {
  targets: 'targets', time: 'time', constraints: 'observing constraints', location: 'location', requirements: 'requirements',
};

export default function RequestWizard() {
  const { id } = useParams();
  const editing = id !== undefined;
  usePageTitle(editing ? 'Edit request' : 'New request');
  const { call } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState<Form>(() => newForm('exoplanet-transit'));
  const [loaded, setLoaded] = useState(!editing);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ id?: string; status: 'draft' | 'published'; version?: number; moderation?: { reason: string } }>({ status: 'draft' });
  const [step, setStep] = useState(0);
  const [attempted, setAttempted] = useState<Set<number>>(new Set());
  const [editTarget, setEditTarget] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ publish: boolean; changed: string[] } | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  // A field to focus once the step it lives on is showing (the review's "Jump to" links).
  const [jumpTo, setJumpTo] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const checked = checkForm(form);
  const errors = checked.errors;

  useEffect(() => {
    if (!editing) return;
    let live = true;
    call<{ request: OwnerRequest }>(`/requests/${encodeURIComponent(id)}`)
      .then(({ request }) => {
        if (!live) return;
        if (request.status !== 'draft' && request.status !== 'published') {
          setLoadError(`This request is ${request.status}, so it can no longer be edited.`);
          return;
        }
        setForm(toForm(request));
        setMeta({ id: request.id, status: request.status, version: request.version, moderation: request.moderation });
        setStep(1);
        setLoaded(true);
      })
      .catch((err) => live && setLoadError(err instanceof ApiError ? err.message : 'Could not load this request.'));
    return () => {
      live = false;
    };
  }, [call, editing, id]);

  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  useEffect(() => {
    if (!jumpTo || stepOf(jumpTo) !== step) return;
    document.getElementById(fieldId(jumpTo))?.focus();
    setJumpTo(null);
  }, [jumpTo, step]);

  // After a failed Next, focus the first invalid field.
  useEffect(() => {
    if (!focusTick) return;
    const first = Object.keys(errors).filter((p) => stepOf(p) === step)[0];
    if (first) document.getElementById(fieldId(first))?.focus();
  }, [focusTick]); // eslint-disable-line react-hooks/exhaustive-deps -- only when Next fails

  const set = useCallback(<K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v })), []);

  const pickCase = (c: ScienceCase) => {
    setForm((f) => {
      if (editing) return { ...f, scienceCase: c };
      // A new request takes the template's requirements, time mode and constraints; what was typed in Basics stays.
      const t = newForm(c);
      return {
        ...f, scienceCase: c, requirements: t.requirements, observersWanted: t.observersWanted, timeMode: t.timeMode, cadenceKind: t.cadenceKind,
        withinHours: t.withinHours, minAltitudeDeg: t.minAltitudeDeg, maxAirmass: t.maxAirmass, darkness: t.darkness,
        moonMinSepDeg: t.moonMinSepDeg, moonMaxIllumPct: t.moonMaxIllumPct,
      };
    });
  };

  const stepErrors = (n: number) => Object.keys(errors).filter((p) => stepOf(p) === n);
  const shown: Errors = attempted.has(step) || step === STEPS.length - 1 ? errors : {};

  const go = (n: number) => {
    setStep(n);
    setSaveError(null);
  };
  /** From the review: to the step holding a problem, with its field focused and the step's errors showing. */
  const jump = (path: string) => {
    const n = stepOf(path);
    setAttempted((a) => new Set(a).add(n));
    const t = /^targets\.(\d+)/.exec(path)?.[1];
    if (t !== undefined) setEditTarget(Number(t));
    setJumpTo(path);
    go(n);
  };
  const next = () => {
    const bad = stepErrors(step);
    if (bad.length) {
      setAttempted((a) => new Set(a).add(step));
      if (step === 2) {
        const i = bad.map((p) => /^targets\.(\d+)/.exec(p)?.[1]).find((x) => x !== undefined);
        if (i !== undefined) setEditTarget(Number(i));
      }
      setFocusTick((t) => t + 1);
      return;
    }
    go(step + 1);
  };

  const send = async (publish: boolean, confirmed: boolean) => {
    if (!checked.value) return;
    setBusy(true);
    setSaveError(null);
    let savedId = meta.id;
    try {
      const body: Record<string, unknown> = { ...checked.value };
      if (savedId) {
        body.version = meta.version;
        if (confirmed) body.confirm = true;
        const out = await call<{ request: OwnerRequest }>(`/requests/${encodeURIComponent(savedId)}`, { method: 'PUT', body });
        setMeta((m) => ({ ...m, version: out.request.version }));
      } else {
        const out = await call<{ request: OwnerRequest }>('/requests', { method: 'POST', body });
        savedId = out.request.id;
        setMeta({ id: savedId, status: 'draft', version: out.request.version });
      }
      if (publish && meta.status === 'draft') {
        await call(`/requests/${encodeURIComponent(savedId)}/publish`, { method: 'POST' });
      }
      navigate('/requests/mine');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'confirm_required') {
        setConfirm({ publish, changed: Array.isArray(err.body.changed) ? err.body.changed.map(String) : [] });
      } else {
        setSaveError(
          err instanceof ApiError
            ? err.message + (savedId && publish ? ' Your request is saved as a draft.' : '')
            : 'Could not save the request.',
        );
      }
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <Stack gap={3}>
        <PageHeader title="Edit request" />
        <ErrorNote>{loadError}</ErrorNote>
        <p><Link to="/requests/mine">Back to My requests</Link></p>
      </Stack>
    );
  }
  if (!loaded) return <p className="muted">Loading…</p>;

  const published = meta.status === 'published';
  const items = Object.keys(shown).filter((p) => stepOf(p) === step).map((p) => ({ id: fieldId(p), label: labelOf(p, form), message: shown[p] }));

  return (
    <Stack gap={4}>
      <PageHeader
        title={editing ? 'Edit request' : 'New request'}
        description="A few questions tailored to the kind of observation. Observers see only what you write here."
      />
      {meta.moderation && (
        <p className="error" role="status">An administrator unpublished this request: {meta.moderation.reason} Review it, then publish it again.</p>
      )}
      <nav aria-label="Steps">
        <ol className="wizard-steps">
          {STEPS.map((s, i) => (
            <li key={s.id} aria-current={i === step ? 'step' : undefined} className={i === step ? 'wizard-step wizard-step-current' : 'wizard-step'}>
              <button type="button" className="button button-quiet button-sm" onClick={() => go(i)}>
                {i + 1}. {s.label}
                {i < STEPS.length - 1 && stepErrors(i).length > 0 && attempted.has(i) && <span className="visually-hidden"> (has problems)</span>}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <h2 ref={heading} tabIndex={-1} className="wizard-heading">{STEPS[step].label}</h2>
      {step < STEPS.length - 1 && <ErrorSummary items={items} />}

      {step === 0 && <CaseStep form={form} pick={pickCase} editing={editing} setPhotometry={(v) => set('photometry', v)} />}
      {step === 1 && <BasicsStep form={form} set={set} errors={shown} />}
      {step === 2 && <TargetsStep form={form} setForm={setForm} errors={shown} index={editTarget} setIndex={setEditTarget} />}
      {step === 3 && <TimeStep form={form} set={set} setForm={setForm} errors={shown} />}
      {step === 4 && <RequirementsStep form={form} setForm={setForm} errors={shown} />}
      {step === 5 && <ReviewStep form={form} errors={errors} goTo={go} jump={jump} />}

      {saveError && <ErrorNote>{saveError}</ErrorNote>}
      <div className="cluster gap-2 wizard-nav">
        {step > 0 && <button type="button" className="button button-secondary" onClick={() => go(step - 1)}>Back</button>}
        {step < STEPS.length - 1 && <button type="button" className="button" onClick={next}>Next</button>}
        {step === STEPS.length - 1 && (
          <>
            {published ? (
              <button type="button" className="button" disabled={busy || !checked.ok} onClick={() => void send(false, false)}>Save changes</button>
            ) : (
              <>
                <button type="button" className="button" disabled={busy || !checked.ok} onClick={() => void send(true, false)}>Publish</button>
                <button type="button" className="button button-secondary" disabled={busy || !checked.ok} onClick={() => void send(false, false)}>Save draft</button>
              </>
            )}
          </>
        )}
        <Link className="button button-quiet" to="/requests/mine">Cancel</Link>
      </div>

      {confirm && (
        <Dialog
          title="Ask committed observers to re-check?"
          onClose={() => setConfirm(null)}
          dismissible={!busy}
          footer={
            <>
              <button type="button" className="button button-secondary" disabled={busy} onClick={() => setConfirm(null)}>Keep editing</button>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => {
                  const publish = confirm.publish;
                  setConfirm(null);
                  void send(publish, true);
                }}
              >
                {busy ? 'Working…' : 'Save and ask to re-check'}
              </button>
            </>
          }
        >
          <p>
            You changed the {confirm.changed.map((c) => CHANGED_LABELS[c] ?? c).join(', ') || 'request'}, which changes what observers matched against.
            Everyone who committed will be asked to re-check that they can still do it.
          </p>
        </Dialog>
      )}
    </Stack>
  );
}

// ------------------------------------------------------------ inputs

type SetForm = React.Dispatch<React.SetStateAction<Form>>;
type Set1 = <K extends keyof Form>(k: K, v: Form[K]) => void;

function Txt({ path, label, value, onChange, errors, hint, tip, area }: RowProps & { value: string; onChange(v: string): void; area?: boolean }) {
  return (
    <Field id={fieldId(path)} label={label} hint={hint} error={errors[path]} tip={tip}>
      {area ? <textarea value={value} onChange={(e) => onChange(e.target.value)} rows={4} /> : <input type="text" value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}

function Sel({ path, label, value, onChange, errors, hint, tip, options }: RowProps & { value: string; onChange(v: string): void; options: readonly (readonly [string, string])[] }) {
  return (
    <Field id={fieldId(path)} label={label} hint={hint} error={errors[path]} tip={tip}>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </Field>
  );
}

const unit = (u: string) => <span className="unit">{u}</span>;

// ------------------------------------------------------------ steps

function CaseStep({ form, pick, editing, setPhotometry }: { form: Form; pick(c: ScienceCase): void; editing: boolean; setPhotometry(v: boolean): void }) {
  return (
    <Group title="What kind of observation is this?">
      <p className="muted">
        {editing
          ? 'Changing the science case here only relabels the request; your requirements stay as they are.'
          : 'Each case starts you with the requirements that matter for it, which you can change later.'}
      </p>
      <fieldset className="case-grid">
        <legend className="visually-hidden">Science case</legend>
        {SCIENCE_CASES.map((c) => (
          <label key={c} className={form.scienceCase === c ? 'case-card case-card-selected' : 'case-card'}>
            <input type="radio" name="science-case" value={c} checked={form.scienceCase === c} onChange={() => pick(c)} />
            <span className="case-card-title">{TEMPLATES[c].label}</span>
            <span className="case-card-text">{CASE_BLURB[c]}</span>
          </label>
        ))}
      </fieldset>
      <p className="hint">{TEMPLATES[form.scienceCase].help}</p>
      {form.scienceCase === 'custom' && (
        <CheckField
          label="Photometry"
          tip="request-photometry"
          hintId={`${fieldId('photometry')}-hint`}
          hint="Measure a light curve of each target from the submitted frames, against comparison stars fetched for each target. Transit and variable-star requests always get one."
        >
          <input
            id={fieldId('photometry')}
            type="checkbox"
            checked={form.photometry}
            aria-describedby={`${fieldId('photometry')}-hint`}
            onChange={(e) => setPhotometry(e.target.checked)}
          />
        </CheckField>
      )}
    </Group>
  );
}

function BasicsStep({ form, set, errors }: { form: Form; set: Set1; errors: Errors }) {
  return (
    <Group title="About the request">
      <Txt path="title" tip="request-title" label="Title" value={form.title} onChange={(v) => set('title', v)} errors={errors} hint="Up to 120 characters." />
      <Txt path="summary" tip="request-summary" label="Summary" area value={form.summary} onChange={(v) => set('summary', v)} errors={errors} hint="What you want observed and why, for observers. Up to 2000 characters." />
      <Txt path="program.name" label="Program" value={form.programName} onChange={(v) => set('programName', v)} errors={errors} hint="Optional, for example “AAVSO Alert Notice 900” or “ExoClock”." />
      <Txt path="program.url" label="Program link" value={form.programUrl} onChange={(v) => set('programUrl', v)} errors={errors} hint="Optional, https:// only." />
      <Sel path="credit.kind" tip="request-credit" label="Credit" value={form.creditKind} onChange={(v) => set('creditKind', v)} errors={errors} options={CREDIT_KINDS.map((k) => [k, CREDIT_LABELS[k]] as const)} />
      <Txt path="credit.detail" label="Credit details" value={form.creditDetail} onChange={(v) => set('creditDetail', v)} errors={errors} hint="Optional, for example the paper or the way observers will be named." />
      <p className="muted">Observers submit their imagery here on ObservatoryGrid, under the Observation License. You don’t set data terms. Name an outside place only for reports that aren’t imagery.</p>
      <Sel path="delivery.externalReport.kind" tip="external-report" label="External report to" value={form.extKind} onChange={(v) => set('extKind', v)} errors={errors}
        options={[['', 'None'], ...EXTERNAL_REPORTS.map((k) => [k, EXTERNAL_LABELS[k]] as const)]} />
      {form.extKind && (
        <Txt path="delivery.externalReport.url" label="Report destination link" value={form.extUrl} onChange={(v) => set('extUrl', v)} errors={errors} hint={form.extKind === 'url' ? 'Required, https:// only.' : 'Optional, https:// only.'} />
      )}
      <Txt path="delivery.formatNotes" label="Format notes" area value={form.formatNotes} onChange={(v) => set('formatNotes', v)} errors={errors} hint="For example “calibrated FITS with DATE-OBS, EXPTIME and FILTER in the headers”." />
      <Txt path="reportBy" tip="report-by" label="Report by" value={form.reportBy} onChange={(v) => set('reportBy', v)} errors={errors} hint="Optional date, YYYY-MM-DD." />
      <Txt path="observersWanted" tip="observers-wanted" label="Observers wanted" value={form.observersWanted} onChange={(v) => set('observersWanted', v)} errors={errors} hint="How many commitments are useful, 1 to 200. Occultations want many chords." />
      <Sel path="priority" tip="request-priority" label="Priority" value={form.priority} onChange={(v) => set('priority', v)} errors={errors} options={PRIORITIES.map((p) => [p, p[0].toUpperCase() + p.slice(1)] as const)} />
    </Group>
  );
}

function TargetsStep({ form, setForm, errors, index, setIndex }: { form: Form; setForm: SetForm; errors: Errors; index: number; setIndex(i: number): void }) {
  const rows = targetTable(form);
  const cur = Math.min(index, form.targets.length - 1);
  const t = form.targets[cur];
  const edit = (patch: Partial<typeof t>) => setForm((f) => ({ ...f, targets: f.targets.map((x, i) => (i === cur ? { ...x, ...patch } : x)) }));
  const p = (k: string) => `targets.${cur}.${k}`;
  const hasProblem = (i: number) => Object.keys(errors).some((e) => e.startsWith(`targets.${i}.`) || e === `targets.${i}`);
  return (
    <Stack gap={3}>
      <table className="table">
        <caption>Targets ({form.targets.length} of 50)</caption>
        <thead>
          <tr><th scope="col">Name</th><th scope="col">RA (°)</th><th scope="col">Dec (°)</th><th scope="col">Magnitude</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} aria-current={i === cur ? 'true' : undefined}>
              <th scope="row">{r.name || <span className="muted">(unnamed)</span>}{hasProblem(i) && <span className="error-flag"> Needs attention</span>}</th>
              <td className="num">{r.ra}</td>
              <td className="num">{r.dec}</td>
              <td>{r.mag}</td>
              <td>
                <button type="button" className="button button-quiet button-sm" aria-label={`Edit target ${i + 1}`} onClick={() => setIndex(i)}>Edit</button>
                {form.targets.length > 1 && (
                  <button
                    type="button"
                    className="button button-quiet button-sm"
                    aria-label={`Remove target ${i + 1}`}
                    onClick={() => {
                      setForm((f) => ({ ...f, targets: f.targets.filter((_, j) => j !== i) }));
                      setIndex(Math.max(0, i === cur ? i - 1 : cur > i ? cur - 1 : cur));
                    }}
                  >
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <button
          type="button"
          className="button button-secondary"
          disabled={form.targets.length >= 50}
          onClick={() => {
            setForm((f) => ({ ...f, targets: [...f.targets, emptyTarget()] }));
            setIndex(form.targets.length);
          }}
        >
          Add target
        </button>
      </div>
      <Group title={`Target ${cur + 1}`}>
        {form.scienceCase === 'occultation' && <p className="muted">For an occultation the target is the star; the path goes in the Time step.</p>}
        <Txt path={p('name')} label="Name" value={t.name} onChange={(v) => edit({ name: v })} errors={errors} />
        <Txt path={p('raDeg')} tip="target-coordinates" label="Right ascension" value={t.ra} onChange={(v) => edit({ ra: v })} errors={errors} hint="J2000. Degrees (150.25) or hours (10h 01m 00s, or 10:01:00). For a moving object, its position at the middle of the window." />
        <Txt path={p('decDeg')} label="Declination" value={t.dec} onChange={(v) => edit({ dec: v })} errors={errors} hint="J2000. Degrees (−12.5) or degrees-minutes-seconds (−12 30 00)." />
        <Txt path={p('magMin')} label="Brightest magnitude" value={t.magMin} onChange={(v) => edit({ magMin: v })} errors={errors} hint="Optional." />
        <Txt path={p('magMax')} label="Faintest magnitude" value={t.magMax} onChange={(v) => edit({ magMax: v })} errors={errors} hint="Optional." />
        <Txt path={p('band')} label="Magnitude band" value={t.band} onChange={(v) => edit({ band: v })} errors={errors} hint="For example V." />
        <Txt path={p('motionArcsecPerMin')} label="Motion" value={t.motion} onChange={(v) => edit({ motion: v })} errors={errors} hint={<>{unit('″/min')} for moving objects; leave empty for stars.</>} />
        <Txt path={p('notes')} label="Notes" area value={t.notes} onChange={(v) => edit({ notes: v })} errors={errors} />
        <Txt path={p('links.0.url')} label="Links" area value={t.links} onChange={(v) => edit({ links: v })} errors={errors} hint="Finder chart or ephemeris (MPC, JPL Horizons): one per line, as “label | https://…”. Up to 5." />
      </Group>
    </Stack>
  );
}

function TimeStep({ form, set, setForm, errors }: { form: Form; set: Set1; setForm: SetForm; errors: Errors }) {
  const t = TEMPLATES[form.scienceCase].time;
  const hasPath = form.requirements.some((q) => q.key === 'occultationPath');
  const hasRegion = form.requirements.some((q) => q.key === 'region');
  const setWindow = (i: number, patch: Partial<{ start: string; end: string }>) =>
    setForm((f) => ({ ...f, windows: f.windows.map((w, j) => (j === i ? { ...w, ...patch } : w)) }));
  return (
    <Stack gap={4}>
      <Group title="When">
        <p className="muted">
          {TEMPLATES[form.scienceCase].label} usually uses {MODE_LABELS[t.mode].toLowerCase()}
          {t.beforeMin ? `, with ${t.beforeMin} min before and after the event` : ''}. All times are UTC.
        </p>
        <Sel path="time.mode" tip="time-mode" label="Time mode" value={form.timeMode} onChange={(v) => set('timeMode', v as Form['timeMode'])} errors={errors} options={TIME_MODES.map((m) => [m, MODE_LABELS[m]] as const)} />
        {form.timeMode === 'windows' && (
          <>
            {form.windows.map((w, i) => (
              <div key={i} className="group-sub">
                <Txt path={`time.windows.${i}.startUtc`} tip="time-window" label={`Window ${i + 1} start`} value={w.start} onChange={(v) => setWindow(i, { start: v })} errors={errors} hint="UTC, like 2027-03-04T21:30." />
                <Txt path={`time.windows.${i}.endUtc`} label={`Window ${i + 1} end`} value={w.end} onChange={(v) => setWindow(i, { end: v })} errors={errors} hint="UTC. At most 14 days long." />
                {form.windows.length > 1 && (
                  <button type="button" className="button button-quiet button-sm" aria-label={`Remove window ${i + 1}`} onClick={() => setForm((f) => ({ ...f, windows: f.windows.filter((_, j) => j !== i) }))}>Remove window</button>
                )}
              </div>
            ))}
            <div>
              <button type="button" className="button button-secondary button-sm" disabled={form.windows.length >= 100} onClick={() => setForm((f) => ({ ...f, windows: [...f.windows, { start: '', end: '' }] }))}>Add window</button>
            </div>
            <Txt path="time.minContinuousMin" tip="continuous-coverage" label="Continuous coverage" value={form.minContinuousMin} onChange={(v) => set('minContinuousMin', v)} errors={errors} hint={<>{unit('minutes')}: the longest unbroken coverage you need (optional).</>} />
          </>
        )}
        {form.timeMode === 'campaign' && (
          <>
            <Txt path="time.startDate" label="First night" value={form.startDate} onChange={(v) => set('startDate', v)} errors={errors} hint="YYYY-MM-DD." />
            <Txt path="time.endDate" label="Last night" value={form.endDate} onChange={(v) => set('endDate', v)} errors={errors} hint="YYYY-MM-DD, at most 366 nights." />
            <Sel path="time.cadence.kind" tip="cadence" label="Cadence" value={form.cadenceKind} onChange={(v) => set('cadenceKind', v)} errors={errors} options={[['nightly', 'One series per night'], ['interval', 'One point every few minutes']]} />
            {form.cadenceKind === 'interval' && <Txt path="time.cadence.everyMin" label="Every" value={form.everyMin} onChange={(v) => set('everyMin', v)} errors={errors} hint={unit('minutes')} />}
            <Txt path="time.minNights" tip="nights-needed" label="Nights needed" value={form.minNights} onChange={(v) => set('minNights', v)} errors={errors} hint="How many nights an observer must cover." />
            <Txt path="time.minMinutesPerNight" label="Minutes per night" value={form.minMinutesPerNight} onChange={(v) => set('minMinutesPerNight', v)} errors={errors} hint="Optional: observable minutes a night needs to count." />
          </>
        )}
        {form.timeMode === 'asap' && (
          <>
            <Txt path="time.withinHours" label="Start within" value={form.withinHours} onChange={(v) => set('withinHours', v)} errors={errors} hint={<>{unit('hours')} of publishing.</>} />
            <Txt path="time.untilUtc" label="Until" value={form.untilUtc} onChange={(v) => set('untilUtc', v)} errors={errors} hint="UTC, like 2027-03-04T21:30; within 60 days." />
          </>
        )}
      </Group>
      <Group title="Observing constraints">
        <Txt path="constraints.minAltitudeDeg" tip="min-altitude" label="Minimum altitude" value={form.minAltitudeDeg} onChange={(v) => set('minAltitudeDeg', v)} errors={errors} hint={<>{unit('°')} Leave empty to use the airmass, or the horizon.</>} />
        <Txt path="constraints.maxAirmass" tip="airmass" label="Maximum airmass" value={form.maxAirmass} onChange={(v) => set('maxAirmass', v)} errors={errors} hint="Optional, instead of an altitude." />
        <Sel path="constraints.darkness" tip="darkness" label="Darkness" value={form.darkness} onChange={(v) => set('darkness', v)} errors={errors} options={DARKNESS.map((d) => [d, DARKNESS_LABELS[d]] as const)} />
        <Txt path="constraints.moonMinSepDeg" tip="moon-constraints" label="Moon separation" value={form.moonMinSepDeg} onChange={(v) => set('moonMinSepDeg', v)} errors={errors} hint={<>{unit('°')} at least, while the Moon is up (optional).</>} />
        <Txt path="constraints.moonMaxIllumPct" tip="moon-constraints" label="Moon illumination" value={form.moonMaxIllumPct} onChange={(v) => set('moonMaxIllumPct', v)} errors={errors} hint={<>{unit('%')} at most, while the Moon is up (optional).</>} />
      </Group>
      <Group title="Location">
        {!hasPath && !hasRegion && <p className="muted">Add the “Occultation path” or “Region” requirement in the next step to restrict where observers can be.</p>}
        {hasPath && (
          <>
            <Txt path="location.path.centreLine" tip="occultation-path" label="Path centre line" area value={form.pathText} onChange={(v) => set('pathText', v)} errors={errors} hint="Paste latitude, longitude pairs in degrees, one per line, in order along the path (up to 500)." />
            <Txt path="location.path.halfWidthKm" tip="path-half-width" label="Path half-width" value={form.halfWidthKm} onChange={(v) => set('halfWidthKm', v)} errors={errors} hint={unit('km')} />
            <Txt path="location.path.uncertaintyKm" tip="path-uncertainty" label="Path uncertainty" value={form.uncertaintyKm} onChange={(v) => set('uncertaintyKm', v)} errors={errors} hint={<>{unit('km')} (optional)</>} />
          </>
        )}
        {hasRegion && (
          <>
            <Txt path="location.region.latMin" tip="location-region" label="South edge" value={form.latMin} onChange={(v) => set('latMin', v)} errors={errors} hint={unit('° latitude')} />
            <Txt path="location.region.latMax" label="North edge" value={form.latMax} onChange={(v) => set('latMax', v)} errors={errors} hint={unit('° latitude')} />
            <Txt path="location.region.lonMin" label="West edge" value={form.lonMin} onChange={(v) => set('lonMin', v)} errors={errors} hint={<>{unit('° longitude')}: a west edge east of the east edge crosses the antimeridian.</>} />
            <Txt path="location.region.lonMax" label="East edge" value={form.lonMax} onChange={(v) => set('lonMax', v)} errors={errors} hint={unit('° longitude')} />
          </>
        )}
      </Group>
    </Stack>
  );
}

function RequirementsStep({ form, setForm, errors }: { form: Form; setForm: SetForm; errors: Errors }) {
  const [adding, setAdding] = useState<RequirementKey | ''>('');
  const used = new Set(form.requirements.map((q) => q.key));
  const available = ADDABLE_REQUIREMENTS.filter((k) => !used.has(k));
  const patch = (i: number, p: Partial<ReqForm>) => setForm((f) => ({ ...f, requirements: f.requirements.map((q, j) => (j === i ? { ...q, ...p } : q)) }));
  return (
    <Stack gap={3}>
      <p className="muted">
        <strong>Hard</strong> requirements must be met: observers who fail one can’t commit. <strong>Preferred</strong> ones only rank observers higher.
        Values start at the {TEMPLATES[form.scienceCase].label} defaults.<Tip term="requirement-value" />
      </p>
      <Group title="Visibility">
        <p className="muted">{REQ_INFO.visibility.help}</p>
      </Group>
      {form.requirements.map((q, i) => (
        <RequirementRow key={q.key} q={q} index={i} errors={errors} onChange={(p) => patch(i, p)}
          onRemove={() => setForm((f) => ({ ...f, requirements: f.requirements.filter((_, j) => j !== i) }))} />
      ))}
      <div className="cluster gap-2 add-requirement">
        <label>
          Other requirement
          <select value={adding} onChange={(e) => setAdding(e.target.value as RequirementKey | '')}>
            <option value="">Choose…</option>
            {available.map((k) => <option key={k} value={k}>{REQ_INFO[k].label}</option>)}
          </select>
        </label>
        <button
          type="button"
          className="button button-secondary"
          disabled={!adding}
          onClick={() => {
            if (!adding) return;
            setForm((f) => ({ ...f, requirements: [...f.requirements, { key: adding, strength: adding === 'availability' ? 'preferred' : 'hard', v: {}, kinds: [] }] }));
            setAdding('');
          }}
        >
          Add requirement
        </button>
      </div>
    </Stack>
  );
}

function RequirementRow({ q, index, errors, onChange, onRemove }: { q: ReqForm; index: number; errors: Errors; onChange(p: Partial<ReqForm>): void; onRemove(): void }) {
  const info = REQ_INFO[q.key];
  const base = `requirements.${index}.value`;
  const only = q.key === 'availability';
  const setStrength = (s: Strength) => onChange({ strength: s });
  return (
    <Group
      title={info.label}
      actions={<button type="button" className="button button-quiet button-sm" aria-label={`Remove ${info.label}`} onClick={onRemove}>Remove</button>}
    >
      <p className="muted">{info.help}</p>
      {q.key === 'filters' && (
        <>
          <Sel path={`${base}.match`} label="Match" value={q.v.match || 'any-of'} onChange={(v) => onChange({ v: { ...q.v, match: v } })} errors={errors} options={[['any-of', 'Any of these'], ['all-of', 'All of these']]} />
          <fieldset className="field-group" aria-describedby={errors[`${base}.kinds`] ? `${fieldId(`${base}.kinds`)}-error` : undefined}>
            <legend className="field-label">Filters</legend>
            <div className="field-control kinds">
              {['clear', ...FILTER_KINDS].map((k) => (
                <label key={k} className="checkbox">
                  <input
                    type="checkbox"
                    id={k === 'clear' ? fieldId(`${base}.kinds`) : undefined}
                    checked={q.kinds.includes(k)}
                    onChange={(e) => onChange({ kinds: e.target.checked ? [...q.kinds, k] : q.kinds.filter((x) => x !== k) })}
                  />
                  <span>{k === 'clear' ? 'Clear / none' : k}</span>
                </label>
              ))}
              {errors[`${base}.kinds`] && <span id={`${fieldId(`${base}.kinds`)}-error`} className="field-error" role="alert">{errors[`${base}.kinds`]}</span>}
            </div>
          </fieldset>
        </>
      )}
      {info.fields.filter((f) => !(q.key === 'filters' && f.k === 'match')).map((f) => {
        // The filters' match is drawn above, beside the filter list: drawing it twice repeated the control and its id.
        const path = `${base}.${f.k}`;
        if (f.select) {
          return <Sel key={f.k} path={path} label={f.label} value={q.v[f.k] ?? f.select[0]} onChange={(v) => onChange({ v: { ...q.v, [f.k]: v } })} errors={errors} options={f.select.map((o) => [o, o] as const)} />;
        }
        return <Txt key={f.k} path={path} label={f.label} value={q.v[f.k] ?? ''} onChange={(v) => onChange({ v: { ...q.v, [f.k]: v } })} errors={errors} hint={f.unit ? <>{unit(f.unit)}{f.optional ? ' (optional)' : ''}</> : f.optional ? '(optional)' : undefined} />;
      })}
      <fieldset className="field-group strength">
        <legend className="field-label">{info.label} strength<Tip term="requirement-strength" /></legend>
        <div className="field-control cluster gap-3">
          <label className="checkbox">
            <input type="radio" name={`strength-${index}`} checked={q.strength === 'hard'} disabled={only} onChange={() => setStrength('hard')} />
            <span>Hard</span>
          </label>
          <label className="checkbox">
            <input type="radio" name={`strength-${index}`} checked={q.strength === 'preferred'} onChange={() => setStrength('preferred')} />
            <span>Preferred</span>
          </label>
          {only && <span className="field-hint">Availability can only be preferred.</span>}
        </div>
      </fieldset>
    </Group>
  );
}

function ReviewStep({ form, errors, goTo, jump }: { form: Form; errors: Errors; goTo(n: number): void; jump(path: string): void }) {
  const problems = Object.keys(errors);
  const rows = summaryRows(form);
  return (
    <Stack gap={4}>
      {problems.length > 0 ? (
        <section className="error-summary" aria-labelledby="review-problems">
          <h2 id="review-problems">{problems.length === 1 ? '1 problem to fix' : `${problems.length} problems to fix`}</h2>
          <ul>
            {problems.map((p) => (
              <li key={p}>
                {labelOf(p, form)}: {errors[p]}{' '}
                {p.startsWith('requirements.') ? (
                  <button type="button" className="button button-quiet button-sm" onClick={() => jump(p)}>
                    Jump to {labelOf(p, form).split(':')[0]} requirement
                  </button>
                ) : (
                  <button type="button" className="button button-quiet button-sm" onClick={() => goTo(stepOf(p))}>
                    Go to {STEPS[stepOf(p)].label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p role="status" className="muted">Everything checks out.</p>
      )}
      {rows.map((s) => (
        <Group key={s.title} title={s.title} actions={<button type="button" className="button button-quiet button-sm" onClick={() => goTo(s.step)}>Edit {s.title.toLowerCase()}</button>}>
          <dl className="capability">
            {s.rows.map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
        </Group>
      ))}
    </Stack>
  );
}

