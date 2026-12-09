// SPDX-License-Identifier: Apache-2.0
// Keyboard order and axe checks for the Admin console (docs/design/help.md §5): tabs, toolbars before tables,
// row actions after their row, dialogs that start on Cancel, and a text alternative for each usage chart.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';

let held: string[];
let features: string[];
let routes: Record<string, () => unknown>;

const call = vi.hoisted(() => vi.fn());
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    sub: 'sub-me', status: 'signedIn', ready: true, permissions: held, features, has: (p: string) => held.includes(p), call,
    refreshAccount: async () => undefined,
  }),
}));
// uPlot needs a canvas; the chart's text alternative (the data table) is what these tests cover.
vi.mock('./usage/Chart', () => ({ default: ({ title }: { title: string }) => <div role="img" aria-label={title} /> }));

import AdminPage from './AdminPage';
import PermissionsTab from './PermissionsTab';
import RolesTab from './RolesTab';
import UsersTab from './UsersTab';
import RoutesTab from './RoutesTab';
import FeaturesTab from './FeaturesTab';
import AuditTab from './AuditTab';
import UsageTab from './UsageTab';
import ResearchersTab from './ResearchersTab';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';

const MONTH = new Date().toISOString().slice(0, 7);
const perm = (name: string, reserved = false) => ({ name, description: `${name} description`, reserved, usage: { roles: 0, users: 0, routes: 0 } });
const USER = { sub: 'sub-alice', email: 'alice@example.test', name: 'Alice', status: 'CONFIRMED', enabled: true };
const flag = (name: string, o: object = {}) => ({
  name, description: `${name} description`, state: 'off', roles: [], removeWith: 'T-999', updatedAt: null, updatedBy: null,
  everyoneRequires: null, everyoneAllowed: true, everyoneBlockedReason: null, ...o,
});
const COUNTERS = {
  from: '2026-11-10', to: '2026-12-09', bucket: 'day',
  series: [{ start: '2026-12-08', views: 10, visits: 4, signedInViews: 2 }, { start: '2026-12-09', views: 5, visits: 3, signedInViews: 1 }],
  totals: { views: 15, visits: 7, signedInViews: 3 },
  topPages: [{ page: 'home', views: 15, visits: 7, signedInViews: 3 }],
  topReferrers: [{ host: 'example.org', visits: 5 }],
  api: [{ route: 'GET /api/me', total: 200, '2xx': 180, '3xx': 0, '4xx': 10, '5xx': 10 }],
  events: [{ name: 'signup', count: 3 }],
};
const LAMBDA = {
  from: '2026-12-08T12:00:00.000Z', to: '2026-12-09T12:00:00.000Z', period: 300,
  timestamps: ['2026-12-09T10:00:00.000Z', '2026-12-09T10:05:00.000Z'],
  functions: [{ label: 'auth', invocations: [60, 120], errors: [0, 1], durationAvg: [12, 13], durationP50: [10, 11], durationMax: [30, 31] }],
};
const APP = { id: 'a1', status: 'pending', name: 'Alice Example', institution: 'Example University', institutionKind: 'university', position: 'postdoc', submittedAt: '2026-12-01T10:00:00.000Z', version: 1, mine: false };

beforeEach(() => {
  held = ['authenticated', 'admin', 'usage:read', 'researchers:review'];
  features = ['researchers'];
  window.history.replaceState(null, '', '/admin');
  routes = {
    'GET /admin/permissions': () => ({ permissions: [perm('admin', true), perm('authenticated', true), perm('observations:submit')] }),
    'GET /admin/roles': () => ({
      roles: [
        { name: 'admin', description: 'Admins', permissions: ['admin'], protected: true, memberCount: 1 },
        { name: 'observer', description: 'Observers', permissions: ['observations:submit'], protected: false, memberCount: 0 },
      ],
    }),
    'GET /admin/users?q=ali': () => ({ users: [USER] }),
    'GET /admin/users/sub-alice': () => ({
      ...USER, roles: ['observer'], directPermissions: [], effectivePermissions: ['authenticated', 'observations:submit'],
      mfa: { enabled: true, methods: ['SOFTWARE_TOKEN_MFA'], preferred: null },
    }),
    'GET /admin/routes': () => ({
      routes: [
        { routeKey: 'GET /api/zzz', authorizer: true, permissions: [], unmapped: true, adminFloor: false },
        { routeKey: 'GET /api/admin/users', authorizer: true, permissions: ['admin'], unmapped: false, adminFloor: true },
      ],
      stale: [],
    }),
    'GET /admin/features': () => ({ flags: [flag('plain'), flag('beacon-test', { state: 'everyone' })], stale: [] }),
    [`GET /admin/audit?month=${MONTH}`]: () => ({
      entries: [{ id: 'a', at: '2026-12-01T10:00:00Z', actorSub: 'aaaaaaaa-1', action: 'permission.create', target: 'PERM#x:y' }],
      people: { 'aaaaaaaa-1': { name: 'Alice', email: 'a@example.test' } },
      next: null,
    }),
    'GET /researcher-applications?limit=1': () => ({ applications: [], cursor: null, pendingCount: 1 }),
    'GET /researcher-applications?status=pending': () => ({ applications: [APP], cursor: null, pendingCount: 1 }),
  };
  call.mockImplementation(async (path: string, init: { method?: string } = {}) => {
    const key = `${init.method ?? 'GET'} ${path}`;
    if (key.startsWith('GET /usage/counters')) return COUNTERS;
    if (key.startsWith('GET /usage/lambda')) return LAMBDA;
    const h = routes[key];
    if (!h) throw new Error(`unexpected ${key}`);
    return h();
  });
});
afterEach(cleanup);

