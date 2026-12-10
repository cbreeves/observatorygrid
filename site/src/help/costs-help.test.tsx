// SPDX-License-Identifier: Apache-2.0
// The platform costs article and tips (T-117): access, tip keys, tab order and accessibility.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import type { CostsView, MonthView } from '../costs/types';

let auth: { status: string; permissions: string[]; features: string[]; ready: boolean };
const call = vi.hoisted(() => vi.fn());
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ ...auth, has: (p: string) => auth.permissions.includes(p), call, profile: null, refreshAccount: async () => undefined }),
}));
vi.mock('../admin/usage/Chart', () => ({ default: () => null }));

import App from '../App';
import CostsPage from '../costs/CostsPage';
import { ARTICLES, accessibleArticles, articlesForRoute, searchArticles } from '.';
import { GLOSSARY } from './glossary';

const st = (features: string[], signedIn = true) => ({ signedIn, permissions: signedIn ? ['authenticated'] : [], features, ready: true });
const ids = (features: string[], signedIn = true) => accessibleArticles(st(features, signedIn)).map((a) => a.id);

const month = (m: string, estimated = false): MonthView => ({
  month: m, estimated, services: [{ service: 'AWS Lambda', amount: 10, share: 1 }], usage: 10,
  adjustments: [{ name: 'Credit', amount: -2 }], net: 8, users: 40, visits: 2000, perUser: 0.2, perThousandVisits: 4,
});
const VIEW: CostsView = {
  fetchedAt: '2026-12-10T07:01:00.000Z', estimated: true, currency: 'USD',
  lastMonth: month('2026-11'), thisMonth: month('2026-12', true), daily: [], months: [month('2026-11'), month('2026-12', true)],
};

beforeEach(() => {
  auth = { status: 'signedIn', permissions: ['authenticated'], features: ['help', 'costs'], ready: true };
  call.mockReset().mockResolvedValue(VIEW);
});
afterEach(cleanup);

test('the costs article needs the costs flag and a signed-in visitor', () => {
  expect(ids(['help', 'costs'])).toContain('platform-costs');
  expect(ids(['help'])).not.toContain('platform-costs');
  expect(ids(['costs'])).toEqual([]);
  expect(ids(['help', 'costs'], false)).not.toContain('platform-costs');
  expect(ARTICLES.find((a) => a.id === 'platform-costs')!.routes).toEqual(['/costs']);
  expect(articlesForRoute('/costs', accessibleArticles(st(['help', 'costs']))).map((a) => a.id)).toEqual(['platform-costs']);
  expect(searchArticles('cost explorer', accessibleArticles(st(['help']))).map((a) => a.id)).not.toContain('platform-costs');
});

test('the article opens for people who may see it and is not found otherwise', () => {
  render(<MemoryRouter initialEntries={['/help/platform-costs']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { level: 1, name: 'Platform costs' })).toBeTruthy();
  cleanup();
  auth.features = ['help'];
  render(<MemoryRouter initialEntries={['/help/platform-costs']}><App /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
});

test('every costs tip key points at an article and anchor that exist', () => {
  const keys = ['cost-net-billed', 'cost-credits', 'cost-estimated', 'cost-per-thousand-visits'] as const;
  for (const k of keys) {
    const e = GLOSSARY[k] as { article?: string; anchor?: string; definition: string };
    expect(e.article, k).toBe('platform-costs');
    expect(ARTICLES.find((a) => a.id === e.article)!.html, k).toContain(`id="${e.anchor}"`);
    expect(e.definition.length, k).toBeLessThanOrEqual(200);
  }
});

test('the page shows its tips, the tab order includes them and there are no accessibility violations', async () => {
  const { container } = render(<MemoryRouter><CostsPage /></MemoryRouter>);
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  for (const name of [/^About Net billed/, /^About Credits/, /^About Estimate/, /^About Per 1,000 visits/]) {
    expect(screen.getAllByRole('button', { name }).length, String(name)).toBeGreaterThan(0);
  }
  await expectTabOrder(container, [/About Credits/, /About Net billed/, /About Estimate/, /About Credits/, /About Net billed/, /Data table: Net billed per month/, /About Per 1,000 visits/]);
  await expectNoAxeViolations(container);
});
