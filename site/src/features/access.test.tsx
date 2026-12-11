// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { canSee, type Access, type AccessState } from './access';
import { FLAG_NAMES } from './flags';
import { navItem, visibleItems } from './nav';

let auth: { status: string; permissions: string[]; features: string[]; ready: boolean };
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, has: (p: string) => auth.permissions.includes(p), call: async () => ({}) }),
}));

const adminChunk = vi.hoisted(() => vi.fn());
vi.mock('../admin/AdminPage', () => {
  adminChunk();
  return { default: () => <h1>Admin page</h1> };
});

import App from '../App';
import Header from '../components/Header';

const signedIn = (permissions: string[], features: string[] = []) => ({ status: 'signedIn', permissions, features, ready: true });
const signedOut = (features: string[] = []) => ({ status: 'signedOut', permissions: [], features, ready: true });

beforeEach(() => {
  auth = signedOut();
  adminChunk.mockClear();
});
afterEach(cleanup);

const state = (o: Partial<AccessState>): AccessState => ({ signedIn: true, permissions: [], features: [], ...o });

test('canSee truth table: feature x permission x signed in/out', () => {
  const both = { feature: 'researchers', permission: 'researchers:review' } as const;
  const rows: [string, AccessState, boolean][] = [
    ['feature on, permission held', state({ features: ['researchers'], permissions: ['researchers:review'] }), true],
    ['feature on, permission missing', state({ features: ['researchers'] }), false],
    ['feature off, permission held', state({ permissions: ['researchers:review'] }), false],
    ['feature off, permission missing', state({}), false],
    ['signed out, feature on', state({ signedIn: false, features: ['researchers'] }), false],
    ['another feature on only', state({ features: ['usage-counting'], permissions: ['researchers:review'] }), false],
  ];
  expect(canSee(undefined, state({ signedIn: false })), 'no access: everyone').toBe(true);
  for (const [name, s, want] of rows) expect(canSee(both, s), name).toBe(want);

  expect(canSee({ feature: 'researchers' }, state({ signedIn: false, features: ['researchers'] }))).toBe(true);
  expect(canSee({ permission: 'authenticated' }, state({ signedIn: true }))).toBe(true);
  expect(canSee({ permission: 'authenticated' }, state({ signedIn: false }))).toBe(false);
  expect(canSee({ permission: ['admin', 'usage:read'] }, state({ permissions: ['admin'] }))).toBe(false);
  expect(canSee({ permission: ['admin', 'usage:read'] }, state({ permissions: ['admin', 'usage:read'] }))).toBe(true);
  expect(canSee({ permission: 'admin' }, state({ signedIn: false, permissions: ['admin'] }))).toBe(false);

  const either = { feature: 'responses', anyPermission: ['observer', 'requests:create'] } satisfies Access;
  expect(canSee(either, state({ features: ['responses'], permissions: ['observer'] })), 'first alternative').toBe(true);
  expect(canSee(either, state({ features: ['responses'], permissions: ['requests:create'] })), 'second alternative').toBe(true);
  expect(canSee(either, state({ features: ['responses'], permissions: ['authenticated'] })), 'neither').toBe(false);
  expect(canSee(either, state({ permissions: ['observer'] })), 'feature off').toBe(false);
  expect(canSee(either, state({ signedIn: false, features: ['responses'], permissions: ['observer'] })), 'signed out').toBe(false);
  expect(canSee({ permission: 'admin', anyPermission: ['observer'] }, state({ permissions: ['observer'] })), 'AND with permission').toBe(false);
});

const header = () => render(<MemoryRouter><Header /></MemoryRouter>);

test('the top-nav links are spaced: they render in a flex container with a gap', () => {
  auth = signedIn(['authenticated', 'usage:read']);
  header();
  const nav = screen.getByRole('navigation', { name: 'Site' });
  const links = Array.from(nav.querySelectorAll('a')).map((a) => a.textContent);
  expect(links).toEqual(['Blog', 'Admin']);
  // .cluster is display: flex, and .gap-4 sets gap: var(--space-4) (styles/primitives.css).
  expect(nav.classList.contains('cluster')).toBe(true);
  expect(nav.classList.contains('gap-4')).toBe(true);
});

test('the Features tab is registered for admin only', () => {
  const item = navItem('admin.features');
  expect(item).toMatchObject({ place: 'admin', to: 'features', access: { permission: 'admin' } });
  const labels = (permissions: string[]) => visibleItems('admin', { signedIn: true, permissions, features: [], ready: true }).map((t) => t.label);
  expect(labels(['admin'])).toContain('Features');
  expect(labels(['authenticated', 'usage:read'])).not.toContain('Features');
});

