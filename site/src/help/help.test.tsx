// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

let auth: { status: string; permissions: string[]; features: string[]; ready: boolean };
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, has: (p: string) => auth.permissions.includes(p), call: async () => ({}), profile: null }),
}));

import App from '../App';
import { ARTICLES, accessibleArticles, articlesForRoute, renderableHtml, searchArticles, type HelpArticle } from '.';
import { PageHeader } from '../ui';
import { HelpProvider } from './HelpContext';
import { HelpPanel } from './HelpPanel';

const user = (features: string[], permissions: string[] = ['authenticated']) => ({ status: 'signedIn', permissions, features, ready: true });
beforeEach(() => { auth = user(['help']); });
afterEach(cleanup);

const state = (o: Partial<{ signedIn: boolean; permissions: string[]; features: string[]; ready: boolean }> = {}) => ({
  signedIn: true, permissions: ['authenticated'], features: ['help'], ready: true, ...o,
});

const base: Omit<HelpArticle, 'id' | 'access'> = { title: 'T', area: 'Administration', summary: 's', keywords: [], routes: [], html: '<p>x</p>' };
const open: HelpArticle = { ...base, id: 'open', title: 'Open one', routes: ['/help'] };
const admin: HelpArticle = { ...base, id: 'admin-only', title: 'Admin secrets', keywords: ['hidden'], routes: ['/admin'], access: { permission: 'admin' } };
const future: HelpArticle = { ...base, id: 'future', title: 'Unreleased', access: { feature: 'researchers' } };
const all = [open, admin, future];

test('inaccessible articles are never listed, searched or routed', () => {
  const list = accessibleArticles(state(), all);
  expect(list.map((a) => a.id)).toEqual(['open']);
  expect(searchArticles('secrets', list)).toEqual([]);
  expect(searchArticles('hidden', list)).toEqual([]);
  expect(articlesForRoute('/admin', list)).toEqual([]);
  expect(accessibleArticles(state({ permissions: ['authenticated', 'admin'], features: ['help', 'researchers'] }), all)).toHaveLength(3);
});

test('help flag off, or visitor not ready: no articles at all', () => {
  expect(accessibleArticles(state({ features: [] }), all)).toEqual([]);
  expect(accessibleArticles(state({ ready: false }), all)).toEqual([]);
});

test('search matches title, summary, keywords and text, all words', () => {
  const a: HelpArticle = { ...base, id: 'a', title: 'Alpha', summary: 'sum', keywords: ['kw'], html: '<p>body <b>text</b></p>' };
  expect(searchArticles('alpha', [a])).toHaveLength(1);
  expect(searchArticles('KW', [a])).toHaveLength(1);
  expect(searchArticles('body text', [a])).toHaveLength(1);
  expect(searchArticles('body nope', [a])).toHaveLength(0);
});

test('links to inaccessible articles become plain text', () => {
  const a = { ...base, id: 'a', html: '<a data-help="open" href="/help/open">one</a> <a data-help="admin-only" href="/help/admin-only">two</a>' };
  const html = renderableHtml(a, new Set(['open']));
  expect(html).toContain('href="/help/open"');
  expect(html).not.toContain('admin-only');
  expect(html).toContain('two');
});

const app = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);

test('the Help link appears only when an accessible article lists the page', () => {
  expect(ARTICLES.some((a) => a.routes.includes('/help'))).toBe(true);
  app('/help');
  expect(screen.getByRole('button', { name: 'Help' })).toBeTruthy();
  cleanup();
  app('/help/about-help'); // no article lists this path
  expect(screen.queryByRole('button', { name: 'Help' })).toBeNull();
});

test('flag off: no Help link, no nav item, /help and /help/:id are not-found', async () => {
  auth = user([]);
  app('/help');
  expect(screen.queryByRole('button', { name: 'Help' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Help' })).toBeNull();
  cleanup();
  app('/help');
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  cleanup();
  app('/help/about-help');
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
});

test('flag on: nav item, center with areas and search, article page', () => {
  app('/help');
  expect(screen.getByRole('navigation', { name: 'Site' }).textContent).toContain('Help');
  expect(screen.getByRole('heading', { name: 'Getting started' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Search help'), { target: { value: 'zzzz' } });
  expect(screen.getByRole('status').textContent).toContain('No articles match');
  fireEvent.change(screen.getByLabelText('Search help'), { target: { value: 'tooltip' } });
  expect(screen.getByRole('link', { name: 'About help' })).toBeTruthy();
  cleanup();
  app('/help/about-help');
  expect(screen.getByRole('heading', { level: 1, name: 'About help' })).toBeTruthy();
  cleanup();
  app('/help/nope');
  expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
});

test('panel: focus moves in on open, Escape closes it and returns focus to the Help link', () => {
  render(
    <MemoryRouter initialEntries={['/help']}>
      <HelpProvider>
        <PageHeader title="Profile" />
        <input aria-label="Draft" defaultValue="half-filled" />
        <HelpPanel />
      </HelpProvider>
    </MemoryRouter>,
  );
  const link = screen.getByRole('button', { name: 'Help' });
  link.focus();
  fireEvent.click(link);
  const panel = screen.getByRole('complementary', { name: 'About help' });
  expect(panel.getAttribute('aria-modal')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'About help' }));
  expect((screen.getByLabelText('Draft') as HTMLInputElement).value).toBe('half-filled');
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(document.activeElement).toBe(link);
  fireEvent.click(link);
  fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
  expect(document.activeElement).toBe(link);
});

test('the panel never renders an article the visitor cannot see (flag turns off)', () => {
  const { rerender } = render(
    <MemoryRouter initialEntries={['/help']}><HelpProvider><PageHeader title="P" /><HelpPanel /></HelpProvider></MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Help' }));
  expect(screen.getByRole('complementary')).toBeTruthy();
  auth = user([]);
  rerender(<MemoryRouter initialEntries={['/help']}><HelpProvider><PageHeader title="P" /><HelpPanel /></HelpProvider></MemoryRouter>);
  expect(screen.queryByRole('complementary')).toBeNull();
});
