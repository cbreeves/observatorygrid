// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ApiError } from '../auth/api';
import { checkWindow, PERIODS } from './usage/metricWindow';
import {
  afterWindowChange, counterRange, DEFAULT_SEL, formatTime, fromLocalInput, lambdaRange, lambdaSeries, paramsToSel, periodReasons,
  selToParams, toLocalInput, type LambdaResponse, type UsageSel,
} from './usage/model';

let held: string[];
let paths: string[];
let respond: (path: string) => unknown;

// `call` is stable between renders, as in the real context.
const call = async (path: string) => {
  paths.push(path);
  return respond(path);
};
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ sub: 'me', status: 'signedIn', get permissions() { return held; }, features: [], ready: true, has: (p: string) => held.includes(p), call }),
}));
// uPlot draws to a canvas, which jsdom lacks: show what each chart was given instead.
vi.mock('./usage/Chart', () => ({
  default: (p: { title: string; xLabel: string; data: unknown }) => (
    <div data-testid="chart" data-title={p.title} data-xlabel={p.xLabel} data-data={JSON.stringify(p.data)} />
  ),
}));

import AdminPage from './AdminPage';

// The API's own rules, read from its source (no imports of its own).
const apiRules = Object.values(import.meta.glob('../../../api/src/lib/metric-window.ts', { eager: true }))[0] as typeof import('./usage/metricWindow');

