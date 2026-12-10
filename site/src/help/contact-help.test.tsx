// SPDX-License-Identifier: Apache-2.0
// The contact and Inbox articles and tips (T-113): access, tip keys, tab order and accessibility.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';

let auth: { status: string; permissions: string[]; features: string[]; ready: boolean };
const call = vi.hoisted(() => vi.fn());
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, has: (p: string) => auth.permissions.includes(p), call, profile: null, refreshAccount: async () => undefined }),
}));
vi.mock('../admin/usage/Chart', () => ({ default: () => null }));

import App from '../App';
import Contact from '../pages/Contact';
import InboxTab from '../admin/InboxTab';
import { ARTICLES, accessibleArticles, searchArticles } from '.';
import { GLOSSARY } from './glossary';

const st = (permissions: string[], features = ['help', 'contact']) => ({ signedIn: true, permissions, features, ready: true });
const ids = (permissions: string[], features?: string[]) => accessibleArticles(st(permissions, features)).map((a) => a.id);

beforeEach(() => {
  auth = { status: 'signedIn', permissions: ['authenticated'], features: ['help', 'contact'], ready: true };
  call.mockReset().mockImplementation(async (path: string) => (path === '/admin/inbox' ? { messages: [], cursor: null, newCount: 0 } : {}));
});
afterEach(cleanup);

test('the contact article needs the contact flag; the Inbox article also needs inbox:manage', () => {
  expect(ids(['authenticated'])).toContain('contacting-us');
  expect(ids(['authenticated'])).not.toContain('admin-inbox');
  expect(ids(['authenticated', 'admin'])).not.toContain('admin-inbox');
  expect(ids(['authenticated', 'inbox:manage'])).toContain('admin-inbox');
  expect(ids(['authenticated', 'inbox:manage'], ['help'])).not.toContain('admin-inbox');
  expect(ids(['authenticated'], ['help'])).not.toContain('contacting-us');
  expect(ids(['authenticated', 'inbox:manage'], ['contact'])).toEqual([]);
  expect(ARTICLES.find((a) => a.id === 'contacting-us')!.routes).toEqual(['/contact']);
  expect(ARTICLES.find((a) => a.id === 'admin-inbox')!.routes).toEqual(['/admin']);
});

test('the Inbox article is not searchable or openable without the permission', () => {
  expect(searchArticles('github issue', accessibleArticles(st(['authenticated']))).map((a) => a.id)).not.toContain('admin-inbox');
  expect(searchArticles('github issue', accessibleArticles(st(['authenticated', 'inbox:manage']))).map((a) => a.id)).toContain('admin-inbox');
  render(<MemoryRouter initialEntries={['/help/admin-inbox']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
});

test('the articles open for people who may see them', () => {
  auth.permissions = ['authenticated', 'inbox:manage'];
  render(<MemoryRouter initialEntries={['/help/admin-inbox']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { level: 1, name: 'Working the Inbox' })).toBeTruthy();
  cleanup();
  render(<MemoryRouter initialEntries={['/help/contacting-us']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { level: 1, name: 'Contacting us' })).toBeTruthy();
});

test('every tip key used by the form and the Inbox points at an article and anchor that exist', () => {
  for (const k of ['contact-topic', 'contact-email', 'inbox-notes', 'inbox-reply', 'issue-public', 'issue-url'] as const) {
    const e = GLOSSARY[k] as { article?: string; anchor?: string };
    const article = ARTICLES.find((a) => a.id === e.article);
    expect(article, k).toBeTruthy();
    expect(article!.html, k).toContain(`id="${e.anchor}"`);
    expect(['contacting-us', 'admin-inbox']).toContain(e.article);
  }
});

test('the contact form shows its tips, and the tab order includes them', async () => {
  const { container } = render(<MemoryRouter><Contact /></MemoryRouter>);
  const tips = screen.getAllByRole('button', { name: /^About (Topic|Email address)/ });
  expect(tips.length).toBe(2);
  await expectTabOrder(container, [
    /About Topic/, 'Topic', 'Subject', 'Message', /About Email address/, 'Email', 'Name (optional)', 'Include technical details', 'Send message',
  ]);
  await expectNoAxeViolations(container);
});

test('the Inbox message view and issue dialog carry their tips with no accessibility violations', async () => {
  call.mockImplementation(async (path: string) => {
    if (path === '/admin/inbox') return { messages: [{ id: 'C-1', status: 'open', topic: 'bug', priority: false, subject: 'Maps fail', senderKind: 'account', createdAt: '2026-12-01T10:00:00.000Z' }], cursor: null, newCount: 0 };
    return {
      id: 'C-1', status: 'open', topic: 'bug', priority: false, subject: 'Maps fail', senderKind: 'account', createdAt: '2026-12-01T10:00:00.000Z',
      message: 'It fails', email: 'sender@example.test', name: null, details: null, sender: { kind: 'account', sub: 'sub-s' },
      updatedAt: '2026-12-01T10:00:00.000Z', openedAt: null, closedAt: null, notes: null, issueUrl: null, expiresAt: null, replies: [],
    };
  });
  const { container } = render(<MemoryRouter><InboxTab /></MemoryRouter>);
  (await screen.findByRole('button', { name: 'Maps fail' })).click();
  await screen.findByRole('heading', { name: 'Maps fail' });
  expect(screen.getAllByRole('button', { name: /^About (Internal notes|Reply by email)/ }).length).toBe(2);
  await expectNoAxeViolations(container);
  screen.getByRole('button', { name: /Create GitHub issue/ }).click();
  const dialog = await screen.findByRole('dialog');
  expect(screen.getAllByRole('button', { name: /^About (Public issue|Issue address)/ }).length).toBe(2);
  await expectNoAxeViolations(dialog);
});
