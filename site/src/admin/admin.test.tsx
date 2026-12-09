// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { build } from 'vite';
import { ApiError } from '../auth/api';

type Call = { path: string; method: string; body?: unknown };
let calls: Call[];
let routes: Record<string, (c: Call) => unknown>;
let held: string[];
const ME = 'sub-me';

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    sub: ME,
    status: 'signedIn',
    get permissions() { return held; },
    features: [],
    refreshAccount: async () => { calls.push({ path: "/me", method: "REFRESH" }); },
    ready: true,
    has: (p: string) => held.includes(p),
    call: async (path: string, init: { method?: string; body?: unknown } = {}) => {
      const c = { path, method: init.method ?? 'GET', body: init.body };
      calls.push(c);
      const handler = routes[`${c.method} ${path}`];
      if (!handler) throw new Error(`unexpected ${c.method} ${path}`);
      return handler(c);
    },
  }),
}));

// uPlot needs a canvas and matchMedia, which jsdom lacks; the Usage tab's tests (usage.test.tsx) cover the charts.
vi.mock('./usage/Chart', () => ({ default: () => null }));

import AdminPage from './AdminPage';
import PermissionsTab from './PermissionsTab';
import RolesTab from './RolesTab';
import RoutesTab from './RoutesTab';
import UsersTab from './UsersTab';
import AuditTab from './AuditTab';
import FeaturesTab, { effectText } from './FeaturesTab';

const perm = (name: string, o: Partial<{ reserved: boolean; roles: number; users: number; routes: number }> = {}) => ({
  name,
  description: `${name} description`,
  reserved: o.reserved ?? false,
  usage: { roles: o.roles ?? 0, users: o.users ?? 0, routes: o.routes ?? 0 },
});
const PERMS = [perm('admin', { reserved: true }), perm('authenticated', { reserved: true }), perm('observations:submit', { roles: 1 })];
const ROLES = [
  { name: 'admin', description: 'Admins', permissions: ['admin'], protected: true, memberCount: 1 },
  { name: 'observer', description: 'Observers', permissions: ['observations:submit'], protected: false, memberCount: 0 },
];

beforeEach(() => {
  calls = [];
  held = ['authenticated', 'admin'];
  routes = {
    'GET /admin/permissions': () => ({ permissions: PERMS }),
    'GET /admin/roles': () => ({ roles: ROLES }),
  };
});
afterEach(cleanup);

const dialog = () => screen.getByRole('dialog');

test('tabs are shown by permission', () => {
  render(<AdminPage />);
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Permissions', 'Roles', 'Users', 'Routes', 'Features', 'Audit']);
  cleanup();
  held = ['authenticated'];
  render(<AdminPage />);
  expect(screen.queryAllByRole('tab')).toHaveLength(0);
  expect(screen.getByText(/nothing to manage/i)).toBeTruthy();
});

test('permissions: create confirmation names its effect and sends the request', async () => {
  routes['POST /admin/permissions'] = () => ({});
  render(<PermissionsTab />);
  await screen.findByText('observations:submit');
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'telescopes:manage' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Manage telescopes' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create…' }));
  expect(within(dialog()).getByText(/will be created/).textContent).toContain('telescopes:manage');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Create permission' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'telescopes:manage', description: 'Manage telescopes' });
});

