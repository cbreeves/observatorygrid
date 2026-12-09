// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ApiError } from '../auth/api';

type Call = { path: string; method: string; body?: unknown };
let calls: Call[];
let routes: Record<string, (c: Call) => unknown>;
let auth: { permissions: string[]; features: string[] };

// `call` is stable between renders, as in the real AuthContext (effects depend on it).
const call = vi.hoisted(() => vi.fn());
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    sub: 'sub-me',
    status: 'signedIn',
    ready: true,
    permissions: auth.permissions,
    features: auth.features,
    has: (p: string) => auth.permissions.includes(p),
    call,
  }),
}));
vi.mock('./usage/Chart', () => ({ default: () => null }));

import AdminPage from './AdminPage';
import ResearchersTab from './ResearchersTab';
import PendingCount from '../components/PendingCount';

const FORM = {
  institution: 'Example University',
  institutionKind: 'university',
  country: 'GB',
  institutionWebsite: 'https://example.edu/',
  position: 'postdoc',
  orcid: '0000-0002-1825-0097',
  supervisor: 'Dr Who',
  links: ['https://arxiv.org/a/example'],
  researchAreas: ['exoplanets'],
  nearTermGoals: 'Observe transits',
  longTermGoals: 'Map the sky',
  observationKinds: ['imaging'],
  notesForReviewers: 'Hello reviewers',
};
const listItem = (o: object = {}) => ({ id: 'a1', status: 'pending', name: 'Alice Example', institution: 'Example University', institutionKind: 'university', position: 'postdoc', submittedAt: '2026-12-01T10:00:00.000Z', version: 2, mine: false, ...o });
const detail = (o: { app?: object; extra?: object } = {}) => ({
  application: { id: 'a1', status: 'pending', version: 2, createdAt: '2026-12-01T10:00:00.000Z', submittedAt: '2026-12-02T10:00:00.000Z', decidedAt: null, withdrawnAt: null, resubmission: null, noticeVersion: '2026-12-draft', noticeAcceptedAt: '2026-12-02T10:00:00.000Z', form: FORM, decisions: [], name: 'Alice Example', mine: false, ...o.app },
  applicant: { sub: 'sub-a', name: 'Alice Example', email: 'alice@example.test' },
  versions: [
    { version: 1, submittedAt: '2026-12-01T10:00:00.000Z', noticeVersion: '2026-12-draft', noticeAcceptedAt: '2026-12-01T10:00:00.000Z', form: { ...FORM, nearTermGoals: 'Old goals' }, current: false },
    { version: 2, submittedAt: '2026-12-02T10:00:00.000Z', noticeVersion: '2026-12-draft', noticeAcceptedAt: '2026-12-02T10:00:00.000Z', form: FORM, current: true },
  ],
  changedSinceLastRejection: { rejectedVersion: 1, fields: ['nearTermGoals'] },
  otherApplications: [],
  account: { createdAt: '2026-01-01T00:00:00.000Z', ageDays: 340, emailVerified: true, mfaEnabled: false, signInMethod: 'password', isResearcher: false },
  ...o.extra,
});

beforeEach(() => {
  calls = [];
  call.mockImplementation(async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const c = { path, method: init.method ?? 'GET', body: init.body };
    calls.push(c);
    const h = routes[`${c.method} ${path}`];
    if (!h) throw new Error(`unexpected ${c.method} ${path}`);
    return h(c);
  });
  auth = { permissions: ['authenticated', 'researchers:review'], features: ['researchers'] };
  routes = {
    'GET /researcher-applications?limit=1': () => ({ applications: [], cursor: null, pendingCount: 3 }),
    'GET /researcher-applications?status=pending': () => ({ applications: [listItem()], cursor: null, pendingCount: 3 }),
    'GET /researcher-applications/a1': () => detail(),
    // Stands in for the API's rendering (api/src/lib/researcher-email.ts); the tab must show it as is.
    'POST /researcher-applications/a1/email-preview': (c) => apiPreview(c.body as Record<string, unknown>),
  };
});
afterEach(cleanup);

