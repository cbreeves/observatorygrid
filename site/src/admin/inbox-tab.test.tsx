// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import { ISSUE_REPOSITORY } from '../config';

type Call = { path: string; method: string; body?: unknown };
let calls: Call[];
let routes: Record<string, (c: Call) => unknown>;
let auth: { permissions: string[]; features: string[] };

const call = vi.hoisted(() => vi.fn());
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    sub: 'sub-me', status: 'signedIn', ready: true, permissions: auth.permissions, features: auth.features,
    has: (p: string) => auth.permissions.includes(p), call, refreshAccount: async () => undefined,
  }),
}));
vi.mock('./usage/Chart', () => ({ default: () => null }));

import AdminPage from './AdminPage';
import InboxTab, { age } from './InboxTab';

const ITEM = { id: 'C-7K2QX', status: 'new', topic: 'bug', priority: false, subject: 'Maps fail', senderKind: 'account', createdAt: '2026-12-01T10:00:00.000Z' };
const DETAIL = (o: object = {}) => ({
  ...ITEM, message: '<b>Hello</b> write to sam@example.test', email: 'sender@example.test', name: 'Sam Sender', details: null,
  sender: { kind: 'account', sub: 'sub-sender' }, updatedAt: '2026-12-01T10:00:00.000Z', openedAt: null, closedAt: null,
  notes: null, issueUrl: null, expiresAt: null, replies: [], ...o,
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
  auth = { permissions: ['authenticated', 'inbox:manage'], features: ['contact'] };
  routes = {
    'GET /admin/inbox/count': () => ({ new: 2 }),
    'GET /admin/inbox': () => ({ messages: [ITEM], cursor: null, newCount: 2 }),
    'GET /admin/inbox/C-7K2QX': () => DETAIL(),
  };
  window.history.replaceState(null, '', '/admin?tab=inbox');
});
afterEach(cleanup);

const view = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>).container;

test('age is the largest whole unit', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  expect(age('2026-12-09T11:59:40Z', now)).toBe('just now');
  expect(age('2026-12-09T11:00:00Z', now)).toBe('1 hour ago');
  expect(age('2026-12-06T12:00:00Z', now)).toBe('3 days ago');
});

test('the tab carries the count of new messages, and needs the flag and the permission', async () => {
  view(<AdminPage />);
  const tab = await screen.findByRole('tab', { name: /Inbox/ });
  await waitFor(() => expect(within(tab).getByText('(2 new)')).toBeTruthy());
  cleanup();
  auth = { permissions: ['authenticated', 'inbox:manage'], features: [] };
  view(<AdminPage />);
  expect(screen.queryByRole('tab', { name: /Inbox/ })).toBeNull();
  cleanup();
  auth = { permissions: ['authenticated'], features: ['contact'] };
  view(<AdminPage />);
  expect(screen.queryByRole('tab', { name: /Inbox/ })).toBeNull();
});

test('lists messages and filters by status and topic', async () => {
  routes['GET /admin/inbox?status=open&topic=bug'] = () => ({ messages: [], cursor: null, newCount: 2 });
  const root = view(<InboxTab />);
  await screen.findByRole('button', { name: 'Maps fail' });
  await expectTabOrder(root, [/^Status/, /^Topic/, 'Refresh', 'Maps fail']);
  await expectNoAxeViolations(root);
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'open' } });
  fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'bug' } });
  await screen.findByText(/No messages match these filters/);
});

test('shows the message as plain text, with the sender, and sets its status', async () => {
  routes['PUT /admin/inbox/C-7K2QX'] = (c) => DETAIL({ status: (c.body as { status: string }).status });
  const root = view(<InboxTab />);
  fireEvent.click(await screen.findByRole('button', { name: 'Maps fail' }));
  await screen.findByRole('heading', { name: 'Maps fail' });
  expect(screen.getByText('<b>Hello</b> write to sam@example.test')).toBeTruthy();
  expect(root.querySelector('b')).toBeNull();
  expect(screen.getByRole('link', { name: 'sender@example.test' })).toBeTruthy();
  await expectNoAxeViolations(root);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && (c.body as { status?: string }).status === 'closed')).toBe(true));
});

