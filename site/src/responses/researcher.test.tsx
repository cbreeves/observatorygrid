// SPDX-License-Identifier: Apache-2.0
// The researcher's responses screens (T-076; docs/design/request-responses.md §5, §7).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiError } from '../auth/api';
import { visibleItems } from '../features/nav';
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense';
import { expectNoAxeViolations } from '../test/helpers';
import type { CommentView, FileView, ResponseView } from './types';

type Call = { path: string; method: string; body?: unknown };
let calls: Call[];
let handler: (c: Call) => unknown;
const stableCall = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const c = { path, method: init.method ?? 'GET', body: init.body };
  calls.push(c);
  return handler(c);
};
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call: stableCall }) }));

import RequestResponsesPage from './RequestResponsesPage';
import ResponsePage from './ResearcherResponsePage';

const RID = '11111111-1111-4111-8111-111111111111';
const ID = `${RID}.abc`;
const REQUEST = {
  id: RID, title: 'Transit of WASP-12b', status: 'published',
  time: { mode: 'windows', windows: [{ startUtc: '2027-03-01T20:00:00.000Z', endUtc: '2027-03-01T23:00:00.000Z' }] },
};
const response = (o: Partial<ResponseView> = {}): ResponseView => ({
  id: ID, requestId: RID, observerName: 'Ada Lovelace', night: { kind: 'window', index: 0 }, trainSummary: '80 mm f/5 refractor, mono camera',
  siteRegion: { lat: 52, lon: -1 }, mode: 'frames',
  license: { version: OBSERVATION_LICENSE.version, acceptedAt: '2026-12-09T10:00:00.000Z', grantees: { researcherName: 'Dr Grace Hopper', institution: 'Example University' } },
  note: 'Thin cloud after 22:00.', status: 'submitted', bytes: 3 * 1024 * 1024, fileCount: 2, createdAt: '2026-12-09T10:00:00.000Z',
  updatedAt: '2026-12-09T11:00:00.000Z', submittedAt: '2026-12-09T11:00:00.000Z', ...o,
});
const FILES: FileView[] = [
  {
    id: 'f1', category: 'science', group: 'WASP-12/R', name: 'light_001.fits', bytes: 2 * 1024 * 1024, uploadedAt: '2026-12-09T10:30:00.000Z',
    inspection: { status: 'ok', format: 'fits', properties: { exposureS: 120, filter: 'R', imageType: 'Light Frame', width: 4144, height: 2822 }, hasLocation: true, hasObserver: false },
    warnings: [{ code: 'location-present', message: 'The header holds the site’s coordinates.', blocking: false }],
  },
  { id: 'f2', category: 'dark', group: '120s -10C', name: 'dark_001.fits', bytes: 1024 * 1024, uploadedAt: '2026-12-09T10:31:00.000Z', warnings: [] },
];
const comment = (o: Partial<CommentView> = {}): CommentView => ({ id: 'c1', role: 'observer', mine: false, text: 'Hello <b>there</b>', createdAt: '2026-12-09T12:00:00.000Z', ...o });

let comments: CommentView[];
beforeEach(() => {
  calls = [];
  comments = [comment()];
  handler = (c) => {
    if (c.path === `/requests/${RID}`) return { request: REQUEST };
    if (c.path === `/requests/${RID}/responses`) return { responses: [response(), response({ id: `${RID}.def`, observerName: 'Grace H', status: 'analyzed', receivedAt: '2026-12-10T08:00:00.000Z' })] };
    if (c.path === `/responses/${encodeURIComponent(ID)}` && c.method === 'GET') return { response: response(), files: FILES };
    if (c.path.endsWith('/comments') && c.method === 'GET') return { comments };
    if (c.path.endsWith('/comments') && c.method === 'POST') {
      const made = comment({ id: 'c2', role: 'researcher', mine: true, text: (c.body as { text: string }).text, createdAt: new Date().toISOString() });
      comments = [...comments, made];
      return { comment: made };
    }
    if (c.path.endsWith('/received')) return { response: response({ receivedAt: '2026-12-10T09:00:00.000Z' }) };
    throw new Error(`unexpected ${c.method} ${c.path}`);
  };
});
afterEach(cleanup);

const mountList = () =>
  render(
    <MemoryRouter initialEntries={[`/requests/${RID}/responses`]}>
      <Routes><Route path="/requests/:id/responses" element={<RequestResponsesPage />} /></Routes>
    </MemoryRouter>,
  );
const mountOne = () =>
  render(
    <MemoryRouter initialEntries={[`/responses/${ID}`]}>
      <Routes><Route path="/responses/:id" element={<ResponsePage />} /></Routes>
    </MemoryRouter>,
  );

test('the list shows observer, night, train, region, files, size and status of the request\'s submitted responses only', async () => {
  const c = mountList().container;
  await screen.findByText('Ada Lovelace');
  const row = screen.getByText('Ada Lovelace').closest('tr')!;
  for (const text of ['Window 1: 2027-03-01 20:00 UTC', '80 mm f/5 refractor, mono camera', '52°N 1°W (rounded to 1°)', '2', '3.00 MB', 'Submitted']) {
    expect(within(row).getByText(text)).toBeTruthy();
  }
  expect(screen.getByText(/received 2026-12-10/)).toBeTruthy();
  // Only the request's own list is asked for (the API answers 404 for anyone else's request).
  expect(calls.map((x) => x.path)).toEqual([`/requests/${RID}`, `/requests/${RID}/responses`]);
  expect(calls.every((x) => x.method === 'GET')).toBe(true);
  await expectNoAxeViolations(c);
});

