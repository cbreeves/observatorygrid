// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ApiError } from '../auth/api';
import { OBSERVER_VISIBLE_FIELDS, RESEARCHER_NOTICE, REVIEWER_ONLY_FIELDS } from '../legal/researcherNotice';
import type { ApplicationResponse, ApplicationView, NextSteps } from './types';

type Call = { path: string; method: string; body?: Record<string, unknown> };
let calls: Call[];
let response: ApplicationResponse;
let failNext: ApiError | null;
let failGet: boolean;
let authStatus: string;

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    status: authStatus,
    call: async (path: string, init: { method?: string; body?: Record<string, unknown> } = {}) => {
      calls.push({ path, method: init.method ?? 'GET', body: init.body });
      if (!init.method && failGet) {
        failGet = false;
        throw new ApiError(500, 'error', 'Could not load it.');
      }
      if (init.method && failNext) {
        const e = failNext;
        failNext = null;
        throw e;
      }
      return response;
    },
  }),
}));

// The form's rules come from shared/ (also the API's); this wrapper only records the calls.
const validated = vi.hoisted(() => ({ inputs: [] as Record<string, unknown>[] }));
vi.mock('../../../shared/researcher-application', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/researcher-application')>();
  return {
    ...actual,
    validateApplication: (input: Record<string, unknown>) => {
      validated.inputs.push(input);
      return actual.validateApplication(input);
    },
  };
});

import { INSTITUTION_KINDS, POSITIONS, validateApplication } from '../../../shared/researcher-application';
import ResearcherPage from './ResearcherPage';
import ResearcherStatusLine from './ResearcherStatusLine';

const FORM = {
  institution: 'Example University', institutionKind: 'university', country: 'GB', department: 'Astrophysics group',
  institutionWebsite: 'https://example.org', position: 'phd_student', title: 'Ms', orcid: '0000-0002-1825-0097',
  supervisor: 'Secret Supervisor', links: ['https://arxiv.org/a/example'], researchAreas: ['exoplanets', 'variable_stars'],
  nearTermGoals: 'Transit timing of hot Jupiters. '.repeat(4), longTermGoals: 'A long-baseline survey.',
  observationKinds: ['imaging'], notesForReviewers: 'Secret note',
} as const;

const NEXT: NextSteps = { canSubmitNew: false, canEdit: false, canWithdraw: false, canSubmitAfter: null, banned: false, isResearcher: false };
const app = (o: Partial<ApplicationView>): ApplicationView => ({
  id: 'a1', status: 'pending', version: 1, submittedAt: '2026-12-01T10:00:00Z', decidedAt: null, withdrawnAt: null,
  noticeVersion: RESEARCHER_NOTICE.version, resubmission: null, message: null, form: { ...FORM } as never, ...o,
});
const set = (current: ApplicationView | null, next: Partial<NextSteps>) => {
  response = { applicant: { name: 'Ada Lovelace', email: 'ada@example.org' }, noticeVersion: RESEARCHER_NOTICE.version, current, next: { ...NEXT, ...next } };
};

const view = async () => {
  render(<MemoryRouter><ResearcherPage /></MemoryRouter>);
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
};

beforeEach(() => {
  calls = [];
  failNext = null;
  failGet = false;
  authStatus = 'signedIn';
  set(null, { canSubmitNew: true });
});
afterEach(cleanup);

const fillRequired = () => {
  fireEvent.change(screen.getByLabelText(/Kind of institution/), { target: { value: 'university' } });
  fireEvent.change(screen.getByLabelText(/Institution or organisation/), { target: { value: 'Example University' } });
  fireEvent.change(screen.getByLabelText(/^Country/), { target: { value: 'GB' } });
  fireEvent.change(screen.getByLabelText(/^Position/), { target: { value: 'phd_student' } });
  fireEvent.click(screen.getByLabelText('Exoplanets and transits'));
  fireEvent.change(screen.getByLabelText(/Near-term goals/), { target: { value: 'y'.repeat(120) } });
  fireEvent.change(screen.getByLabelText(/Long-term goals/), { target: { value: 'Long.' } });
};
const tick = () => {
  fireEvent.click(screen.getByLabelText(/I have read and accept/));
  fireEvent.click(screen.getByLabelText(/The information above is accurate/));
};