/** A recognisable rendering of the draft, so a test can tell the tab shows the API's answer. */
const apiPreview = (draft: Record<string, unknown>) => ({
  subject: `API subject: ${String(draft.decision)}`,
  text: `API text for ${JSON.stringify(draft)}\n`,
});
const previews = () => calls.filter((c) => c.path === '/researcher-applications/a1/email-preview');
const decisionPost = () => calls.find((c) => c.path === '/researcher-applications/a1/decision');

const open = async () => {
  render(<ResearchersTab />);
  fireEvent.click(await screen.findByRole('button', { name: /Review/ }));
  await screen.findByText('Answers');
};
const dialog = () => screen.getByRole('dialog');

test('tab and count are shown only with the permission and the flag', async () => {
  const view = () => render(<MemoryRouter><AdminPage /><PendingCount /></MemoryRouter>);
  view();
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Researchers']);
  expect(await screen.findByLabelText(/3 pending researcher applications/i)).toBeTruthy();
  cleanup();

  for (const a of [{ permissions: ['authenticated', 'researchers:review'], features: [] }, { permissions: ['authenticated'], features: ['researchers'] }]) {
    auth = a;
    calls = [];
    view();
    expect(screen.queryByRole('tab', { name: 'Researchers' })).toBeNull();
    expect(screen.queryByLabelText(/pending researcher/i)).toBeNull();
    expect(calls).toEqual([]);
    cleanup();
  }
});

test('the queue is requested by status and shows name, institution, position and waiting time', async () => {
  render(<ResearchersTab />);
  const row = (await screen.findByRole('cell', { name: 'Alice Example' })).closest('tr')!;
  expect(within(row).getByText('Example University')).toBeTruthy();
  expect(within(row).getByText('Postdoctoral researcher')).toBeTruthy();
  expect(calls[0].path).toBe('/researcher-applications?status=pending');
});

test('detail shows groups, 👁 markers, safe links, account facts, notice version and what changed', async () => {
  await open();
  const answers = document.querySelector('.review-answers') as HTMLElement;
  expect(within(answers).getAllByText(/👁 shown to observers/).length).toBeGreaterThan(0);
  expect(within(answers).getAllByText('reviewers only').length).toBe(2);
  for (const name of ['https://example.edu/', '0000-0002-1825-0097', 'https://arxiv.org/a/example']) {
    const a = within(answers).getByRole('link', { name });
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  }
  expect(within(answers).getByRole('link', { name: '0000-0002-1825-0097' }).getAttribute('href')).toBe('https://orcid.org/0000-0002-1825-0097');
  expect(screen.getByText(/MFA off/)).toBeTruthy();
  expect(screen.getByText('2026-12-draft', { selector: 'code' })).toBeTruthy();
  const changed = answers.querySelectorAll('[data-changed]');
  expect(changed).toHaveLength(1);
  expect(changed[0].textContent).toContain('Near-term goals');
  expect(screen.getByText(/Version 1/)).toBeTruthy();
});

test('a non-https link is not made clickable', async () => {
  routes['GET /researcher-applications/a1'] = () => detail({ app: { form: { ...FORM, links: ['javascript:alert(1)'], institutionWebsite: undefined } } });
  await open();
  expect(screen.queryByRole('link', { name: /javascript/ })).toBeNull();
});

