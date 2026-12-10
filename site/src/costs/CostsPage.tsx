// SPDX-License-Identifier: Apache-2.0
// /costs: what the platform costs (docs/design/platform-costs.md §5). Reads only the daily snapshot.
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import Chart, { type SeriesSpec } from '../admin/usage/Chart';
import SeriesTable from '../admin/usage/SeriesTable';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader, Stack, Tip } from '../ui';
import { describeService } from './describe';
import type { CostsView, MonthView } from './types';

const COLORS = ['#5dade2', '#f5b041', '#58d68d', '#c39bd3', '#ec7063', '#aab7b8'];
const DASHES: (number[] | undefined)[] = [undefined, [8, 4], [2, 3], [10, 3, 2, 3], [4, 4], [1, 4]];

const money = (n: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2 }).format(n);
const percent = (f: number) => `${(f * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })} %`;
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const epoch = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

function MonthTable({ title, m, currency }: { title: string; m: MonthView | null; currency: string }) {
  if (!m) return <p className="muted">{title}: no data yet.</p>;
  return (
    <table className="table costs-table">
      <caption>
        {title} ({monthName(m.month)}){m.estimated ? ', estimate' : ''}
        {m.estimated && <> <Tip term="cost-estimated" /></>}
      </caption>
      <thead>
        <tr>
          <th scope="col">Service</th>
          <th scope="col" className="num">Amount</th>
          <th scope="col" className="num">Share</th>
        </tr>
      </thead>
      <tbody>
        {m.services.map((s) => (
          <tr key={s.service}>
            <th scope="row">
              {s.service}
              <span className="muted costs-desc">: {describeService(s.service, s.count)}</span>
            </th>
            <td className="num">{money(s.amount, currency)}</td>
            <td className="num">{percent(s.share)}</td>
          </tr>
        ))}
        {m.services.length === 0 && (
          <tr><td colSpan={3} className="muted">No usage billed.</td></tr>
        )}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">Usage total</th>
          <td className="num">{money(m.usage, currency)}</td>
          <td className="num" />
        </tr>
        {m.adjustments.map((a) => (
          <tr key={a.name}>
            <th scope="row">{adjustmentLabel(a.name)}{a.name === 'Credit' && <> <Tip term="cost-credits" /></>}</th>
            <td className="num">{money(a.amount, currency)}</td>
            <td className="num" />
          </tr>
        ))}
        <tr>
          <th scope="row">Net billed <Tip term="cost-net-billed" /></th>
          <td className="num"><strong>{money(m.net, currency)}</strong></td>
          <td className="num" />
        </tr>
      </tfoot>
    </table>
  );
}

const ADJ_LABEL: Record<string, string> = { Credit: 'Credits', Refund: 'Refunds', Tax: 'Tax', Support: 'Support' };
const adjustmentLabel = (n: string) => ADJ_LABEL[n] ?? `Other: ${n}`;

/** Stacked bars: each layer is drawn from zero as the running total, tallest first, so the lower layers show on top. */
function dailyChart(view: CostsView) {
  const totals = new Map<string, number>();
  for (const d of view.daily) for (const s of d.services) totals.set(s.service, (totals.get(s.service) ?? 0) + s.amount);
  const names = [...totals.keys()].sort((a, b) => (a === 'Other' ? 1 : b === 'Other' ? -1 : (totals.get(b) ?? 0) - (totals.get(a) ?? 0)));
  const x = view.daily.map((d) => epoch(d.day));
  const values = names.map((n) => view.daily.map((d) => d.services.find((s) => s.service === n)?.amount ?? 0));
  const cumulative = values.map((_, i) => view.daily.map((_d, j) => values.slice(0, i + 1).reduce((sum, v) => sum + v[j], 0)));
  const specs: SeriesSpec[] = names.map((n, i) => ({ label: n, color: COLORS[i % COLORS.length], dash: DASHES[i % DASHES.length], kind: 'bars', unit: view.currency }));
  const order = names.map((_, i) => names.length - 1 - i);
  return {
    names,
    plain: [x, ...values] as (number | null)[][],
    stacked: [x, ...order.map((i) => cumulative[i])] as (number | null)[][],
    series: order.map((i) => specs[i]),
  };
}