test('another researcher\'s request: the API refusal is shown, no rows', async () => {
  handler = () => { throw new ApiError(404, 'not_found', 'No such request.'); };
  mountList();
  expect(await screen.findByText('No such request.')).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
});

test('an empty list says so', async () => {
  const base = handler;
  handler = (c) => (c.path.endsWith('/responses') ? { responses: [] } : base(c));
  mountList();
  expect(await screen.findByText('Nobody has submitted a response yet.')).toBeTruthy();
});

test('the response page shows the file tree with inspection and warnings, the license record and the comments', async () => {
  const c = mountOne().container;
  await screen.findByRole('heading', { name: 'Response from Ada Lovelace' });
  expect(screen.getByText('Science frames')).toBeTruthy();
  expect(screen.getByText('Dark frames')).toBeTruthy();
  expect(screen.getByText('light_001.fits')).toBeTruthy();
  expect(screen.getByText(/Light Frame, 120 s, filter R, 4144×2822/)).toBeTruthy();
  expect(screen.getByText(/Not inspected yet/)).toBeTruthy();
  expect(screen.getByText('The header holds the site’s coordinates.')).toBeTruthy();
  const license = screen.getByRole('region', { name: 'License' });
  expect(within(license).getByText(OBSERVATION_LICENSE.version)).toBeTruthy();
  expect(within(license).getByText('Dr Grace Hopper, Example University')).toBeTruthy();
  expect(within(license).getByRole('link', { name: /Read the Observation License/ }).getAttribute('href')).toBe('/legal/observation-license');
  expect(license.querySelector('details')).toBeNull();
  expect(screen.getByText('Thin cloud after 22:00.')).toBeTruthy();
  await expectNoAxeViolations(c);
});

test('no download control exists: no links to files, no download buttons, no download attribute', async () => {
  const c = mountOne().container;
  await screen.findByText('light_001.fits');
  expect(c.querySelector('[download]')).toBeNull();
  const labels = [...c.querySelectorAll('a, button')].map((e) => (e.textContent ?? '').toLowerCase());
  expect(labels.filter((t) => /download|get file|save/.test(t))).toEqual([]);
  // File names are plain text, not links.
  expect(screen.getByText('light_001.fits').closest('a')).toBeNull();
  expect(calls.every((x) => !/download|url/i.test(x.path))).toBe(true);
});

test('comments are shown as text, never HTML; a new comment is posted as text and appended', async () => {
  const c = mountOne().container;
  expect(await screen.findByText('Hello <b>there</b>')).toBeTruthy();
  expect(c.querySelector('p b')).toBeNull();
  const box = screen.getByLabelText(/Add a comment/);
  fireEvent.change(box, { target: { value: '  Thank you  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Post comment' }));
  await screen.findByText('Thank you');
  expect(calls.find((x) => x.method === 'POST')).toEqual({ path: `/responses/${encodeURIComponent(ID)}/comments`, method: 'POST', body: { text: 'Thank you' } });
  expect((screen.getByLabelText(/Add a comment/) as HTMLTextAreaElement).value).toBe('');
});

test('Mark received posts once and shows the date', async () => {
  mountOne();
  fireEvent.click(await screen.findByRole('button', { name: 'Mark received' }));
  await screen.findByText(/Marked received on 2026-12-10/);
  expect(screen.queryByRole('button', { name: 'Mark received' })).toBeNull();
  expect(calls.filter((x) => x.path.endsWith('/received'))).toHaveLength(1);
});

test('a removed response shows the reason, no received button and no comment box', async () => {
  const base = handler;
  handler = (c) => (c.path === `/responses/${encodeURIComponent(ID)}` ? { response: response({ status: 'removed', removal: { reason: 'Not observations', at: '2026-12-10T00:00:00.000Z' } }), files: [] } : base(c));
  mountOne();
  expect(await screen.findByText(/removed this response’s files: Not observations/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Mark received' })).toBeNull();
  expect(screen.queryByLabelText(/Add a comment/)).toBeNull();
  expect(screen.getByText('There are no files.')).toBeTruthy();
});

test('a response that is not yours (404) shows the refusal', async () => {
  handler = () => { throw new ApiError(404, 'not_found', 'No such response.'); };
  mountOne();
  expect(await screen.findByText('No such response.')).toBeTruthy();
});

test('the pages are reachable only while the responses flag is on, for researchers', () => {
  const state = (features: string[], permissions: string[]) => ({ ready: true, signedIn: true, features, permissions });
  const ids = (s: ReturnType<typeof state>) => visibleItems('route', s).map((i) => i.id);
  expect(ids(state(['requests'], ['requests:create']))).toEqual([]);
  expect(ids(state(['responses'], ['requests:create']))).toEqual(['request-responses']);
  expect(ids(state(['responses'], ['observer']))).toEqual([]);
  expect(ids(state(['responses'], ['requests:moderate']))).toEqual(['admin.responses']);
});
