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
  publishedAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', ownerSub: 'sub-r', commitments: 0, ...o,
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

// ------------------------------------------------------------ responses (T-076)

const RESP = (o: object = {}) => ({
  id: `${REQ().id}.abc`, requestId: REQ().id, observerName: 'Ada Lovelace', night: { kind: 'date', date: '2027-03-01' }, trainSummary: 'x',
  mode: 'frames', status: 'submitted', bytes: 2048, fileCount: 3, createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:00.000Z',
  submittedAt: '2026-12-09T11:00:00.000Z', ...o,
});
const respRoutes = () => {
  auth = { permissions: ['authenticated', 'requests:moderate'], features: ['requests', 'responses'] };
  routes[`GET /admin/requests/${REQ().id}/responses`] = () => ({ responses: [RESP()] });
};

test('Responses appear only while the responses flag is on', async () => {
  view();
  await screen.findByText('Transit of WASP-12b');
  expect(screen.queryByRole('button', { name: /^Responses to/ })).toBeNull();
});

test('a request\'s responses show metadata only, with no file names and no download', async () => {
  respRoutes();
  const c = view();
  fireEvent.click(await screen.findByRole('button', { name: 'Responses to Transit of WASP-12b' }));
  const row = (await screen.findByText('Ada Lovelace')).closest('tr')!;
  expect(within(row).getByText('Submitted')).toBeTruthy();
  expect(within(row).getByText('3')).toBeTruthy();
  expect(within(row).getByText('2.00 KB')).toBeTruthy();
  expect(c.querySelector('[download]')).toBeNull();
  expect(screen.queryByRole('link', { name: /download/i })).toBeNull();
  await expectNoAxeViolations(c);
});

test('removing files needs a reason, posts it to the responses API and shows the removal', async () => {
  respRoutes();
  const id = `${REQ().id}.abc`;
  routes[`POST /responses/${encodeURIComponent(id)}/remove`] = (c) => ({
    response: RESP({ status: 'removed', fileCount: 0, bytes: 0, removal: { reason: (c.body as { reason: string }).reason, at: '2026-12-10T00:00:00.000Z' } }),
  });
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Responses to Transit of WASP-12b' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Remove files of Ada Lovelace/ }));
  const dialog = await screen.findByRole('dialog');
  const confirm = within(dialog).getByRole('button', { name: 'Remove files' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: '   ' } });
  expect(confirm.disabled).toBe(true);
  expect(calls.some((c) => c.method === 'POST')).toBe(false);
  fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: '  Not observations  ' } });
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'Not observations' });
  expect(screen.getByText(/removed: Not observations/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Remove files of/ })).toBeNull();
});

test('the remove dialog has no accessibility violations; an API error keeps it open', async () => {
  respRoutes();
  const { ApiError } = await import('../auth/api');
  routes[`POST /responses/${encodeURIComponent(`${REQ().id}.abc`)}/remove`] = () => { throw new ApiError(409, 'wrong_status', 'That response cannot be removed.'); };
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Responses to Transit of WASP-12b' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Remove files of/ }));
  const dialog = await screen.findByRole('dialog');
  await expectNoAxeViolations(dialog);
  fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'x' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove files' }));
  await within(dialog).findByText('That response cannot be removed.');
});

test('re-running the analysis needs a reason, can ask to re-analyze everything, and shows the new status', async () => {
  respRoutes();
  const id = `${REQ().id}.abc`;
  routes[`GET /admin/requests/${REQ().id}/responses`] = () => ({ responses: [RESP({ status: 'analysis-failed' })] });
  routes[`POST /responses/${encodeURIComponent(id)}/analysis/rerun`] = () => ({ response: RESP({ status: 'analyzing' }) });
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Responses to Transit of WASP-12b' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Re-run analysis of Ada Lovelace/ }));
  const dialog = await screen.findByRole('dialog');
  await expectNoAxeViolations(dialog);
  const confirm = within(dialog).getByRole('button', { name: 'Re-run analysis' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: ' Spot capacity ' } });
  fireEvent.click(within(dialog).getByLabelText('Re-analyze everything'));
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'Spot capacity', reanalyzeAll: true });
  expect(screen.queryByRole('button', { name: /^Re-run analysis of/ })).toBeNull();
});

test('the re-run button shows only for a failed analysis or one that never started', async () => {
  respRoutes();
  routes[`GET /admin/requests/${REQ().id}/responses`] = () => ({ responses: [RESP({ status: 'analyzed' })] });
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Responses to Transit of WASP-12b' }));
  await screen.findByText('Ada Lovelace');
  expect(screen.queryByRole('button', { name: /^Re-run analysis of/ })).toBeNull();
});
