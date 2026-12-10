// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ApiError } from '../auth/api';
import { visibleItems } from '../features/nav';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import type { CostsView, MonthView } from './types';

let respond: () => unknown;
const call = async () => respond();
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call }) }));
// uPlot draws to a canvas, which jsdom lacks: show what each chart was given instead.
vi.mock('../admin/usage/Chart', () => ({
  default: (p: { title: string; data: unknown; series: { label: string }[] }) => (
    <div data-testid="chart" data-title={p.title} data-series={p.series.map((s) => s.label).join('|')} data-data={JSON.stringify(p.data)} />
  ),
}));

import CostsPage from './CostsPage';
import { describeService, GENERIC_DESCRIPTION } from './describe';

const month = (m: string, extra: Partial<MonthView> = {}): MonthView => ({
  month: m, estimated: false,
  services: [
    { service: 'AWS Lambda', amount: 6, share: 0.6 },
    { service: 'Amazon Frobnicator', amount: 3.5, share: 0.35 },
    { service: 'Other', amount: 0.5, share: 0.05, count: 3 },
  ],
  usage: 10, adjustments: [{ name: 'Credit', amount: -2 }, { name: 'Tax', amount: 0.8 }], net: 8.8,
  users: 40, visits: 2000, perUser: 0.22, perThousandVisits: 4.4, ...extra,
});
const VIEW: CostsView = {
  fetchedAt: '2026-12-10T07:01:00.000Z', estimated: true, currency: 'USD',
  lastMonth: month('2026-11'), thisMonth: month('2026-12', { estimated: true, users: null, perUser: null }),
  daily: [
    { day: '2026-12-01', services: [{ service: 'AWS Lambda', amount: 1 }, { service: 'Other', amount: 0.1 }] },
    { day: '2026-12-02', services: [{ service: 'AWS Lambda', amount: 2 }, { service: 'Other', amount: 0.2 }] },
  ],
  months: [month('2026-11'), month('2026-12', { estimated: true, users: null, perUser: null })],
};

const renderPage = async () => {
  const r = render(<MemoryRouter><CostsPage /></MemoryRouter>);
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return r;
};

beforeEach(() => { respond = () => VIEW; });
afterEach(cleanup);

describe('navigation', () => {
  const ids = (features: string[], signedIn = true) =>
    visibleItems('left', { signedIn, ready: true, permissions: signedIn ? ['authenticated'] : [], features }).map((n) => n.id);
  test('Platform costs needs the costs flag and a signed-in user', () => {
    expect(ids(['costs'])).toContain('platform-costs');
    expect(ids([])).not.toContain('platform-costs');
    expect(ids(['costs'], false)).not.toContain('platform-costs');
  });
});

describe('describeService', () => {
  test('known services have a description, unknown ones a generic one', () => {
    expect(describeService('AWS Lambda')).toBe('runs the API');
    expect(describeService('Amazon Frobnicator')).toBe(GENERIC_DESCRIPTION);
  });
});

describe('Platform costs page', () => {
  test('renders both month tables with adjustments and net billed', async () => {
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Platform costs' })).toBeTruthy();
    const last = screen.getByRole('table', { name: /Last month \(November 2026\)/ });
    expect(within(last).getByText('$6.00')).toBeTruthy();
    expect(within(last).getByText('60 %')).toBeTruthy();
    expect(within(last).getByText('Credits')).toBeTruthy();
    expect(within(last).getByText('Tax')).toBeTruthy();
    expect(within(last).getByText('$8.80')).toBeTruthy();
    expect(within(last).getByText(/runs the API/)).toBeTruthy();
    const now = screen.getByRole('table', { name: /This month to date \(December 2026\), estimate/ });
    expect(within(now).getByText('Net billed')).toBeTruthy();
  });

  test('shows data-as-of and the estimate note', async () => {
    await renderPage();
    expect(screen.getByText(/Data as of/)).toBeTruthy();
    expect(screen.getByText(/estimates until AWS finalizes the bill/)).toBeTruthy();
  });

  test('shows the Other grouping and a generic description for an unknown service', async () => {
    await renderPage();
    const last = screen.getByRole('table', { name: /Last month/ });
    expect(within(last).getByText(/3 services each under 1 %/)).toBeTruthy();
    expect(within(last).getByText(new RegExp(GENERIC_DESCRIPTION))).toBeTruthy();
  });

  test('daily chart is stacked with a table alternative', async () => {
    await renderPage();
    const chart = screen.getAllByTestId('chart').find((c) => c.getAttribute('data-title')?.startsWith('Daily'))!;
    // Tallest running total first, so the lower layers draw on top.
    expect(chart.getAttribute('data-series')).toBe('Other|AWS Lambda');
    const data = JSON.parse(chart.getAttribute('data-data')!);
    expect(data[1]).toEqual([1.1, 2.2].map((v) => expect.closeTo(v, 5)));
    expect(data[2]).toEqual([1, 2]);
    const table = screen.getByRole('table', { name: 'Daily cost by service, this month', hidden: true });
    expect(within(table).getByRole('columnheader', { name: 'Other', hidden: true })).toBeTruthy();
  });

  test('12-month chart and table', async () => {
    await renderPage();
    expect(screen.getAllByTestId('chart').some((c) => c.getAttribute('data-title') === 'Net billed per month')).toBe(true);
    expect(screen.getByRole('table', { name: 'Net billed per month', hidden: true })).toBeTruthy();
  });

  test('per-user and per-1,000-visits figures, with a dash where there is nothing to divide by', async () => {
    await renderPage();
    const t = screen.getByRole('table', { name: /per user and per 1,000 visits/ });
    const rows = within(t).getAllByRole('row');
    expect(within(rows[1]).getAllByText('—')).toHaveLength(2); // December: no users
    expect(within(rows[2]).getByText('$0.22')).toBeTruthy();
    expect(within(rows[2]).getByText('$4.40')).toBeTruthy();
    expect(screen.getByText(/divided by the number of registered users/)).toBeTruthy();
  });

  test('empty state before the first fetch', async () => {
    respond = () => { throw new ApiError(503, 'not_yet_available', 'x'); };
    await renderPage();
    expect(screen.getByText(/not available yet/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('other errors are shown', async () => {
    respond = () => { throw new ApiError(500, 'boom', 'Server trouble'); };
    await renderPage();
    expect(screen.getByText('Server trouble')).toBeTruthy();
  });

  test('tab order and axe', async () => {
    const { container } = await renderPage();
    await expectTabOrder(container, [
      /About Credits/, /About Net billed/, /About Estimate/, /About Credits/, /About Net billed/,
      /Data table: Daily cost by service/, /Data table: Net billed per month/, /About Per 1,000 visits/,
    ]);
    await expectNoAxeViolations(container);
  });
});