test('permissions: built-in ones cannot be retired, with the reason shown', async () => {
  render(<PermissionsTab />);
  await screen.findByText('observations:submit');
  const button = screen.getByRole('button', { name: 'Retire admin' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(button.getAttribute('aria-describedby')).toBeTruthy();
  expect(screen.getAllByText(/is built in/).length).toBeGreaterThan(0);
});

test('permissions: a refused retire shows the uses and keeps the dialog', async () => {
  routes['DELETE /admin/permissions/observations%3Asubmit'] = () => {
    throw new ApiError(409, 'in_use', '"observations:submit" is still in use. Remove these uses first.', false, { uses: { roles: ['observer'], users: [], routes: ['GET /api/x'] } });
  };
  render(<PermissionsTab />);
  await screen.findByText('observations:submit');
  fireEvent.click(screen.getByRole('button', { name: 'Retire observations:submit' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Retire permission' }));
  await within(dialog()).findByText(/still in use/);
  expect(within(dialog()).getByText(/Roles: observer/)).toBeTruthy();
  expect(within(dialog()).getByText(/Routes: GET \/api\/x/)).toBeTruthy();
});

test('error display keeps the input', async () => {
  routes['POST /admin/permissions'] = () => {
    throw new ApiError(409, 'exists', 'The permission "x:y" already exists.');
  };
  render(<PermissionsTab />);
  await screen.findByText('observations:submit');
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'x:y' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Keep me' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create…' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Create permission' }));
  await within(dialog()).findByText('The permission "x:y" already exists.');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
  expect((screen.getByLabelText(/^Name/) as HTMLInputElement).value).toBe('x:y');
  expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe('Keep me');
});

test('roles: admin cannot be deleted or lose admin; edits are confirmed with their effect', async () => {
  routes['PUT /admin/roles/observer/permissions'] = () => ({});
  render(<RolesTab />);
  await screen.findByText('Observers');
  const del = screen.getByRole('button', { name: 'Delete admin' }) as HTMLButtonElement;
  expect(del.disabled).toBe(true);
  expect(screen.getByText(/admin role can never be deleted/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Edit admin' }));
  expect((screen.getByRole('checkbox', { name: /admin/ }) as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText(/the admin role must keep it/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  fireEvent.click(screen.getByRole('button', { name: 'Edit observer' }));
  // The Excludes list offers observations:submit too; this edit is to the grants.
  const grants = within(screen.getByRole('group', { name: 'Permissions of observer' }));
  fireEvent.click(grants.getByRole('checkbox', { name: /observations:submit/ }));
  fireEvent.click(grants.getByRole('checkbox', { name: /^admin/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review changes…' }));
  const text = dialog().textContent;
  expect(text).toContain('Every member of observer will gain admin');
  expect(text).toContain('Every member of observer will lose observations:submit');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
  expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ permissions: ['admin'] });
});

test('roles: a role the server says has members becomes disabled with the reason', async () => {
  routes['DELETE /admin/roles/observer'] = () => {
    throw new ApiError(409, 'has_members', '"observer" still has members.');
  };
  render(<RolesTab />);
  await screen.findByText('Observers');
  fireEvent.click(screen.getByRole('button', { name: 'Delete observer' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete role' }));
  await within(dialog()).findByText('"observer" still has members.');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
  expect((screen.getByRole('button', { name: 'Delete observer' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/still has members. Remove them/)).toBeTruthy();
});

test('roles: Delete is disabled up front, with the reason, for a role that has members', async () => {
  routes['GET /admin/roles'] = () => ({ roles: [...ROLES, { name: 'busy', description: 'Busy', permissions: [], protected: false, memberCount: 3 }] });
  render(<RolesTab />);
  await screen.findByText('Busy');
  expect((screen.getByRole('button', { name: 'Delete busy' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/This role has 3 members. Remove them/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Delete observer' }) as HTMLButtonElement).disabled).toBe(false);
});

const USER = { sub: 'sub-alice', email: 'alice@example.test', name: 'Alice', status: 'CONFIRMED', enabled: true };
const detail = (over: object = {}) => ({
  ...USER,
  roles: ['admin'],
  directPermissions: ['observations:submit'],
  effectivePermissions: ['admin', 'authenticated', 'observations:submit'],
  mfa: { enabled: true, methods: ['SOFTWARE_TOKEN_MFA'], preferred: null },
  ...over,
});

async function openUser(d = detail()) {
  routes['GET /admin/users?q=ali'] = () => ({ users: [{ ...USER, sub: d.sub }] });
  routes[`GET /admin/users/${d.sub}`] = () => d;
  render(<UsersTab />);
  await waitFor(() => expect(calls.some((c) => c.path === '/admin/roles')).toBe(true));
  fireEvent.change(screen.getByLabelText('Search by email'), { target: { value: 'ali' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('button', { name: 'alice@example.test' }));
  await screen.findByText('Effective permissions');
}

test('users: effective permissions are marked by source; removing a role is confirmed by name', async () => {
  routes['PUT /admin/users/sub-alice/roles'] = () => ({});
  await openUser();
  // The drafts come from the loaded user on the same render (no empty first frame a click could be lost in).
  expect((within(screen.getByRole('group', { name: 'Roles' })).getByRole('checkbox', { name: /^admin/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText('via role admin')).toBeTruthy();
  expect(screen.getByText('via direct grant')).toBeTruthy();
  expect(screen.getByText('via every signed-in user')).toBeTruthy();
  expect(screen.getByText(/On \(SOFTWARE_TOKEN_MFA\)/)).toBeTruthy();
  fireEvent.click(within(screen.getByRole('group', { name: 'Roles' })).getByRole('checkbox', { name: /^admin/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review role changes…' }));
  expect(dialog().textContent).toContain('Alice will lose admin');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Change roles' }));
  await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ roles: [] }));
});

test('users: provider groups are read-only text, not role checkboxes, and are not sent on save', async () => {
  routes['PUT /admin/users/sub-alice/roles'] = () => ({});
  await openUser(detail({ roles: ['admin'], providerGroups: ['us-east-1_AbC123_Facebook'] }));
  expect(screen.getByText('Signs in with Facebook')).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: /Facebook/ })).toBeNull();
  fireEvent.click(within(screen.getByRole('group', { name: 'Roles' })).getByRole('checkbox', { name: /^admin/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review role changes…' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Change roles' }));
  await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ roles: [] }));
});

test('users: granting a permission directly is confirmed; revoke and sign-out name their effect', async () => {
  routes['PUT /admin/users/sub-alice/permissions'] = () => ({});
  routes['POST /admin/users/sub-alice/revoke'] = () => ({});
  await openUser(detail({ roles: [], directPermissions: [], effectivePermissions: ['authenticated'] }));
  fireEvent.click(screen.getByRole('checkbox', { name: /observations:submit/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review grant changes…' }));
  expect(dialog().textContent).toContain('Alice will gain observations:submit');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Revoke access now' }));
  expect(dialog().textContent).toContain("Alice's current sign-in tokens stop working immediately");
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Revoke access now' }));
  await screen.findByText('Access revoked for Alice.');
  fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));
  expect(dialog().textContent).toContain('Alice will be signed out of every browser and device');
});

test('users: your own admin cannot be removed and you cannot sign yourself out', async () => {
  await openUser({ ...detail(), sub: ME, directPermissions: ['admin'] });
  const adminBoxes = screen.getAllByRole('checkbox', { name: /^admin/ }) as HTMLInputElement[];
  expect(adminBoxes.every((b) => b.disabled)).toBe(true);
  expect(screen.getByText(/cannot remove your own admin role/)).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Sign out everywhere' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/cannot sign yourself out/)).toBeTruthy();
});

test('users: a social-only user cannot be given admin, by role or by grant, with the reason shown', async () => {
  routes['GET /admin/roles'] = () => ({
    roles: [...ROLES, { name: 'ops', description: 'Operations', permissions: ['admin'], protected: false, memberCount: 0 }],
  });
  await openUser(detail({ status: 'EXTERNAL_PROVIDER', roles: [], directPermissions: [], effectivePermissions: ['authenticated'], providerGroups: ['us-east-1_AbC123_Google'] }));
  const roleBoxes = within(screen.getByRole('group', { name: 'Roles' }));
  for (const name of [/^admin/, /^ops/]) expect((roleBoxes.getByRole('checkbox', { name }) as HTMLInputElement).disabled).toBe(true);
  expect((roleBoxes.getByRole('checkbox', { name: /^observer/ }) as HTMLInputElement).disabled).toBe(false);
  const grantBoxes = within(screen.getByRole('group', { name: 'Direct grants' }));
  expect((grantBoxes.getByRole('checkbox', { name: /^admin/ }) as HTMLInputElement).disabled).toBe(true);
  expect(screen.getAllByText(/Google sign-in only: can't set up two-factor authentication, which admin requires/).length).toBe(3);
});

test('users: a user who can enrol MFA is not locked out of admin', async () => {
  await openUser(detail({ roles: [], directPermissions: [], effectivePermissions: ['authenticated'] }));
  const boxes = screen.getAllByRole('checkbox', { name: /^admin/ }) as HTMLInputElement[];
  expect(boxes.every((b) => !b.disabled)).toBe(true);
});

test('roles: the 409 for social-only members is shown in the confirmation', async () => {
  const message = "These members sign in with a social provider only and can't set up two-factor authentication, which admin requires: bea@example.test.";
  routes['PUT /admin/roles/observer/permissions'] = () => {
    throw new ApiError(409, 'social_only_admin', message);
  };
  render(<RolesTab />);
  await screen.findByText('Observers');
  fireEvent.click(screen.getByRole('button', { name: 'Edit observer' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /^admin/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review changes…' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Save changes' }));
  await within(dialog()).findByText(message);
});

test('routes: unmapped first, admin locked on admin routes, stale listed for removal', async () => {
  routes['GET /admin/routes'] = () => ({
    routes: [
      { routeKey: 'GET /api/admin/users', authorizer: true, permissions: ['admin'], unmapped: false, adminFloor: true },
      { routeKey: 'GET /api/zzz', authorizer: true, permissions: [], unmapped: true, adminFloor: false },
    ],
    stale: [{ routeKey: 'GET /api/old', permissions: ['authenticated'] }],
  });
  routes['PUT /admin/routes/GET%20%2Fapi%2Fold'] = () => ({});
  routes['PUT /admin/routes/GET%20%2Fapi%2Fzzz'] = () => ({});
  render(<RoutesTab />);
  await screen.findByText('GET /api/zzz');
  const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent).filter((t) => t !== 'Routes');
  expect(headings[0]).toContain('GET /api/zzz');
  expect(headings[0]).toContain('Unmapped');

  fireEvent.click(screen.getByRole('button', { name: 'Edit requirements of GET /api/admin/users' }));
  expect((screen.getByRole('checkbox', { name: /^admin/ }) as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  fireEvent.click(screen.getByRole('button', { name: 'Edit requirements of GET /api/zzz' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /^authenticated/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review changes…' }));
  expect(dialog().textContent).toContain('GET /api/zzz will require authenticated');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));

  fireEvent.click(screen.getByRole('button', { name: 'Remove stale requirement GET /api/old' }));
  expect(dialog().textContent).toContain('no longer exists');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Remove requirement' }));
  await waitFor(() => expect(calls.find((c) => c.path.endsWith('old'))?.body).toEqual({ permissions: [] }));
});

test('audit: names come with the page, with no per-person lookups; deleted accounts show deleted-user-…', async () => {
  routes['GET /admin/audit?month=' + new Date().toISOString().slice(0, 7)] = () => ({
    entries: [
      { id: 'b', at: '2026-12-02T10:00:00Z', actorSub: 'aaaaaaaa-1', action: 'user.revoke', target: 'USER#bbbbbbbb-2', targetSub: 'bbbbbbbb-2' },
      { id: 'a', at: '2026-12-01T10:00:00Z', actorSub: 'aaaaaaaa-1', action: 'permission.create', target: 'PERM#x:y', after: { description: 'd' } },
      { id: 'c', at: '2026-11-30T10:00:00Z', actorSub: 'aaaaaaaa-1', action: 'user.roles.set', target: 'USER#deleted-user-cccccccc-3', targetSub: 'deleted-user-cccccccc-3' },
    ],
    people: { 'aaaaaaaa-1': { name: 'Alice', email: 'a@example.test' }, 'bbbbbbbb-2': null },
    next: null,
  });
  render(<AuditTab />);
  await screen.findAllByText('Alice');
  await screen.findByText('deleted-user-bbbbbbbb');
  // A sub pseudonymized by erasure is shown shortened, and never looked up.
  await screen.findByText('deleted-user-cccccccc');
  expect(screen.queryByText(/deleted-user-deleted-/)).toBeNull();
  expect(calls.some((c) => c.path.includes('deleted-user-'))).toBe(false);
  expect(screen.getByText('PERM#x:y')).toBeTruthy();
  expect(calls.filter((c) => c.path.startsWith('/admin/users/'))).toHaveLength(0);
});

test('the admin code is a separate chunk, not in the main bundle', { timeout: 120_000 }, async () => {
  const result = (await build({ logLevel: 'silent', build: { write: false } })) as unknown as {
    output: { type: string; isEntry?: boolean; isDynamicEntry?: boolean; moduleIds?: string[]; fileName: string }[];
  };
  const chunks = result.output.filter((o) => o.type === 'chunk');
  const isAdmin = (id: string) => /[\\/]src[\\/]admin[\\/]/.test(id);
  const entry = chunks.filter((c) => c.isEntry);
  expect(entry.length).toBeGreaterThan(0);
  expect(entry.some((c) => c.moduleIds?.some(isAdmin))).toBe(false);
  const adminChunk = chunks.find((c) => c.moduleIds?.some(isAdmin));
  expect(adminChunk).toBeTruthy();
  expect(adminChunk?.isEntry).toBe(false);
});

// ------------------------------------------------------------ Features tab

const flag = (name: string, o: Record<string, unknown> = {}) => ({
  name,
  description: `${name} description`,
  removeWith: 'T-099',
  state: 'off',
  roles: [],
  updatedAt: null,
  updatedBy: null,
  everyoneRequires: null,
  everyoneAllowed: true,
  everyoneBlockedReason: null,
  ...o,
});
const FLAGS = {
  flags: [
    flag('beacon-test', { state: 'everyone', updatedAt: '2026-12-01T10:00:00Z', updatedBy: 'sub-bob' }),
    flag('notice-test', {
      state: 'roles',
      roles: ['beta'],
      everyoneRequires: 'researcherNoticeInEffect',
      everyoneAllowed: false,
      everyoneBlockedReason: 'The Researcher Privacy Notice is not in effect.',
    }),
    flag('plain'),
  ],
  stale: [{ name: 'old-flag', state: 'roles', roles: ['beta'], updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'sub-bob' }],
};

function featuresRoutes() {
  routes['GET /admin/features'] = () => FLAGS;
  routes['GET /admin/roles'] = () => ({ roles: [...ROLES, { name: 'beta', description: 'Beta', permissions: [], protected: false, memberCount: 0 }] });
}
const row = (name: string) => within(screen.getByRole('listitem', { name }));

test('features: every flag is a row with its state, last change and removal ticket', async () => {
  featuresRoutes();
  render(<FeaturesTab />);
  await screen.findByText('beacon-test description');
  expect(row('beacon-test').getByText('On for everyone')).toBeTruthy();
  expect(row('beacon-test').getByText(/sub-bob/)).toBeTruthy();
  expect(row('beacon-test').getByText('T-099')).toBeTruthy();
  expect(row('notice-test').getByText('On for roles: beta')).toBeTruthy();
  expect(row('plain').getByText('Off', { selector: 'strong' })).toBeTruthy();
  expect(row('plain').getByText(/Never changed/)).toBeTruthy();
  expect((row('notice-test').getByRole('radio', { name: 'Chosen roles' }) as HTMLInputElement).checked).toBe(true);
  expect(row('notice-test').getByRole('checkbox', { name: /beta/ })).toBeTruthy();
});

test('features: everyone is disabled with the precondition reason while it fails', async () => {
  featuresRoutes();
  render(<FeaturesTab />);
  await screen.findByText('notice-test description');
  expect((row('notice-test').getByRole('radio', { name: 'Everyone' }) as HTMLInputElement).disabled).toBe(true);
  expect(row('notice-test').getByText(/The Researcher Privacy Notice is not in effect/)).toBeTruthy();
  expect((row('plain').getByRole('radio', { name: 'Everyone' }) as HTMLInputElement).disabled).toBe(false);
});

test('features: confirmation texts name the effect', () => {
  expect(effectText('notice-test', 'everyone', [])).toBe('Notice test will be visible to everyone.');
  expect(effectText('beacon-test', 'off', [])).toBe('Beacon test will turn off for everyone.');
  expect(effectText('notice-test', 'roles', ['beta'])).toBe('Notice test will be visible to members of beta.');
});

test('features: turning on for everyone is confirmed, sends the body, takes ~10 s and refreshes /api/me', async () => {
  featuresRoutes();
  routes['PUT /admin/features/plain'] = () => ({});
  render(<FeaturesTab />);
  await screen.findByText('plain description');
  fireEvent.click(row('plain').getByRole('radio', { name: 'Everyone' }));
  fireEvent.click(row('plain').getByRole('button', { name: /Review change/ }));
  expect(dialog().textContent).toContain('Plain will be visible to everyone.');
  expect(dialog().textContent).toContain('within about 10 seconds');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Change feature' }));
  await screen.findByText(/takes effect within about 10 seconds/, { selector: '[role=status]' });
  expect(calls.find((c) => c.method === 'PUT')).toMatchObject({ path: '/admin/features/plain', body: { state: 'everyone' } });
  expect(calls.some((c) => c.method === 'REFRESH')).toBe(true);
});

test('features: roles state sends the chosen roles; off sends no roles', async () => {
  featuresRoutes();
  routes['PUT /admin/features/plain'] = () => ({});
  routes['PUT /admin/features/beacon-test'] = () => ({});
  render(<FeaturesTab />);
  await screen.findByText('plain description');
  fireEvent.click(row('plain').getByRole('radio', { name: 'Chosen roles' }));
  expect((row('plain').getByRole('button', { name: /Review change/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(row('plain').getByRole('checkbox', { name: /beta/ }));
  fireEvent.click(row('plain').getByRole('button', { name: /Review change/ }));
  expect(dialog().textContent).toContain('Plain will be visible to members of beta.');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Change feature' }));
  await waitFor(() => expect(calls.find((c) => c.path === '/admin/features/plain')?.body).toEqual({ state: 'roles', roles: ['beta'] }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(row('beacon-test').getByRole('radio', { name: 'Off' }));
  fireEvent.click(row('beacon-test').getByRole('button', { name: /Review change/ }));
  expect(dialog().textContent).toContain('Beacon test will turn off for everyone.');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Change feature' }));
  await waitFor(() => expect(calls.find((c) => c.path === '/admin/features/beacon-test')?.body).toEqual({ state: 'off' }));
});

test('features: stale states are listed separately and can be deleted', async () => {
  featuresRoutes();
  routes['DELETE /admin/features/old-flag'] = () => ({});
  render(<FeaturesTab />);
  await screen.findByText('Stale states');
  expect(screen.queryByRole('listitem', { name: 'old-flag' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Delete old-flag' }));
  expect(dialog().textContent).toContain('no longer declared');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete state' }));
  await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/admin/features/old-flag')).toBe(true));
  await waitFor(() => expect(calls.some((c) => c.method === 'REFRESH')).toBe(true));
});

// ---- layout (docs/design/ui.md §5): actions live in their own group's footer; create/search controls in a Toolbar

test('users: the role and grant buttons are in their own groups, not attached to the group below', async () => {
  await openUser();
  const roleGroup = screen.getByRole('button', { name: 'Review role changes…' }).closest('.group') as HTMLElement;
  const grantGroup = screen.getByRole('button', { name: 'Review grant changes…' }).closest('.group') as HTMLElement;
  expect(roleGroup).not.toBe(grantGroup);
  expect(roleGroup.querySelector('.group-footer')?.contains(screen.getByRole('button', { name: 'Review role changes…' }))).toBe(true);
  expect(within(roleGroup).getByRole('group', { name: 'Roles' })).toBeTruthy();
  expect(within(roleGroup).queryByRole('group', { name: 'Direct grants' })).toBeNull();
  expect(grantGroup.querySelector('.group-footer')?.contains(screen.getByRole('button', { name: 'Review grant changes…' }))).toBe(true);
  expect(within(grantGroup).getByRole('group', { name: 'Direct grants' })).toBeTruthy();
  const sessions = screen.getByRole('button', { name: 'Revoke access now' }).closest('.group') as HTMLElement;
  expect(sessions).not.toBe(roleGroup);
  expect(sessions).not.toBe(grantGroup);
  expect(sessions.querySelector('.group-footer')?.contains(screen.getByRole('button', { name: 'Sign out everywhere' }))).toBe(true);
});

test('each tab renders its create or search controls inside a Toolbar', async () => {
  routes['GET /admin/audit?month=' + new Date().toISOString().slice(0, 7)] = () => ({ entries: [], next: null });
  const inToolbar = (el: HTMLElement) => expect(el.closest('.toolbar')).not.toBeNull();

  render(<PermissionsTab />);
  await screen.findByText('observations:submit');
  inToolbar(screen.getByLabelText(/^Name/));
  inToolbar(screen.getByRole('button', { name: 'Create…' }));
  cleanup();

  render(<RolesTab />);
  await screen.findByText('Observers');
  inToolbar(screen.getByLabelText(/^Name/));
  inToolbar(screen.getByRole('button', { name: 'Create…' }));
  cleanup();

  render(<UsersTab />);
  inToolbar(screen.getByLabelText('Search by email'));
  inToolbar(screen.getByRole('button', { name: 'Search' }));
  cleanup();

  render(<AuditTab />);
  inToolbar(screen.getByLabelText('Month'));
  cleanup();
});

// ------------------------------------------------------------ default grants and exclusions (T-055)

const OBSERVER_PERMS = [...PERMS, perm('observer'), perm('researcher')];
const EXCL_ROLES = [
  { name: 'admin', description: 'Admins', permissions: ['admin'], exclusions: ['observer', 'researcher'], protected: true, memberCount: 1 },
  { name: 'observer', description: 'Observers', permissions: ['observations:submit'], exclusions: [], protected: false, memberCount: 2 },
];

test('roles: an Everyone (signed in) entry lists the default grants; editing them is confirmed with who gains what', async () => {
  routes['GET /admin/permissions'] = () => ({ permissions: OBSERVER_PERMS });
  routes['GET /admin/roles'] = () => ({ roles: EXCL_ROLES, everyone: { permissions: ['observer'] } });
  routes['PUT /admin/defaults'] = () => ({});
  render(<RolesTab />);
  await screen.findByText('Everyone (signed in)');
  expect(screen.getByText(/Default grants:/).textContent).toContain('observer');
  expect(screen.getByText(/^Excludes:/).textContent).toBe('Excludes: observer, researcher');

  fireEvent.click(screen.getByRole('button', { name: 'Edit default grants' }));
  const group = within(screen.getByRole('group', { name: 'Granted to everyone signed in' }));
  // admin and authenticated are never offered.
  expect(group.queryByRole('checkbox', { name: /^admin/ })).toBeNull();
  fireEvent.click(group.getByRole('checkbox', { name: /^researcher/ }));
  fireEvent.click(group.getByRole('checkbox', { name: /^observer/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review default grants…' }));
  const text = dialog().textContent;
  expect(text).toContain('Every signed-in user will gain researcher except members of admin, which excludes it.');
  expect(text).toContain('Every signed-in user will lose observer (unless they hold it another way).');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Save default grants' }));
  await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ permissions: ['researcher'] }));
  expect(calls.find((c) => c.method === 'PUT')?.path).toBe('/admin/defaults');
});

test('roles: each role has an Excludes list; a granted permission cannot be excluded; changes are confirmed', async () => {
  routes['GET /admin/permissions'] = () => ({ permissions: OBSERVER_PERMS });
  routes['GET /admin/roles'] = () => ({ roles: EXCL_ROLES, everyone: { permissions: ['observer'] } });
  routes['PUT /admin/roles/observer/exclusions'] = () => ({});
  render(<RolesTab />);
  await screen.findByText('Observers');
  fireEvent.click(screen.getByRole('button', { name: 'Edit observer' }));
  const excludes = within(screen.getByRole('group', { name: /^Excludes: members of observer never hold these/ }));
  expect(excludes.queryByRole('checkbox', { name: /^admin/ })).toBeNull();
  const granted = excludes.getByRole('checkbox', { name: /observations:submit/ }) as HTMLInputElement;
  expect(granted.disabled).toBe(true);
  expect(excludes.getByText(/granted by this role/)).toBeTruthy();
  fireEvent.click(excludes.getByRole('checkbox', { name: /^researcher/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review changes…' }));
  expect(dialog().textContent).toContain('The 2 members of observer will lose researcher, whatever grants it (excluded).');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  expect(calls.find((c) => c.method === 'PUT')).toEqual({ path: '/admin/roles/observer/exclusions', method: 'PUT', body: { permissions: ['researcher'] } });
});

test('roles: moving a permission from granted to excluded removes the grant first', async () => {
  routes['GET /admin/permissions'] = () => ({ permissions: OBSERVER_PERMS });
  routes['GET /admin/roles'] = () => ({ roles: EXCL_ROLES });
  routes['PUT /admin/roles/observer/permissions'] = () => ({});
  routes['PUT /admin/roles/observer/exclusions'] = () => ({});
  render(<RolesTab />);
  await screen.findByText('Observers');
  fireEvent.click(screen.getByRole('button', { name: 'Edit observer' }));
  fireEvent.click(within(screen.getByRole('group', { name: 'Permissions of observer' })).getByRole('checkbox', { name: /observations:submit/ }));
  fireEvent.click(within(screen.getByRole('group', { name: /^Excludes: members of observer/ })).getByRole('checkbox', { name: /observations:submit/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review changes…' }));
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
  expect(calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
    ['/admin/roles/observer/permissions', { permissions: [] }],
    ['/admin/roles/observer/exclusions', { permissions: ['observations:submit'] }],
  ]);
});

test('users: excluded permissions are struck through with the excluding role; a role change says what it will exclude', async () => {
  routes['GET /admin/permissions'] = () => ({ permissions: OBSERVER_PERMS });
  routes['GET /admin/roles'] = () => ({ roles: EXCL_ROLES, everyone: { permissions: ['observer'] } });
  await openUser(
    detail({
      roles: ['admin'],
      directPermissions: [],
      effectivePermissions: ['admin', 'authenticated'],
      permissions: [
        { name: 'admin', sources: [{ kind: 'role', role: 'admin' }], excludedBy: [] },
        { name: 'authenticated', sources: [{ kind: 'implicit' }], excludedBy: [] },
        { name: 'observer', sources: [{ kind: 'default' }], excludedBy: ['admin'] },
      ],
    }),
  );
  const struck = document.querySelectorAll('.admin-effective del');
  expect([...struck].map((d) => d.textContent)).toEqual(['observer']);
  expect(screen.getByText(/excluded by admin \(would come via default grant to everyone\)/)).toBeTruthy();
  // Removing admin: observer comes back.
  routes['PUT /admin/users/sub-alice/roles'] = () => ({});
  fireEvent.click(within(screen.getByRole('group', { name: 'Roles' })).getByRole('checkbox', { name: /^admin/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review role changes…' }));
  expect(dialog().textContent).toContain('Alice will hold observer again (no longer excluded).');
});

test('users: adding a role that excludes something they hold says "will lose … (excluded by …)"', async () => {
  routes['GET /admin/permissions'] = () => ({ permissions: OBSERVER_PERMS });
  routes['GET /admin/roles'] = () => ({ roles: EXCL_ROLES, everyone: { permissions: ['observer'] } });
  await openUser(
    detail({
      roles: [],
      directPermissions: ['researcher'],
      effectivePermissions: ['authenticated', 'observer', 'researcher'],
      permissions: [
        { name: 'authenticated', sources: [{ kind: 'implicit' }], excludedBy: [] },
        { name: 'observer', sources: [{ kind: 'default' }], excludedBy: [] },
        { name: 'researcher', sources: [{ kind: 'direct' }], excludedBy: [] },
      ],
    }),
  );
  fireEvent.click(within(screen.getByRole('group', { name: 'Roles' })).getByRole('checkbox', { name: /^admin/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Review role changes…' }));
  const text = dialog().textContent;
  expect(text).toContain('Alice will lose observer (excluded by admin).');
  expect(text).toContain('Alice will lose researcher (excluded by admin).');
});

test('permissions: a refused retire lists the default grant and the roles that exclude it', async () => {
  routes['GET /admin/permissions'] = () => ({ permissions: [...PERMS, { ...perm('observer'), usage: { roles: 0, users: 0, routes: 0, everyone: true, exclusions: 1 } }] });
  routes['DELETE /admin/permissions/observer'] = () => {
    throw new ApiError(409, 'in_use', '"observer" is still in use. Remove these uses first.', false, {
      uses: { roles: [], users: [], routes: [], everyone: true, excludedBy: ['admin'] },
    });
  };
  render(<PermissionsTab />);
  await screen.findByText('observer description');
  fireEvent.click(screen.getByRole('button', { name: 'Retire observer' }));
  expect(dialog().textContent).toContain('the default grant to everyone and 1 role exclusion');
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Retire permission' }));
  await within(dialog()).findByText(/still in use/);
  expect(within(dialog()).getByText('Granted to everyone signed in (Roles tab)')).toBeTruthy();
  expect(within(dialog()).getByText('Excluded by roles: admin')).toBeTruthy();
});
