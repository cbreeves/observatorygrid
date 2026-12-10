// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';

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

const REQ = (o: object = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', title: 'Transit of WASP-12b', scienceCase: 'exoplanet-transit', status: 'published',
  publishedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ownerSub: 'sub-r', ...o,
});
const CLOSED = REQ({ id: '22222222-2222-4222-8222-222222222222', title: 'Old campaign', status: 'closed' });

beforeEach(() => {
  calls = [];
  call.mockImplementation(async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const c = { path, method: init.method ?? 'GET', body: init.body };
    calls.push(c);
    const h = routes[`${c.method} ${path}`];
    if (!h) throw new Error(`unexpected ${c.method} ${path}`);
    return h(c);
  });
  auth = { permissions: ['authenticated', 'requests:moderate'], features: ['requests'] };
  routes = { 'GET /admin/requests': () => ({ requests: [REQ(), CLOSED], recentDays: 30 }) };
  window.history.replaceState(null, '', '/admin?tab=requests');
});
afterEach(cleanup);

const view = () => render(<MemoryRouter><AdminPage /></MemoryRouter>).container;

test('the tab needs the flag and the permission', async () => {
  view();
  await screen.findByRole('tab', { name: 'Requests' });
  cleanup();
  auth = { permissions: ['authenticated', 'requests:moderate'], features: [] };
  view();
  expect(screen.queryByRole('tab', { name: 'Requests' })).toBeNull();
  cleanup();
  auth = { permissions: ['authenticated'], features: ['requests'] };
  view();
  expect(screen.queryByRole('tab', { name: 'Requests' })).toBeNull();
});

test('lists requests and filters by status', async () => {
  const c = view();
  await screen.findByText('Transit of WASP-12b');
  expect(screen.getByText('Old campaign')).toBeTruthy();
  expect(screen.getAllByText('Exoplanet transit')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'closed' } });
  expect(screen.queryByText('Transit of WASP-12b')).toBeNull();
  expect(screen.getByText('Old campaign')).toBeTruthy();
  await expectNoAxeViolations(c);
});

test('unpublish needs a reason, sends it and updates the row', async () => {
  const id = REQ().id;
  routes[`POST /admin/requests/${id}/unpublish`] = (c) => ({
    request: REQ({ status: 'draft', moderation: { reason: (c.body as { reason: string }).reason, at: '2026-12-09T00:00:00.000Z' } }),
  });
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Unpublish Transit of WASP-12b' }));
  const dialog = await screen.findByRole('dialog');
  const confirm = within(dialog).getByRole('button', { name: 'Unpublish' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: '  Not a real target  ' } });
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'Not a real target' });
  expect(screen.getByText(/unpublished: Not a real target/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Unpublish Transit of WASP-12b' })).toBeNull();
});

test('an API error keeps the dialog open', async () => {
  const { ApiError } = await import('../auth/api');
  routes[`POST /admin/requests/${REQ().id}/unpublish`] = () => {
    throw new ApiError(409, 'wrong_status', 'A closed request cannot be unpublished.');
  };
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Unpublish Transit of WASP-12b' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'x' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Unpublish' }));
  await within(dialog).findByText('A closed request cannot be unpublished.');
});

test('keyboard order: the tab list is one stop, then the toolbar, then each row\'s action', async () => {
  const c = view();
  await screen.findByText('Transit of WASP-12b');
  await expectNoAxeViolations(c);
  await expectTabOrder(c, ['Requests', /^Status/, 'Refresh', 'Unpublish Transit of WASP-12b']);
});

test('the unpublish dialog has no accessibility violations and starts on its first control', async () => {
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Unpublish Transit of WASP-12b' }));
  const dialog = await screen.findByRole('dialog');
  await expectNoAxeViolations(dialog);
  expect(within(dialog).getByRole('button', { name: /About Reason/ })).toBeTruthy();
});