export default function CostsPage() {
  usePageTitle('Platform costs');
  const { call } = useAuth();
  const [view, setView] = useState<CostsView | null>(null);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call<CostsView>('/costs')
      .then(setView)
      .catch((err) => {
        if (err instanceof ApiError && err.status === 503) setEmpty(true);
        else setError(err instanceof ApiError ? err.message : 'Could not load the platform costs.');
      });
  }, [call]);

  const daily = useMemo(() => (view && view.daily.length ? dailyChart(view) : null), [view]);
  const monthly = useMemo(() => {
    if (!view) return null;
    const data: (number | null)[][] = [view.months.map((m) => epoch(`${m.month}-01`)), view.months.map((m) => m.net)];
    const series: SeriesSpec[] = [{ label: 'Net billed', color: COLORS[0], kind: 'bars', unit: view.currency }];
    return { data, series };
  }, [view]);

  return (
    <div className="costs-page">
      <PageHeader
        title="Platform costs"
        description="What running ObservatoryGrid costs: the whole AWS bill, by service."
      />
      {error && <ErrorNote>{error}</ErrorNote>}
      {empty && <p className="muted">Platform costs are not available yet. The first figures arrive after the daily fetch has run; please check back later.</p>}
      {!view && !error && !empty && <p className="muted">Loading…</p>}
      {view && (
        <Stack gap={4}>
          <p className="costs-note">
            Data as of <time dateTime={view.fetchedAt}>{new Date(view.fetchedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</time>.
            Amounts are in {view.currency}, updated once a day. {view.estimated ? 'This month’s figures are estimates until AWS finalizes the bill. ' : ''}
            Services each under 1 % of a month’s usage are grouped as Other.
          </p>
          <section aria-labelledby="costs-tables" className="costs-tables">
            <h2 id="costs-tables" className="costs-visually-hidden">Last month and this month</h2>
            <MonthTable title="Last month" m={view.lastMonth} currency={view.currency} />
            <MonthTable title="This month to date" m={view.thisMonth} currency={view.currency} />
          </section>
          <section aria-labelledby="costs-daily">
            <h2 id="costs-daily">This month by day</h2>
            {daily ? (
              <>
                <Chart title="Daily cost by service, this month" xLabel="Date (UTC)" yLabel={`Cost (${view.currency}), stacked`} data={daily.stacked} series={daily.series} utc />
                <SeriesTable title="Daily cost by service, this month" xLabel="Date (UTC)" data={daily.plain} columns={daily.names} utc />
              </>
            ) : (
              <p className="muted">No daily figures yet this month.</p>
            )}
          </section>
          <section aria-labelledby="costs-months">
            <h2 id="costs-months">The last 12 months</h2>
            {monthly && view.months.length > 0 ? (
              <>
                <Chart title="Net billed per month" xLabel="Month (UTC)" yLabel={`Net billed (${view.currency})`} data={monthly.data} series={monthly.series} utc />
                <SeriesTable title="Net billed per month" xLabel="Month (UTC)" data={monthly.data} columns={['Net billed']} utc />
              </>
            ) : (
              <p className="muted">No monthly figures yet.</p>
            )}
          </section>
          <section aria-labelledby="costs-heads">
            <h2 id="costs-heads">Per user and per 1,000 visits</h2>
            <p>
              <strong>Per registered user</strong> is the month’s net billed amount divided by the number of registered users when the figures were fetched.{' '}
              <strong>Per 1,000 visits</strong> is the net billed amount divided by that month’s visits, times 1,000. Visits stand in for users,
              because unique visitors are not counted. A month with no users or no visits shows “—”.
            </p>
            <table className="table costs-table">
              <caption>Net cost per user and per 1,000 visits</caption>
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col" className="num">Net billed</th>
                  <th scope="col" className="num">Registered users</th>
                  <th scope="col" className="num">Per user</th>
                  <th scope="col" className="num">Visits</th>
                  <th scope="col" className="num">Per 1,000 visits <Tip term="cost-per-thousand-visits" /></th>
                </tr>
              </thead>
              <tbody>
                {[...view.months].reverse().map((m) => (
                  <tr key={m.month}>
                    <th scope="row">{monthName(m.month)}{m.estimated ? ' (estimate)' : ''}</th>
                    <td className="num">{money(m.net, view.currency)}</td>
                    <td className="num">{m.users == null ? '—' : m.users.toLocaleString()}</td>
                    <td className="num">{m.perUser == null ? '—' : money(m.perUser, view.currency)}</td>
                    <td className="num">{m.visits == null ? '—' : m.visits.toLocaleString()}</td>
                    <td className="num">{m.perThousandVisits == null ? '—' : money(m.perThousandVisits, view.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </Stack>
      )}
    </div>
  );
}