test('the reply composer shows the exact email and sends the reply', async () => {
  routes['POST /admin/inbox/C-7K2QX/replies'] = () => ({});
  view(<InboxTab />);
  fireEvent.click(await screen.findByRole('button', { name: 'Maps fail' }));
  await screen.findByRole('heading', { name: 'Maps fail' });
  fireEvent.change(screen.getByLabelText(/Your reply/), { target: { value: 'Thanks, fixed.' } });
  const preview = screen.getByRole('region', { name: 'The email that will be sent' });
  expect(preview.textContent).toContain('To: sender@example.test');
  expect(preview.textContent).toContain('Subject: Re: Maps fail [C-7K2QX]');
  expect(preview.textContent).toContain('Thanks, fixed.');
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await screen.findByText('Reply sent.');
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ body: 'Thanks, fixed.' });
});

async function openDialog(message: object = {}) {
  routes['GET /admin/inbox/C-7K2QX'] = () => DETAIL(message);
  view(<InboxTab />);
  fireEvent.click(await screen.findByRole('button', { name: 'Maps fail' }));
  await screen.findByRole('heading', { name: 'Maps fail' });
  fireEvent.click(screen.getByRole('button', { name: /Create GitHub issue/ }));
  return screen.findByRole('dialog');
}

test('the GitHub dialog warns the repository is public and links without the sender', async () => {
  const dlg = await openDialog();
  expect(dlg.textContent).toContain('This repository is public.');
  const open = within(dlg).getByRole('link', { name: 'Open on GitHub' });
  expect(open.getAttribute('target')).toBe('_blank');
  expect(open.getAttribute('rel')).toBe('noopener noreferrer');
  const href = open.getAttribute('href') ?? '';
  expect(href.startsWith(`https://github.com/${ISSUE_REPOSITORY}/issues/new?`)).toBe(true);
  expect(new URL(href).searchParams.get('labels')).toBe('bug');
  for (const s of ['sender@example.test', 'Sam', 'sub-sender']) expect(decodeURIComponent(href)).not.toContain(s);
  // An address the sender wrote in the message is kept for the admin, with a warning.
  expect(within(dlg).getByRole('alert').textContent).toContain('sam@example.test');
});

test('the sender’s own address in the draft blocks the link until removed', async () => {
  const dlg = await openDialog();
  const body = within(dlg).getByLabelText(/^Body/);
  fireEvent.change(body, { target: { value: 'from sender@example.test' } });
  expect(within(dlg).queryByRole('link', { name: 'Open on GitHub' })).toBeNull();
  fireEvent.change(body, { target: { value: 'clean' } });
  expect(within(dlg).getByRole('link', { name: 'Open on GitHub' })).toBeTruthy();
});

test('the pasted issue address is validated, then saved', async () => {
  routes['PUT /admin/inbox/C-7K2QX/issue'] = (c) => DETAIL({ issueUrl: (c.body as { url: string }).url });
  const dlg = await openDialog();
  const field = within(dlg).getByLabelText(/Address of the issue/);
  const save = within(dlg).getByRole('button', { name: 'Save issue address' }) as HTMLButtonElement;
  fireEvent.change(field, { target: { value: 'https://github.com/other/repo/issues/4' } });
  expect(save.disabled).toBe(true);
  expect(within(dlg).getByText(/Paste the address of the new issue/)).toBeTruthy();
  fireEvent.change(field, { target: { value: `https://github.com/${ISSUE_REPOSITORY}/issues/12` } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls.find((c) => c.path.endsWith('/issue'))?.body).toEqual({ url: `https://github.com/${ISSUE_REPOSITORY}/issues/12` });
  expect(screen.getByRole('link', { name: new RegExp(`issues/12`) })).toBeTruthy();
});
