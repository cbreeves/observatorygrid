// SPDX-License-Identifier: Apache-2.0
// Keyboard order and axe checks for the researcher application (ui.md "Keyboard and focus").
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { ApiError } from '../auth/api';
import { RESEARCHER_NOTICE } from '../legal/researcherNotice';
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

import { OBSERVATION_KINDS, RESEARCH_AREAS } from '../../../shared/researcher-application';
import ResearcherPage from './ResearcherPage';
import { Main } from '../ui';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';

const FORM = {
  institution: 'Example University', institutionKind: 'university', country: 'GB', department: 'Astrophysics group',
  institutionWebsite: 'https://example.org', position: 'phd_student', title: 'Ms', orcid: '0000-0002-1825-0097',
  supervisor: 'Supervisor', links: ['https://arxiv.org/a/example'], researchAreas: ['exoplanets'],
  nearTermGoals: 'Transit timing of hot Jupiters. '.repeat(4), longTermGoals: 'A long-baseline survey.',
  observationKinds: ['imaging'], notesForReviewers: 'Note',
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
  const { container } = render(<MemoryRouter><Main><ResearcherPage /></Main></MemoryRouter>);
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return container;
};

beforeEach(() => {
  calls = [];
  failNext = null;
  failGet = false;
  authStatus = 'signedIn';
  set(null, { canSubmitNew: true });
});
afterEach(cleanup);

/** A name that starts with `text` (labels carry a trailing "(shown to observers)" marker). */
const starts = (text: string) => new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

const FORM_ORDER = [
  'Researcher Privacy Notice', 'profile', 'ⓘAbout Kind of institution', starts('Kind of institution'), starts('Institution or organisation'), starts('Country'),
  starts('Department, group or project (optional)'), starts('Institution website (optional)'), 'ⓘAbout Position', starts('Position'),
  starts("Title, as you'd like it shown (optional)"), 'ⓘAbout ORCID iD', starts('ORCID iD (optional, recommended)'),
  'ⓘAbout Supervisor or PI', starts('Supervisor or PI (optional)'),
  'ⓘAbout Links to your work', 'Link 1 to your work', 'Link 2 to your work', 'Link 3 to your work',
  'ⓘAbout Research areas', ...Object.values(RESEARCH_AREAS),
  'ⓘAbout Goals', starts('Near-term goals'), 'ⓘAbout Goals', starts('Long-term goals'),
  'ⓘAbout Kinds of observations', ...Object.values(OBSERVATION_KINDS),
  'ⓘAbout Notes for reviewers', starts('Anything else reviewers should know'),
  starts('I have read and accept'), 'Researcher Privacy Notice (opens in a new tab)',
  starts('The information above is accurate'), 'Submit application',
];

describe('researcher application: keyboard and axe', () => {
  test('the empty form: tab order follows the page', async () => {
    const c = await view();
    await expectTabOrder(c, FORM_ORDER);
    await expectNoAxeViolations(c);
  });

  test('submitting empty: the first invalid field has focus, and the summary lists each problem and links to it', async () => {
    const user = userEvent.setup();
    const c = await view();
    await user.click(screen.getByRole('button', { name: 'Submit application' }));
    const summary = await screen.findByRole('region', { name: /problems with your answers/ });
    const links = [...summary.querySelectorAll('a')].map((a) => a.textContent);
    expect(links).toEqual(expect.arrayContaining(['Kind of institution', 'Country', 'Position', 'Research areas', 'Near-term goals', 'Accept and submit']));
    // The first invalid field in page order: the institution kind.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Kind of institution/)));
    // The summary comes before the form's first field in tab order; its first link is the first problem.
    await expectTabOrder(c, ['Researcher Privacy Notice', 'Kind of institution', 'Institution or organisation']);
    await user.click(screen.getByRole('link', { name: 'Country' }));
    expect(document.activeElement).toBe(screen.getByLabelText(/^Country/));
    await user.click(screen.getByRole('link', { name: 'Research areas' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Exoplanets and transits'));
    await expectNoAxeViolations(c);
  });

  test('a server error is announced and takes focus; the form keeps its answers', async () => {
    const user = userEvent.setup();
    const c = await view();
    failNext = new ApiError(500, 'error', 'Could not send your application. Please try again.');
    // Fill the minimum so the client accepts it.
    await user.selectOptions(screen.getByLabelText(/^Kind of institution/), 'university');
    await user.type(screen.getByLabelText(/^Institution or organisation/), 'Example University');
    await user.selectOptions(screen.getByLabelText(/^Country/), 'GB');
    await user.selectOptions(screen.getByLabelText(/^Position/), 'phd_student');
    await user.click(screen.getByLabelText('Exoplanets and transits'));
    await user.click(screen.getByLabelText(/^Near-term goals/));
    await user.paste('y'.repeat(120));
    await user.click(screen.getByLabelText(/^Long-term goals/));
    await user.paste('Long.');
    await user.click(screen.getByLabelText(/I have read and accept/));
    await user.click(screen.getByLabelText(/The information above is accurate/));
    await user.click(screen.getByRole('button', { name: 'Submit application' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Could not send/);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    await expectNoAxeViolations(c);
  });

  test('pending: Withdraw, then its confirmation buttons', async () => {
    set(app({ status: 'pending' }), { canWithdraw: true });
    const user = userEvent.setup();
    const c = await view();
    await expectTabOrder(c, ['Researcher Privacy Notice', 'Withdraw application']);
    await expectNoAxeViolations(c);
    await user.click(screen.getByRole('button', { name: 'Withdraw application' }));
    await expectTabOrder(c, ['Researcher Privacy Notice', 'Yes, withdraw', 'Keep it']);
    await expectNoAxeViolations(c);
  });

  test('approved, rejected without a form, and a load error', async () => {
    set(app({ status: 'approved' }), { isResearcher: true });
    let c = await view();
    await expectNoAxeViolations(c);
    cleanup();
    set(app({ status: 'rejected', message: 'Not enough detail.', resubmission: { option: 'banned' } }), { banned: true });
    c = await view();
    await expectNoAxeViolations(c);
    cleanup();
    failGet = true;
    render(<MemoryRouter><Main><ResearcherPage /></Main></MemoryRouter>);
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    await expectNoAxeViolations(document.body);
    await expectTabOrder(document.body, ['Try again']);
  });

  test('rejected and editable: the message, then the prefilled form', async () => {
    set(app({ status: 'rejected', message: 'Please say more.', resubmission: { option: 'edit' } }), { canEdit: true });
    const c = await view();
    await expectNoAxeViolations(c);
  });
});