const NOW = Date.parse('2026-12-09T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeEach(() => {
  held = ['authenticated', 'usage:read'];
  paths = [];
  window.history.replaceState(null, '', '/admin');
  respond = (path) => {
    if (path.startsWith('/usage/counters')) return COUNTERS;
    return lambdaResponse([60, 120]);
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const COUNTERS = {
  from: '2026-11-10',
  to: '2026-12-09',
  bucket: 'day',
  series: [
    { start: '2026-12-08', views: 10, visits: 4, signedInViews: 2 },
    { start: '2026-12-09', views: 5, visits: 3, signedInViews: 1 },
  ],
  totals: { views: 15, visits: 7, signedInViews: 3 },
  topPages: [{ page: 'home', views: 15, visits: 7, signedInViews: 3 }],
  topReferrers: [{ host: 'example.org', visits: 5 }],
  api: [{ route: 'GET /api/me', total: 200, '2xx': 180, '3xx': 0, '4xx': 10, '5xx': 10 }],
  events: [{ name: 'signup', count: 3 }],
};

function lambdaResponse(invocations: number[]): LambdaResponse {
  const n = invocations.length;
  return {
    from: '2026-12-08T12:00:00.000Z',
    to: '2026-12-09T12:00:00.000Z',
    period: 300,
    timestamps: Array.from({ length: n }, (_, i) => new Date(NOW + i * 300_000).toISOString()),
    functions: [
      {
        label: 'auth',
        invocations,
        errors: invocations.map(() => 0),
        durationAvg: invocations.map(() => 12),
        durationP50: invocations.map(() => 10),
        durationMax: invocations.map(() => 30),
      },
    ],
  };
}

// ------------------------------------------------------------ bucket rules

const WINDOWS: { name: string; from: number; to: number }[] = [
  { name: '1h', from: NOW - HOUR, to: NOW },
  { name: '24h', from: NOW - DAY, to: NOW },
  { name: '25h', from: NOW - 25 * HOUR, to: NOW },
  { name: '5d', from: NOW - 5 * DAY, to: NOW },
  { name: '7d', from: NOW - 7 * DAY, to: NOW },
  { name: '30d', from: NOW - 30 * DAY, to: NOW },
  { name: '16d ago, 1h long', from: NOW - 16 * DAY, to: NOW - 16 * DAY + HOUR },
  { name: '64d ago, 1d long', from: NOW - 64 * DAY, to: NOW - 63 * DAY },
  { name: '400d', from: NOW - 400 * DAY, to: NOW },
  { name: '500d ago', from: NOW - 500 * DAY, to: NOW - 499 * DAY },
  { name: 'future end', from: NOW - HOUR, to: NOW + 3 * DAY },
  { name: 'reversed', from: NOW, to: NOW - HOUR },
];

test('bucket rules match the API, window by window', () => {
  const api = apiRules;
  for (const w of WINDOWS) {
    for (const period of PERIODS) {
      const input = { from: w.from, to: w.to, period, now: NOW };
      expect(checkWindow(input), `${w.name} @ ${period}`).toEqual(api.checkWindow(input));
    }
  }
  expect(PERIODS).toEqual(api.PERIODS);
});

test('a bucket is disabled with the API reason; the allowed ones are known', () => {
  const allowed = (from: number, to: number) => [...periodReasons({ from, to }, NOW)].filter(([, r]) => r === null).map(([p]) => p);
  expect(allowed(NOW - HOUR, NOW)).toEqual([...PERIODS]);
  expect(allowed(NOW - 7 * DAY, NOW)).toEqual([900, 1800, 3600, 21600, 86400]);
  expect(allowed(NOW - 30 * DAY, NOW)).toEqual([1800, 3600, 21600, 86400]);
  expect(allowed(NOW - 64 * DAY, NOW - 63 * DAY)).toEqual([3600, 21600, 86400]);
  const reasons = periodReasons({ from: NOW - 7 * DAY, to: NOW }, NOW);
  expect(reasons.get(300)).toMatch(/2016 buckets; at most 1440/);
  expect(reasons.get(60)).toMatch(/at most 1440/);
  expect(periodReasons(null, NOW).get(60)).toMatch(/start and end/);
});

test('changing the window switches an invalid bucket to the smallest valid one, with a notice', () => {
  const sel = { win: '7d', from: '', to: '', period: 60, fn: '' };
  const out = afterWindowChange(sel, NOW);
  expect(out.sel.period).toBe(900);
  expect(out.notice).toMatch(/1 min to 15 min/);
  expect(out.notice).toMatch(/1440/);
  const keep = afterWindowChange({ ...sel, win: '1h' }, NOW);
  expect(keep.sel.period).toBe(60);
  expect(keep.notice).toBeNull();
  // nothing valid: the selection stays, the refusal is shown instead
  const old = afterWindowChange({ win: 'custom', from: new Date(NOW - 500 * DAY).toISOString(), to: new Date(NOW - 499 * DAY).toISOString(), period: 60, fn: '' }, NOW);
  expect(old.sel.period).toBe(60);
  expect(old.notice).toBeNull();
  expect(old.check?.ok).toBe(false);
});

// ------------------------------------------------------------ data

test('empty buckets: counts are 0, durations are gaps', () => {
  const res = lambdaResponse([5, 0, 0]);
  const f = { ...res.functions[0], invocations: [5, null, 0], errors: [null, null, null], durationAvg: [10, null, null], durationP50: [9, null, null], durationMax: [20, null, null] };
  const s = lambdaSeries(res, f);
  expect(s.invocations).toEqual([5, 0, 0]);
  expect(s.errors).toEqual([0, 0, 0]);
  expect(s.avg).toEqual([10, null, null]);
  expect(s.p50).toEqual([9, null, null]);
  expect(s.max).toEqual([20, null, null]);
  expect(s.time[1] - s.time[0]).toBe(300);
});

test('times are shown in the named time zone', () => {
  const t = Date.parse('2026-12-09T23:30:00Z') / 1000;
  expect(formatTime(t, 'UTC')).toMatch(/23:30/);
  expect(formatTime(t, 'Asia/Tokyo')).toMatch(/08:30/);
  expect(formatTime(t, 'America/New_York')).toMatch(/18:30/);
});

test('custom time inputs round-trip through the browser time zone', () => {
  const iso = '2026-12-09T10:15:00.000Z';
  expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  expect(toLocalInput('')).toBe('');
  expect(fromLocalInput('')).toBe('');
});

test('counter windows: presets end today (UTC); custom ones are checked', () => {
  const c = { win: '7', from: '', to: '', bucket: 'day' as const };
  expect(counterRange(c, NOW)).toEqual({ from: '2026-12-03', to: '2026-12-09' });
  expect(counterRange({ ...c, win: '365' }, NOW)).toEqual({ from: '2025-12-10', to: '2026-12-09' });
  expect(counterRange({ ...c, win: 'custom' }, NOW)).toHaveProperty('error');
  expect(counterRange({ ...c, win: 'custom', from: '2026-12-09', to: '2026-12-01' }, NOW)).toHaveProperty('error');
  expect(counterRange({ ...c, win: 'custom', from: '2024-01-01', to: '2026-01-01' }, NOW)).toHaveProperty('error');
  expect(counterRange({ ...c, win: 'custom', from: '2026-12-01', to: '2026-12-09' }, NOW)).toEqual({ from: '2026-12-01', to: '2026-12-09' });
});

test('lambda range: presets end now; custom needs both ends', () => {
  const base = { win: '3h', from: '', to: '', period: 60, fn: '' };
  expect(lambdaRange(base, NOW)).toEqual({ from: NOW - 3 * HOUR, to: NOW });
  expect(lambdaRange({ ...base, win: 'custom' }, NOW)).toBeNull();
});

// ------------------------------------------------------------ URL

test('selections round-trip through the URL query', () => {
  const sel: UsageSel = {
    counters: { win: 'custom', from: '2026-11-01', to: '2026-11-30', bucket: 'week' },
    lambda: { win: 'custom', from: '2026-12-08T10:00:00.000Z', to: '2026-12-08T22:00:00.000Z', period: 900, fn: 'profile' },
  };
  expect(paramsToSel(new URLSearchParams(selToParams(sel).toString()))).toEqual(sel);
  const preset: UsageSel = { counters: { win: '90', from: '', to: '', bucket: 'month' }, lambda: { win: '7d', from: '', to: '', period: 3600, fn: '' } };
  expect(paramsToSel(selToParams(preset))).toEqual(preset);
  expect(selToParams(DEFAULT_SEL).toString()).toBe('');
  expect(paramsToSel(new URLSearchParams(''))).toEqual(DEFAULT_SEL);
});

test('unknown or malformed URL values fall back to the defaults', () => {
  const sel = paramsToSel(new URLSearchParams('cw=9&cb=year&lw=2y&lp=7&lfrom=nope&cfrom=x'));
  expect(sel).toEqual(DEFAULT_SEL);
});

// ------------------------------------------------------------ the tab

test('the Usage tab is shown for usage:read without admin, and only that tab', () => {
  render(<AdminPage />);
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Usage']);
  cleanup();
  held = ['authenticated', 'admin'];
  render(<AdminPage />);
  expect(screen.queryByRole('tab', { name: 'Usage' })).toBeNull();
  cleanup();
  held = ['authenticated', 'admin', 'usage:read'];
  render(<AdminPage />);
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Permissions', 'Roles', 'Users', 'Routes', 'Features', 'Audit', 'Usage']);
});

test('shows counters, tables with totals, and Lambda charts', async () => {
  render(<AdminPage />);
  await screen.findByText(/Window totals/);
  expect(screen.getByRole('table', { name: 'API calls by route' })).toBeTruthy();
  const api = within(screen.getByRole('table', { name: 'API calls by route' }));
  expect(api.getAllByText('5.0%')).toHaveLength(4); // 10 of 200 for 4xx and 5xx, in the route row and the total row
  expect(paths.some((p) => /^\/usage\/counters\?from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d&bucket=day$/.test(p))).toBe(true);
  await waitFor(() => expect(screen.getAllByTestId('chart').length).toBeGreaterThanOrEqual(3));
  const titles = screen.getAllByTestId('chart').map((c) => c.getAttribute('data-title'));
  expect(titles).toEqual(['Page views and visits', 'auth: invocations and errors', 'auth: execution time']);
  const lambdaPath = paths.find((p) => p.startsWith('/usage/lambda'))!;
  expect(lambdaPath).toMatch(/period=300/);
  expect(lambdaPath).not.toMatch(/functions=/);
  expect(screen.getAllByTestId('chart')[1].getAttribute('data-xlabel')).toMatch(/^Time \(.+\)$/);
});

test('empty Lambda window says so', async () => {
  respond = (path) => (path.startsWith('/usage/counters') ? COUNTERS : lambdaResponse([0, 0]));
  render(<AdminPage />);
  await screen.findByText('No invocations in this window.');
});

test('an API error is shown in place and the selection is kept', async () => {
  respond = (path) => {
    if (path.startsWith('/usage/lambda')) throw new ApiError(400, 'invalid_window', 'The window is wrong.');
    return COUNTERS;
  };
  render(<AdminPage />);
  const alert = await screen.findByText('The window is wrong.');
  expect(alert.getAttribute('role')).toBe('alert');
  fireEvent.change(screen.getAllByLabelText(/Window/)[1], { target: { value: '3h' } });
  expect((screen.getAllByLabelText(/Window/)[1] as HTMLSelectElement).value).toBe('3h');
  expect(window.location.search).toContain('lw=3h');
  expect(screen.getByText(/Window totals/)).toBeTruthy(); // the other section is untouched
});

test('choosing a window disables unavailable buckets with the reason, switches the bucket, and updates the URL', async () => {
  render(<AdminPage />);
  await screen.findByText(/Window totals/);
  const win = screen.getAllByLabelText(/Window/)[1];
  fireEvent.change(win, { target: { value: '7d' } });
  const buckets = screen.getAllByLabelText(/Bucket/)[1] as HTMLSelectElement;
  expect(buckets.value).toBe('900');
  const oneMin = within(buckets).getByRole('option', { name: /^1 min/ }) as HTMLOptionElement;
  expect(oneMin.disabled).toBe(true);
  expect(oneMin.title).toMatch(/at most 1440/);
  expect(screen.getByRole('status').textContent).toMatch(/changed from 5 min to 15 min/);
  expect(window.location.search).toContain('lw=7d');
  expect(window.location.search).toContain('lp=900');
  await waitFor(() => expect(paths.some((p) => p.includes('period=900'))).toBe(true));
});

test('a bookmarked URL restores the selections', async () => {
  window.history.replaceState(null, '', '/admin?tab=usage&cw=90&cb=week&lw=3h&lp=60&lf=auth');
  render(<AdminPage />);
  await screen.findByText(/Window totals/);
  expect(paths.some((p) => /bucket=week$/.test(p))).toBe(true);
  await waitFor(() => expect(paths.some((p) => /period=60&functions=auth$/.test(p))).toBe(true));
  expect((screen.getAllByLabelText(/Window/)[0] as HTMLSelectElement).value).toBe('90');
});

test('refresh asks again', async () => {
  render(<AdminPage />);
  await screen.findByText(/Window totals/);
  const before = paths.length;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(paths.length).toBe(before + 2));
});

test('the Usage controls sit in Toolbars, and each section is a Group', async () => {
  window.history.replaceState(null, '', '/admin?tab=usage');
  render(<AdminPage />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy());
  expect(screen.getByRole('button', { name: 'Refresh' }).closest('.toolbar')).not.toBeNull();
  const groups = ['Site and app', 'Lambda execution'].map((name) => screen.getByRole('region', { name }));
  for (const g of groups) {
    expect(g.classList.contains('group')).toBe(true);
    expect(within(g).getAllByRole('combobox')[0].closest('.toolbar')).not.toBeNull();
  }
});