test('the Admin link is absent from the DOM unless an admin tab is visible; a usage:read-only user sees Admin with only Usage', () => {
  auth = signedIn(['authenticated']);
  header();
  expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
  cleanup();
  auth = signedIn(['authenticated', 'usage:read']);
  header();
  expect(screen.getByRole('link', { name: 'Admin' })).toBeTruthy();
  const tabs = visibleItems('admin', { signedIn: true, permissions: ['usage:read'], features: [], ready: true });
  expect(tabs.map((t) => t.label)).toEqual(['Usage']);
  const all = visibleItems('admin', { signedIn: true, permissions: ['admin'], features: [], ready: true });
  expect(all.map((t) => t.label)).toEqual(['Permissions', 'Roles', 'Users', 'Routes', 'Features', 'Audit']);
});

function app(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
}

test('left nav: absent entirely with no visible items (no empty column)', () => {
  auth = signedIn(['authenticated']);
  const { container } = app('/profile');
  expect(screen.queryByRole('navigation', { name: 'App' })).toBeNull();
  expect(container.querySelector('.leftnav')).toBeNull();
});

test('left nav: Research Application appears when the flag is on and the user is signed in; the current item is marked', () => {
  auth = signedIn(['authenticated'], ['researchers']);
  app('/researcher');
  const nav = screen.getByRole('navigation', { name: 'App' });
  const link = nav.querySelector('a')!;
  expect(link.textContent).toBe('Research Application');
  expect(link.getAttribute('aria-current')).toBe('page');
  cleanup();
  auth = signedOut(['researchers']); // on for everyone, but the item needs a signed-in user
  app('/profile');
  expect(screen.queryByRole('navigation', { name: 'App' })).toBeNull();
});

test('left nav is absent while the flag is off, even for a signed-in user (the default today)', () => {
  auth = signedIn(['authenticated', 'admin']);
  app('/');
  expect(screen.queryByText('Research Application')).toBeNull();
});

test('/researcher: not-found while the flag is off, for a signed-in user too; the page renders when it is on', async () => {
  auth = signedIn(['authenticated', 'admin']);
  app('/researcher');
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'App' })).toBeNull();
  cleanup();
  auth = signedIn(['authenticated'], ['researchers']);
  app('/researcher');
  expect(screen.queryByRole('heading', { name: 'Page not found' })).toBeNull();
  expect(screen.getByRole('navigation', { name: 'App' })).toBeTruthy();
});

test('a direct URL to a hidden route gives not-found, and its lazy chunk is never requested', async () => {
  auth = signedIn(['authenticated']);
  app('/admin');
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  expect(screen.queryByText('Admin page')).toBeNull();
  expect(adminChunk).not.toHaveBeenCalled();
});

test('signed out: /admin is not-found too', async () => {
  app('/admin');
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  expect(adminChunk).not.toHaveBeenCalled();
});

test('the admin route is shown to a usage:read holder, and loads its chunk', async () => {
  auth = signedIn(['authenticated', 'usage:read']);
  app('/admin');
  expect(await screen.findByText('Admin page')).toBeTruthy();
  expect(adminChunk).toHaveBeenCalled();
});

test('nothing gated is judged before the account is known', () => {
  auth = { status: 'signedIn', permissions: [], features: [], ready: false };
  app('/admin');
  expect(screen.getByText('Loading…')).toBeTruthy();
});

// ---------------------------------------------------------------- no direct checks

const SRC = join(__dirname, '..');
/** Files that may read permissions or flags directly. */
const ALLOWED = new Set([
  'auth/AuthContext.tsx', // the context itself
  'auth/api.ts',
  'help/index.ts', // the article registry declares each article's access rule (docs/design/help.md §4), enforced by canSee()
  'usage/beacon.ts', // not visibility: an admin's own page views are not counted
]);

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* sources(p);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) yield p;
  }
}

test('no file outside features/ checks a permission or a feature for visibility', () => {
  const bad: string[] = [];
  const patterns = [
    /\bhas\(\s*['"`]/, // has('admin')
    /(?<![.\w])permissions\.includes\(/, // the caller's own list; role and route data (r.permissions) is not visibility
    /\bfeatures\.(includes|some|has)\(/,
    // A feature name used as a value; not an element id that happens to be the same word (id="contact").
    ...FLAG_NAMES.map((f) => new RegExp(`(?<!\\bid=)['"\`]${f}['"\`]`)),
  ];
  for (const file of sources(SRC)) {
    const rel = relative(SRC, file).replaceAll('\\', '/');
    if (rel.startsWith('features/') || ALLOWED.has(rel)) continue;
    const text = readFileSync(file, 'utf8');
    for (const re of patterns) if (re.test(text)) bad.push(`${rel}: ${re}`);
  }
  expect(bad).toEqual([]);
});

test('the feature-name pattern still catches a flag used as a value, and skips only element ids', () => {
  const re = new RegExp(`(?<!\\bid=)['"\`]contact['"\`]`);
  expect(re.test(`features.has('contact')`)).toBe(true);
  expect(re.test(`flag: "contact"`)).toBe(true);
  expect(re.test('<h2 id="contact">Contact</h2>')).toBe(false);
});
