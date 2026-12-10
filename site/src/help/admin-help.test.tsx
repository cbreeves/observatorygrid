// SPDX-License-Identifier: Apache-2.0
// The administration articles (T-091): admin-only, never listed, searched or opened by anyone else.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

let auth: { status: string; permissions: string[]; features: string[]; ready: boolean };
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, has: (p: string) => auth.permissions.includes(p), call: async () => ({}), profile: null }),
}));

import App from '../App';
import { ARTICLES, accessibleArticles, searchArticles } from '.';
import { GLOSSARY } from './glossary';

const person = (permissions: string[], features = ['help', 'researchers']) => ({ status: 'signedIn', permissions, features, ready: true });
beforeEach(() => { auth = person(['authenticated']); });
afterEach(cleanup);

const ADMIN_IDS = [
  'admin-users-and-roles', 'admin-permissions', 'admin-routes', 'admin-feature-flags', 'admin-audit-log', 'admin-usage', 'admin-reviewing-applications',
];
const st = (permissions: string[], features = ['help', 'researchers']) => ({ signedIn: true, permissions, features, ready: true });
const idsFor = (permissions: string[], features?: string[]) => accessibleArticles(st(permissions, features)).map((a) => a.id);

test('the seven administration articles exist, in the Administration area, for the Admin page', () => {
  for (const id of ADMIN_IDS) {
    const a = ARTICLES.find((x) => x.id === id);
    expect(a, id).toBeTruthy();
    expect(a!.area).toBe('Administration');
    expect(a!.access, id).toBeTruthy();
    expect(a!.routes).toEqual(['/admin']);
  }
  // 'admin-inbox' (T-113) and 'admin-moderating-requests' (T-095) are also in the area; their tests are contact-help and requests-help.
  expect(ARTICLES.filter((a) => a.area === 'Administration').map((a) => a.id).sort()).toEqual([...ADMIN_IDS, 'admin-inbox', 'admin-moderating-requests'].sort());
});

test('an ordinary signed-in user, a visitor and a not-ready visitor see none of them', () => {
  for (const ids of [idsFor(['authenticated', 'observer', 'researcher']), idsFor([]), accessibleArticles({ ...st([]), signedIn: false, ready: true }).map((a) => a.id)]) {
    for (const id of ADMIN_IDS) expect(ids).not.toContain(id);
  }
  expect(accessibleArticles({ ...st(['admin']), ready: false })).toEqual([]);
});

test('they are not searchable by anyone without access', () => {
  const plain = accessibleArticles(st(['authenticated']));
  for (const q of ['audit', 'unmapped', 'propagation', 'pseudonym', 'exclusion', 'feature flag', 'resubmit', 'deleted-user']) {
    expect(searchArticles(q, plain).filter((a) => ADMIN_IDS.includes(a.id)), q).toEqual([]);
  }
  expect(searchArticles('audit', accessibleArticles(st(['authenticated', 'admin']))).map((a) => a.id)).toContain('admin-audit-log');
});

test('access follows each tab: admin, usage:read, and researchers:review with the researchers feature', () => {
  const admin = idsFor(['authenticated', 'admin']);
  expect(admin).toEqual(expect.arrayContaining(['admin-users-and-roles', 'admin-permissions', 'admin-routes', 'admin-feature-flags', 'admin-audit-log']));
  expect(admin).not.toContain('admin-usage');
  expect(admin).not.toContain('admin-reviewing-applications');
  const usageOnly = idsFor(['authenticated', 'usage:read']);
  expect(usageOnly.filter((i) => ADMIN_IDS.includes(i))).toEqual(['admin-usage']);
  const reviewer = idsFor(['authenticated', 'researchers:review']);
  expect(reviewer.filter((i) => ADMIN_IDS.includes(i))).toEqual(['admin-reviewing-applications']);
  expect(idsFor(['authenticated', 'researchers:review'], ['help'])).not.toContain('admin-reviewing-applications');
  expect(idsFor(['authenticated', 'admin'], [])).toEqual([]);
});

test('a non-admin who opens an administration article by address gets the not-found page', () => {
  render(<MemoryRouter initialEntries={['/help/admin-audit-log']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
  expect(screen.queryByText(/pseudonymized/i)).toBeNull();
});

test('an admin can open one, and the center lists the Administration area', () => {
  auth = person(['authenticated', 'admin']);
  render(<MemoryRouter initialEntries={['/help/admin-audit-log']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { level: 1, name: 'Audit log' })).toBeTruthy();
  cleanup();
  render(<MemoryRouter initialEntries={['/help']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Administration' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search help'), { target: { value: 'unmapped' } });
  expect(screen.getByRole('link', { name: 'Routes' })).toBeTruthy();
});

test('the glossary terms for Admin fields and column headers all point at administration articles that exist', () => {
  const keys = ['direct-grant', 'default-grant', 'exclusion', 'effective-permissions', 'revoke-now', 'sign-out-everywhere', 'permission-used-by',
    'route-requirement', 'unmapped-route', 'feature-state', 'flag-delay', 'pseudonym', 'usage-views', 'usage-visits', 'usage-signed-in', 'usage-4xx',
    'review-waiting', 'resubmission', 'applicant-message', 'internal-note', 'roles', 'permissions', 'feature-flag', 'audit', 'usage-counters'] as const;
  for (const k of keys) {
    const e = GLOSSARY[k] as { article?: string; anchor?: string };
    expect(ADMIN_IDS, k).toContain(e.article);
    expect(ARTICLES.find((a) => a.id === e.article)!.html, k).toContain(`id="${e.anchor}"`);
  }
});