test('approve: confirmation names the effect and the request carries the version', async () => {
  routes['POST /researcher-applications/a1/decision'] = () => detail({ app: { status: 'approved' } });
  await open();
  fireEvent.change(screen.getByLabelText(/Internal note/), { target: { value: 'checked ORCID' } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve…' }));
  expect(within(dialog()).getByText('Alice Example will become a researcher.')).toBeTruthy();
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(decisionPost()).toBeTruthy());
  expect(decisionPost()).toEqual({ path: '/researcher-applications/a1/decision', method: 'POST', body: { decision: 'approve', version: 2, note: 'checked ORCID' } });
});

test('reject: each resubmission option has its own confirmation text and body', async () => {
  routes['POST /researcher-applications/a1/decision'] = () => detail({ app: { status: 'rejected' } });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
  try {
    await open();
    fireEvent.click(screen.getByLabelText('Reject'));
    fireEvent.change(screen.getByLabelText(/Message to the applicant/), { target: { value: 'Please add detail' } });

    const attempt = async (expectText: string, body: object) => {
      calls = calls.filter((c) => c.method === 'GET');
      fireEvent.click(screen.getByRole('button', { name: 'Reject…' }));
      expect(within(dialog()).getByText(expectText)).toBeTruthy();
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Reject' }));
      await waitFor(() => expect(decisionPost()).toBeTruthy());
      expect(decisionPost()!.body).toEqual({ decision: 'reject', message: 'Please add detail', version: 2, ...body });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    await attempt('Alice Example can edit and resubmit.', { resubmission: 'edit' });

    fireEvent.click(screen.getByLabelText(/May submit a new application after/));
    fireEvent.change(screen.getByLabelText('Days'), { target: { value: '30' } });
    await attempt('Alice Example can apply again from 8 January 2027.', { resubmission: 'after_days', days: 30 });

    fireEvent.click(screen.getByLabelText('Banned from resubmission'));
    await attempt("Alice Example can't apply again.", { resubmission: 'banned' });
  } finally {
    vi.useRealTimers();
  }
});

test('the email preview is the API\'s rendering of the draft, asked for once typing stops', async () => {
  await open();
  // Approve is the starting draft.
  await waitFor(() => expect(document.querySelector('.review-email')?.textContent).toBe(apiPreview({ decision: 'approve' }).text));
  expect(screen.getByText('Subject: API subject: approve')).toBeTruthy();
  expect(previews().every((c) => c.method === 'POST')).toBe(true);

  fireEvent.click(screen.getByLabelText('Reject'));
  fireEvent.change(screen.getByLabelText(/Internal note/), { target: { value: 'SECRET-NOTE' } });
  for (const value of ['A', 'Ad', 'Add a link to your work']) fireEvent.change(screen.getByLabelText(/Message to the applicant/), { target: { value } });
  const draft = { decision: 'reject', resubmission: 'edit', message: 'Add a link to your work' };
  await waitFor(() => expect(document.querySelector('.review-email')!.textContent).toBe(apiPreview(draft).text));
  expect(screen.getByText('Subject: API subject: reject')).toBeTruthy();
  // Debounced: no request for the half-typed message; the internal note is never sent for a preview.
  expect(previews().map((c) => c.body)).not.toContainEqual({ ...draft, message: 'A' });
  expect(previews().map((c) => c.body)).not.toContainEqual({ ...draft, message: 'Ad' });
  expect(JSON.stringify(previews())).not.toContain('SECRET-NOTE');

  fireEvent.click(screen.getByLabelText(/May submit a new application after/));
  fireEvent.change(screen.getByLabelText('Days'), { target: { value: '10' } });
  await waitFor(() => expect(previews().at(-1)!.body).toEqual({ decision: 'reject', resubmission: 'after_days', days: 10, message: 'Add a link to your work' }));
  fireEvent.click(screen.getByLabelText('Banned from resubmission'));
  fireEvent.change(screen.getByLabelText(/Message to the applicant/), { target: { value: '   ' } });
  await waitFor(() => expect(previews().at(-1)!.body).toEqual({ decision: 'reject', resubmission: 'banned' }));
  await waitFor(() => expect(document.querySelector('.review-email')!.textContent).toBe(apiPreview({ decision: 'reject', resubmission: 'banned' }).text));
});

test('the site keeps no copy of the email: the preview waits for the API, and says so when it fails', async () => {
  let fail = false;
  routes['POST /researcher-applications/a1/email-preview'] = (c) => {
    if (fail) throw new ApiError(500, 'error', 'The preview could not be loaded.');
    return apiPreview(c.body as Record<string, unknown>);
  };
  await open();
  expect(screen.getByText('Loading the preview…')).toBeTruthy();
  expect(document.querySelector('.review-email')).toBeNull();
  await waitFor(() => expect(document.querySelector('.review-email')).not.toBeNull());
  fail = true;
  fireEvent.click(screen.getByLabelText('Reject'));
  expect(await screen.findByText(/The preview could not be loaded\./)).toBeTruthy();
  expect(document.querySelector('.review-email')).toBeNull();
});

test('change resubmission terms on a rejected application', async () => {
  routes['GET /researcher-applications/a1'] = () => detail({ app: { status: 'rejected', resubmission: { option: 'banned' } } });
  routes['PUT /researcher-applications/a1/resubmission'] = () => detail({ app: { status: 'rejected' } });
  await open();
  expect(screen.queryByRole('button', { name: 'Approve…' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Change resubmission terms' }));
  fireEvent.click(screen.getByLabelText('May edit and resubmit'));
  fireEvent.click(screen.getByRole('button', { name: 'Change terms…' }));
  expect(within(dialog()).getByText('Alice Example can edit and resubmit.')).toBeTruthy();
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Change terms' }));
  await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeTruthy());
  expect(calls.find((c) => c.method === 'PUT')).toEqual({ path: '/researcher-applications/a1/resubmission', method: 'PUT', body: { resubmission: 'edit' } });
});

test('your own application shows no decision or terms buttons', async () => {
  routes['GET /researcher-applications/a1'] = () => detail({ app: { mine: true } });
  await open();
  expect(screen.getByText(/your own application/i)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Approve|Reject|Change/ })).toBeNull();
  cleanup();
  routes['GET /researcher-applications/a1'] = () => detail({ app: { mine: true, status: 'rejected', resubmission: { option: 'edit' } } });
  await open();
  expect(screen.queryByRole('button', { name: /Change/ })).toBeNull();
});

test('a 409 reloads the application, says why, and refreshes the queue and the count', async () => {
  let loads = 0;
  routes['GET /researcher-applications/a1'] = () => (loads++ === 0 ? detail() : detail({ app: { status: 'approved' } }));
  routes['POST /researcher-applications/a1/decision'] = () => {
    throw new ApiError(409, 'not_pending', 'This application is approved, not waiting for a decision.');
  };
  await open();
  const before = calls.filter((c) => c.path.startsWith('/researcher-applications?')).length;
  fireEvent.click(screen.getByRole('button', { name: 'Approve…' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Approve' }));
  expect(await screen.findByText(/This application is approved, not waiting for a decision\. The application has been reloaded\./)).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve…' })).toBeNull());
  expect(loads).toBe(2);
  expect(calls.filter((c) => c.path.startsWith('/researcher-applications?')).length).toBeGreaterThan(before);
});

test('the header count is fetched again after a decision', async () => {
  routes['POST /researcher-applications/a1/decision'] = () => detail({ app: { status: 'approved' } });
  render(<MemoryRouter><PendingCount /><ResearchersTab /></MemoryRouter>);
  await screen.findByLabelText(/3 pending/);
  const countCalls = () => calls.filter((c) => c.path === '/researcher-applications?limit=1').length;
  expect(countCalls()).toBe(1);
  fireEvent.click(await screen.findByRole('button', { name: /Review/ }));
  await screen.findByText('Answers');
  fireEvent.click(screen.getByRole('button', { name: 'Approve…' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(countCalls()).toBe(2));
});

test('the queue filter sits in a Toolbar above a compact table', async () => {
  render(<ResearchersTab />);
  const row = (await screen.findByRole('cell', { name: 'Alice Example' })).closest('table')!;
  expect(row.classList.contains('table')).toBe(true);
  expect(screen.getByLabelText('Status').closest('.toolbar')).not.toBeNull();
});

test('an applicant in a role that excludes researcher: shown, and approve is disabled with the reason; reject still works', async () => {
  routes['GET /researcher-applications/a1'] = () =>
    detail({ extra: { account: { createdAt: null, ageDays: 3, emailVerified: true, mfaEnabled: true, signInMethod: 'password', isResearcher: false, researcherExcludedBy: ['admin'] } } });
  await open();
  expect(screen.getByText('In the role admin, which excludes the researcher permission')).toBeTruthy();
  const approve = screen.getByRole('button', { name: 'Approve…' }) as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  expect(document.getElementById(approve.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/approving would grant nothing usable/);
  fireEvent.click(screen.getByRole('radio', { name: 'Reject' }));
  expect((screen.getByRole('button', { name: 'Reject…' }) as HTMLButtonElement).disabled).toBe(false);
});

test('the API\'s 409 excluded is shown and the application reloaded', async () => {
  routes['POST /researcher-applications/a1/decision'] = () => {
    throw new ApiError(409, 'excluded', 'The applicant is in the role "admin", which excludes the researcher permission, so approving would grant nothing usable. Nothing changed.');
  };
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Approve…' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Approve' }));
  expect(await screen.findByText(/excludes the researcher permission, so approving would grant nothing usable\. Nothing changed\. The application has been reloaded\./)).toBeTruthy();
});