const view = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>).container;
const dialog = () => screen.getByRole('dialog');

describe('tabs', () => {
  test('the tab list is one tab stop; arrows, Home and End move between tabs; the panel follows', async () => {
    const root = view(<AdminPage />);
    await screen.findByRole('heading', { name: 'Permissions' });
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', ...tabs.slice(1).map(() => '-1')]);
    const user = userEvent.setup();
    tabs[0].focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tabs[1]);
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(tabs[tabs.length - 1]);
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(tabs[0]);
    // Tab leaves the tab list for the panel.
    await user.tab();
    expect(screen.getByRole('tabpanel').contains(document.activeElement)).toBe(true);
    await expectNoAxeViolations(root);
  });
});

describe('permissions', () => {
  test('toolbar first, then the table with row actions after their row', async () => {
    const root = view(<PermissionsTab />);
    await screen.findByText('observations:submit');
    await expectTabOrder(root, ['Name', 'Description', 'ⓘAbout Used by', 'Edit description of admin', 'Edit description of observations:submit', 'Retire observations:submit']);
    await expectNoAxeViolations(root);
  });

  test('the confirmation dialog starts on Cancel, traps Tab, closes on Escape and returns focus', async () => {
    const root = view(<PermissionsTab />);
    await screen.findByText('observations:submit');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'a:b' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'A permission' } });
    const user = userEvent.setup();
    const opener = screen.getByRole('button', { name: 'Create…' });
    await user.click(opener);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await expectNoAxeViolations(dialog().parentElement ?? root);
    await user.tab();
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Create permission' }));
    await user.tab();
    expect(dialog().contains(document.activeElement)).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe('roles', () => {
  test('toolbar first, then each role with its actions after it', async () => {
    const root = view(<RolesTab />);
    await screen.findByText('Observers');
    await expectTabOrder(root, ['Name', 'Description', 'Edit default grants', 'Edit admin', 'Edit observer', 'Delete observer']);
    await expectNoAxeViolations(root);
  });

  test('editing a role: the editor follows its row and the review dialog starts on Cancel', async () => {
    const root = view(<RolesTab />);
    await screen.findByText('Observers');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit observer' }));
    await expectNoAxeViolations(root);
    await user.click(within(screen.getByRole('group', { name: 'Permissions of observer' })).getByRole('checkbox', { name: /^observations:submit/ }));
    await user.click(screen.getByRole('button', { name: /^Review changes/ }));
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await expectNoAxeViolations(document.body);
  });

  test('deleting a role is destructive: its dialog starts on Cancel', async () => {
    view(<RolesTab />);
    await screen.findByText('Observers');
    const user = userEvent.setup();
    const opener = screen.getByRole('button', { name: 'Delete observer' });
    await user.click(opener);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(opener);
  });
});

describe('users', () => {
  test('search toolbar, then the results; the open user follows with its action groups in order', async () => {
    const root = view(<UsersTab />);
    await screen.findByLabelText('Search by email');
    await expectTabOrder(root, ['Search by email']);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Search by email'), 'ali');
    await user.keyboard('{Enter}');
    await screen.findByRole('button', { name: 'alice@example.test' });
    await expectNoAxeViolations(root);
    await user.click(screen.getByRole('button', { name: 'alice@example.test' }));
    await screen.findByText('Effective permissions');
    await expectNoAxeViolations(root);
    // The result list comes before the detail, which follows in reading order.
    const order = [...root.querySelectorAll<HTMLElement>('button, input, select, a[href]')].filter((e) => !(e as HTMLButtonElement).disabled);
    const result = order.findIndex((e) => e.textContent === 'alice@example.test');
    const detailStart = order.findIndex((e) => /role/i.test(e.textContent ?? '') && e !== order[result]);
    expect(result).toBeGreaterThanOrEqual(0);
    expect(detailStart).toBeGreaterThan(result);
  });

  test('a user action dialog starts on Cancel and returns focus', async () => {
    view(<UsersTab />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Search by email'), 'ali');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.click(await screen.findByRole('button', { name: 'alice@example.test' }));
    await screen.findByText('Effective permissions');
    const opener = screen.getByRole('button', { name: 'Revoke access now' });
    await user.click(opener);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await expectNoAxeViolations(document.body);
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(opener);
  });
});

describe('routes', () => {
  test('each route row has its edit action after it; the editor opens in place', async () => {
    const root = view(<RoutesTab />);
    await screen.findByText('GET /api/zzz');
    await expectTabOrder(root, ['ⓘAbout Unmapped', 'Edit requirements of GET /api/zzz', 'Edit requirements of GET /api/admin/users']);
    await expectNoAxeViolations(root);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Edit requirements of GET /api/zzz' }));
    await expectNoAxeViolations(root);
  });
});

describe('features', () => {
  test('each flag is one group of radios (one tab stop each)', async () => {
    const root = view(<FeaturesTab />);
    await screen.findByText('beacon-test description');
    await expectTabOrder(root, ['ⓘAbout Change delay', 'ⓘAbout Feature state', 'Off', 'ⓘAbout Feature state', 'Everyone']);
    await expectNoAxeViolations(root);
  });

  test('turning a flag on for everyone opens a dialog that starts on Cancel', async () => {
    view(<FeaturesTab />);
    await screen.findByText('plain description');
    const user = userEvent.setup();
    await user.click(within(screen.getByRole('listitem', { name: 'plain' })).getByLabelText('Everyone'));
    await user.click(screen.getByRole('button', { name: 'Review change to plain' }));
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await expectNoAxeViolations(document.body);
  });
});

describe('audit', () => {
  test('month selector first, then the log', async () => {
    const root = view(<AuditTab />);
    await screen.findByText('PERM#x:y');
    await expectTabOrder(root, ['Month']);
    await expectNoAxeViolations(root);
  });
});

describe('usage', () => {
  test('refresh, then each section: its toolbar before its data', async () => {
    const root = view(<UsageTab />);
    await screen.findAllByRole('group', { name: /Data table|Lambda/ }).catch(() => undefined);
    await screen.findByText('Data table: auth: execution time');
    await expectTabOrder(root, [
      'Refresh',
      /^Window/, /^Bucket/, 'Data table: Page views and visits',
      'ⓘAbout Views', 'ⓘAbout Visits', 'ⓘAbout Signed-in views', 'ⓘAbout 4xx and 5xx',
      /^Window/, /^Bucket/, /^Function/,
      'Data table: auth: invocations and errors', 'Data table: auth: execution time',
    ]);
    await expectNoAxeViolations(root);
  });

  test('every chart has its numbers as a table, opened from the keyboard', async () => {
    const root = view(<UsageTab />);
    await screen.findByText('Data table: auth: execution time');
    expect(screen.getAllByRole('img').map((c) => c.getAttribute('aria-label'))).toEqual([
      'Page views and visits', 'auth: invocations and errors', 'auth: execution time',
    ]);
    const counters = screen.getByText('Data table: Page views and visits').closest('details') as HTMLDetailsElement;
    const table = within(counters).getByRole('table', { name: 'Page views and visits', hidden: true });
    expect(within(table).getAllByRole('row', { hidden: true }).map((r) => r.textContent)).toEqual([
      'Date (UTC)Page viewsVisitsSigned-in views',
      '2026-12-081042',
      '2026-12-0953',
    ].map((t, i) => (i === 2 ? '2026-12-09531' : t)));
    // The summary is a tab stop (above); jsdom doesn't toggle <details> on Enter, so that is a browser-only check (T-092).
    expect(counters.open).toBe(false);
    counters.open = true;
    await expectNoAxeViolations(root);
  });
});

describe('researchers', () => {
  test('filter toolbar first, then each application with its Review action', async () => {
    const root = view(<ResearchersTab />);
    await screen.findByRole('cell', { name: 'Alice Example' });
    await expectTabOrder(root, [/^Status/, 'ⓘAbout Waiting', 'Review Alice Example']);
    await expectNoAxeViolations(root);
  });
});

describe('researcher review', () => {
  const DETAIL = {
    application: {
      ...APP, createdAt: '2026-12-01T10:00:00.000Z', decidedAt: null, withdrawnAt: null, resubmission: null, noticeVersion: 'n1',
      noticeAcceptedAt: '2026-12-01T10:00:00.000Z', decisions: [],
      form: {
        institution: 'Example University', institutionKind: 'university', country: 'GB', position: 'postdoc', links: [], researchAreas: ['exoplanets'],
        nearTermGoals: 'Observe', longTermGoals: 'Map', observationKinds: ['imaging'],
      },
    },
    applicant: { sub: 'sub-a', name: 'Alice Example', email: 'alice@example.test' },
    versions: [], changedSinceLastRejection: null, otherApplications: [],
    account: { createdAt: '2026-01-01T00:00:00.000Z', ageDays: 340, emailVerified: true, mfaEnabled: false, signInMethod: 'password', isResearcher: false },
  };

  test('the detail has no axe violations and the decision dialog starts on Cancel', async () => {
    routes['GET /researcher-applications/a1'] = () => DETAIL;
    routes['POST /researcher-applications/a1/email-preview'] = () => ({ subject: 's', text: 't\n' });
    const root = view(<ResearcherTabForReview />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Review/ }));
    await screen.findByText('Answers');
    await expectNoAxeViolations(root);
    const opener = screen.getByRole('button', { name: 'Approve…' });
    await user.click(opener);
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    await expectNoAxeViolations(document.body);
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(opener);
  });
});
const ResearcherTabForReview = ResearchersTab;