describe('the form', () => {
  test('shows read-only name and email, the legend, markers, counts, notice link and version', async () => {
    await view();
    expect(screen.getByText('Ada Lovelace')).toBeTruthy();
    expect(screen.getByText('ada@example.org')).toBeTruthy();
    expect(screen.getByText(/shown to observers matched to your requests; never listed publicly/)).toBeTruthy();
    expect(screen.getAllByText('0 / 1500', { selector: '.count' })).toHaveLength(2);
    expect(screen.getByText('0 / 1000', { selector: '.count' })).toBeTruthy();
    const link = within(screen.getByLabelText(/I have read and accept/).closest('label')!).getByRole('link', { name: /Researcher Privacy Notice/ });
    expect(link.getAttribute('href')).toBe('/privacy/researchers');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText(`(version ${RESEARCHER_NOTICE.version})`)).toBeTruthy();
    // 13 observer fields are marked; the two reviewers-only ones are not.
    expect(screen.getByLabelText(/Supervisor or PI/).closest('.field')!.textContent).not.toContain('shown to observers');
    expect(screen.getByLabelText(/Anything else reviewers/).closest('.field')!.textContent).not.toContain('shown to observers');
    expect(screen.getByLabelText(/^Position/).closest('.field')!.textContent).toContain('shown to observers');
  });

  test('the submit button is in the last group footer, and every 👁 marker is inside its label', async () => {
    await view();
    const submit = screen.getByRole('button', { name: 'Submit application' });
    expect(submit.closest('.group-footer')).toBeTruthy();
    expect(submit.closest('form')!.querySelectorAll('.group-footer')).toHaveLength(1);
    const markers = [...document.querySelectorAll('.application-form .field-marker')];
    expect(markers).toHaveLength(13);
    for (const m of markers) expect(m.closest('label, legend')).toBeTruthy();
    // The marker is inline after the label text, not on a line of its own.
    expect(screen.getByLabelText(/^Position/).closest('.field')!.querySelector('label .field-marker')).toBeTruthy();
  });

  test('independent researcher: the institution label becomes "Affiliation, if any" and is optional', async () => {
    await view();
    fireEvent.change(screen.getByLabelText(/Kind of institution/), { target: { value: 'independent' } });
    expect(screen.getByLabelText(/Affiliation, if any/)).toBeTruthy();
  });

  test('errors are linked to their fields; nothing is sent while invalid', async () => {
    await view();
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    const country = screen.getByLabelText(/^Country/);
    expect(country.getAttribute('aria-invalid')).toBe('true');
    const errId = country.getAttribute('aria-describedby')!;
    expect(document.getElementById(errId)!.textContent).toBe('This is required.');
    fireEvent.change(screen.getByLabelText(/ORCID/), { target: { value: '0000-0002-1825-0098' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    expect(document.getElementById(screen.getByLabelText(/ORCID/).getAttribute('aria-describedby')!.split(' ').pop()!)!.textContent).toMatch(/check character/);
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  test('the form uses the shared rules (shared/researcher-application.ts): its lists, and its validation', async () => {
    await view();
    const options = (label: RegExp) => [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.textContent).filter((t) => t && !/choose|select/i.test(t));
    expect(options(/Kind of institution/)).toEqual(Object.values(INSTITUTION_KINDS));
    expect(options(/^Position/)).toEqual(Object.values(POSITIONS));
    fillRequired();
    fireEvent.change(screen.getByLabelText(/ORCID/), { target: { value: '0000-0002-1825-0098' } });
    validated.inputs = [];
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    expect(validated.inputs).toHaveLength(1);
    const result = validateApplication(validated.inputs[0]);
    expect(result.ok ? {} : result.errors).toEqual({ orcid: 'invalid' });
    expect(screen.getByLabelText(/ORCID/).getAttribute('aria-invalid')).toBe('true');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  test('both boxes are required, then the submit carries the notice version', async () => {
    await view();
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    expect(screen.getByText('Both boxes must be ticked to submit.')).toBeTruthy();
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.path).toBe('/researcher/application');
    expect(post.body).toMatchObject({ noticeVersion: RESEARCHER_NOTICE.version, confirmAccurate: true, country: 'GB', links: [] });
  });

  test('a 409 for an old notice version shows the message and keeps all input', async () => {
    await view();
    fillRequired();
    fireEvent.change(screen.getByLabelText(/Title, as you/), { target: { value: 'Dr' } });
    tick();
    failNext = new ApiError(409, 'notice_changed', 'server text');
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The Researcher Privacy Notice has changed; please review it');
    expect((screen.getByLabelText(/Title, as you/) as HTMLInputElement).value).toBe('Dr');
    expect((screen.getByLabelText(/Near-term goals/) as HTMLTextAreaElement).value).toBe('y'.repeat(120));
    expect((screen.getByLabelText(/^Country/) as HTMLSelectElement).value).toBe('GB');
  });

  test('other errors and server field errors are shown in place with input kept', async () => {
    await view();
    fillRequired();
    tick();
    failNext = new ApiError(400, 'invalid_application', 'Some answers need attention.', false, { fields: { orcid: 'invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    await waitFor(() => expect(screen.getByLabelText(/ORCID/).getAttribute('aria-invalid')).toBe('true'));
    expect((screen.getByLabelText(/Long-term goals/) as HTMLTextAreaElement).value).toBe('Long.');
    failNext = new ApiError(500, 'error', 'Something went wrong. Please try again.');
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    expect((await screen.findAllByText('Something went wrong. Please try again.')).length).toBeGreaterThan(0);
    expect((screen.getByLabelText(/Long-term goals/) as HTMLTextAreaElement).value).toBe('Long.');
  });

  test('never touches browser storage', async () => {
    const spies = [
      vi.spyOn(Storage.prototype, 'setItem'), vi.spyOn(Storage.prototype, 'getItem'), vi.spyOn(Storage.prototype, 'removeItem'),
    ];
    const cookie = vi.spyOn(document, 'cookie', 'set');
    await view();
    fillRequired();
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Submit application' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(cookie).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  test('leaving with unsaved input asks first, and only then', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<MemoryRouter><ResearcherPage /></MemoryRouter>);
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
    const link = screen.getByRole('link', { name: /profile/ });
    fireEvent.click(link);
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Title, as you/), { target: { value: 'Dr' } });
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(link);
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });
});

describe('states (design §8)', () => {
  test('signed out: sent to sign in', () => {
    authStatus = 'signedOut';
    render(<MemoryRouter><ResearcherPage /></MemoryRouter>);
    expect(screen.queryByRole('heading', { name: 'Researcher status' })).toBeNull();
  });

  test('no application and withdrawn: the form', async () => {
    await view();
    expect(screen.getByRole('button', { name: 'Submit application' })).toBeTruthy();
    cleanup();
    set(app({ status: 'withdrawn' }), { canSubmitNew: true });
    await view();
    expect(screen.getByRole('button', { name: 'Submit application' })).toBeTruthy();
  });

  test('pending: date, read-only copy, and Withdraw with confirmation', async () => {
    set(app({}), { canWithdraw: true });
    await view();
    expect(screen.getByText(/Submitted on December 1, 2026; we'll email you/)).toBeTruthy();
    expect(screen.getByText('Example University')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Submit|Resubmit/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw application' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, withdraw' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/researcher/application/withdraw' && c.method === 'POST')).toBe(true));
  });

  test('approved: the preview lists exactly the §2 observer fields and nothing reviewers-only', async () => {
    set(app({ status: 'approved' }), { isResearcher: true });
    await view();
    expect(screen.getByText("You're an approved researcher")).toBeTruthy();
    const preview = screen.getByLabelText('What observers see');
    const labels = [...preview.querySelectorAll('dt')].map((e) => e.textContent);
    expect(labels).toEqual([...OBSERVER_VISIBLE_FIELDS]);
    expect(labels).toHaveLength(13);
    expect(preview.textContent).not.toContain('Secret Supervisor');
    expect(preview.textContent).not.toContain('Secret note');
    expect(preview.textContent).not.toContain('ada@example.org');
    for (const f of REVIEWER_ONLY_FIELDS) expect(labels).not.toContain(f);
    expect(within(preview).getByText('Example University')).toBeTruthy();
    expect(within(preview).getByText('Exoplanets and transits, Variable stars')).toBeTruthy();
    expect(within(preview).getByRole('link', { name: 'https://orcid.org/0000-0002-1825-0097' }).getAttribute('rel')).toContain('noopener');
  });

  test('rejected, editable: message, prefilled form, Resubmit (PUT)', async () => {
    set(app({ status: 'rejected', message: 'Please say more about your goals.', resubmission: { option: 'edit' } }), { canEdit: true });
    await view();
    expect(screen.getByText('Please say more about your goals.')).toBeTruthy();
    expect((screen.getByLabelText(/Institution or organisation/) as HTMLInputElement).value).toBe('Example University');
    expect((screen.getByLabelText(/Supervisor or PI/) as HTMLInputElement).value).toBe('Secret Supervisor');
    tick();
    fireEvent.click(screen.getByRole('button', { name: 'Resubmit application' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ noticeVersion: RESEARCHER_NOTICE.version, institution: 'Example University' });
  });

  test('rejected, after a date: message and the date, no form', async () => {
    set(app({ status: 'rejected', message: 'Not enough detail.', resubmission: { option: 'after', after: '2027-02-01T00:00:00Z' } }), { canSubmitAfter: '2027-02-01T00:00:00Z' });
    await view();
    expect(screen.getByText('Not enough detail.')).toBeTruthy();
    expect(screen.getByText(/You can apply again from (January 31|February 1), 2027/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Submit|Resubmit/ })).toBeNull();
  });

  test('rejected, banned, no message: the plain statement and no form', async () => {
    set(app({ status: 'rejected', resubmission: { option: 'banned' } }), { banned: true });
    await view();
    expect(screen.getByText("You can't submit further applications.")).toBeTruthy();
    expect(screen.queryByText('Message from the reviewer')).toBeNull();
    expect(screen.queryByRole('button', { name: /Submit|Resubmit/ })).toBeNull();
  });

  test('resubmit is offered only when allowed', async () => {
    for (const [current, next] of [
      [app({ status: 'pending' }), { canWithdraw: true }],
      [app({ status: 'rejected', resubmission: { option: 'banned' } }), { banned: true }],
      [app({ status: 'rejected', resubmission: { option: 'after', after: '2099-01-01T00:00:00Z' } }), { canSubmitAfter: '2099-01-01T00:00:00Z' }],
      [app({ status: 'approved' }), { isResearcher: true }],
    ] as [ApplicationView, Partial<NextSteps>][]) {
      set(current, next);
      await view();
      expect(screen.queryByRole('button', { name: 'Resubmit application' })).toBeNull();
      cleanup();
    }
    // Rejected with a waiting period that has ended: a new application, a POST, not a resubmit.
    set(app({ status: 'rejected', resubmission: { option: 'after', after: '2020-01-01T00:00:00Z' } }), { canSubmitNew: true });
    await view();
    expect(screen.getByRole('button', { name: 'Submit application' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resubmit application' })).toBeNull();
  });

  test('a load error is shown with a retry', async () => {
    failGet = true;
    render(<MemoryRouter><ResearcherPage /></MemoryRouter>);
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load it.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Submit application' })).toBeTruthy();
  });
});

describe('profile line', () => {
  test('hidden while the researchers flag is off', () => {
    // The auth mock grants no features, so the profile.researcher nav item is absent (T-029).
    render(<MemoryRouter><ResearcherStatusLine /></MemoryRouter>);
    expect(screen.queryByText('Researcher status')).toBeNull();
  });
});
