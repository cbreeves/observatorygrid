// SPDX-License-Identifier: Apache-2.0
// The Usage tab (docs/design/usage-counting.md §4.1): daily counters, and Lambda execution
// metrics from CloudWatch. Selections live in the URL query so a view can be bookmarked.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { Group, Stack, Tip, Toolbar } from '../ui';
import { ErrorNote, errorText } from './shared';
import Chart, { type SeriesSpec } from './usage/Chart';
import SeriesTable from './usage/SeriesTable';
import { label as periodLabel, PERIODS } from './usage/metricWindow';
import {
  afterWindowChange, browserZone, COUNTER_BUCKETS, COUNTER_PRESETS, counterRange, fromLocalInput, LAMBDA_PRESETS,
  lambdaRange, lambdaSeries, paramsToSel, pct, periodReasons, selToParams, sum, toLocalInput, totalInvocations,
  type CounterBucket, type CounterResponse, type CounterSel, type LambdaResponse, type LambdaSel, type UsageSel,
} from './usage/model';
import { useQueryState } from './usage/useQueryState';

// One colour per meaning, the same in every chart; readable on the dark theme.
const BLUE = '#5aa9e6';
const AMBER = '#f2c14e';
const TEAL = '#00bca6';
const RED = '#ef6f6c';
const VIOLET = '#b39ddb';

const COUNTER_SERIES: SeriesSpec[] = [
  { label: 'Page views', color: BLUE, unit: 'views' },
  { label: 'Visits', color: AMBER, dash: [8, 4], unit: 'visits' },
  { label: 'Signed-in views', color: TEAL, dash: [2, 4], unit: 'views' },
];
const INVOCATION_SERIES: SeriesSpec[] = [
  { label: 'Invocations', color: BLUE, kind: 'bars' },
  { label: 'Errors', color: RED, kind: 'bars' },
];
const DURATION_SERIES: SeriesSpec[] = [
  { label: 'Average', color: AMBER, unit: 'ms' },
  { label: 'Median', color: BLUE, dash: [8, 4], unit: 'ms' },
  { label: 'Max', color: VIOLET, dash: [2, 4], unit: 'ms' },
];

/** Fetches `path` whenever `path` or `tick` changes; the last data stays on screen while loading or after an error. */
function useFetch<T>(path: string | null, tick: number) {
  const { call } = useAuth();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  useEffect(() => {
    if (path === null) {
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    call<T>(path).then(
      (out) => {
        if (!live) return;
        setData(out);
        setError(null);
        setLoading(false);
      },
      (err) => {
        if (!live) return;
        setError(errorText(err));
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [call, path, tick]);
  return { data, error, loading };
}

export default function UsageTab() {
  const [params, write] = useQueryState();
  const sel = useMemo(() => paramsToSel(params), [params]);
  const [notice, setNotice] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const update = useCallback((next: UsageSel) => write(selToParams(next)), [write]);

  // A bookmarked bucket that no longer fits its window is corrected once, with the notice.
  const startup = useRef(true);
  useEffect(() => {
    if (!startup.current) return;
    startup.current = false;
    const fixed = afterWindowChange(sel.lambda, Date.now());
    if (fixed.notice) {
      setNotice(fixed.notice);
      update({ ...sel, lambda: fixed.sel });
    }
  }, [sel, update]);

  return (
    <Stack className="usage" gap={5}>
      <Toolbar
        end={
          <button type="button" className="button button-quiet" onClick={() => setTick((t) => t + 1)}>
            Refresh
          </button>
        }
      >
        <h2 className="usage-title">Usage</h2>
      </Toolbar>
      <CountersSection sel={sel.counters} onChange={(c) => update({ ...sel, counters: c })} tick={tick} />
      <LambdaSection
        sel={sel.lambda}
        notice={notice}
        onChange={(l, n) => {
          setNotice(n);
          update({ ...sel, lambda: l });
        }}
        tick={tick}
      />
    </Stack>
  );
}

// ------------------------------------------------------------ site and app

function CountersSection({ sel, onChange, tick }: { sel: CounterSel; onChange(next: CounterSel): void; tick: number }) {
  const now = useMemo(() => Date.now(), [sel, tick]);
  const range = counterRange(sel, now);
  const path = 'error' in range ? null : `/usage/counters?from=${range.from}&to=${range.to}&bucket=${sel.bucket}`;
  const { data, error, loading } = useFetch<CounterResponse>(path, tick);

  const chart = useMemo(() => {
    if (!data) return null;
    const x = data.series.map((b) => Date.parse(`${b.start}T00:00:00Z`) / 1000);
    return [x, data.series.map((b) => b.views), data.series.map((b) => b.visits), data.series.map((b) => b.signedInViews)];
  }, [data]);

  return (
    <Group title="Site and app">
      <Toolbar>
        <label>
          Window{' '}
          <select value={sel.win} onChange={(e) => onChange({ ...sel, win: e.target.value })}>
            {COUNTER_PRESETS.map((d) => (
              <option key={d} value={String(d)}>
                Last {d} days
              </option>
            ))}
            <option value="custom">Custom dates</option>
          </select>
        </label>
        {sel.win === 'custom' && (
          <>
            <label>
              From <input type="date" value={sel.from} onChange={(e) => onChange({ ...sel, from: e.target.value })} />
            </label>
            <label>
              To <input type="date" value={sel.to} onChange={(e) => onChange({ ...sel, to: e.target.value })} />
            </label>
          </>
        )}
        <label>
          Bucket{' '}
          <select value={sel.bucket} onChange={(e) => onChange({ ...sel, bucket: e.target.value as CounterBucket })}>
            {COUNTER_BUCKETS.map((b) => (
              <option key={b} value={b}>
                {b[0].toUpperCase() + b.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <span className="hint">Counters are daily, in UTC.</span>
      </Toolbar>
      {'error' in range && <p className="muted">{range.error}</p>}
      <ErrorNote error={error} />
      {loading && !data && <p className="muted">Loading…</p>}
      {data && chart && (
        <div aria-busy={loading}>
          {data.series.length === 0 || data.totals.views + data.totals.visits === 0 ? (
            <p className="muted">No page views in this window.</p>
          ) : (
            <>
              <Chart title="Page views and visits" xLabel="Date (UTC)" yLabel="Count per bucket" data={chart} series={COUNTER_SERIES} utc />
              <SeriesTable title="Page views and visits" xLabel="Date (UTC)" data={chart} columns={COUNTER_SERIES.map((c) => c.label)} utc />
            </>
          )}
          <p>
            Window totals: <strong>{data.totals.views.toLocaleString()}</strong> page views, <strong>{data.totals.visits.toLocaleString()}</strong> visits,{' '}
            <strong>{data.totals.signedInViews.toLocaleString()}</strong> signed-in views.
          </p>
          <CounterTables data={data} />
        </div>
      )}
    </Group>
  );
}

function CounterTables({ data }: { data: CounterResponse }) {
  const n = (v: number) => v.toLocaleString();
  const apiTotal = sum(data.api.map((a) => a.total));
  return (
    <div className="usage-tables">
      <table className="table">
        <caption>Top pages</caption>
        <thead>
          <tr>
            <th>Page</th>
            <th className="num">Views <Tip term="usage-views" /></th>
            <th className="num">Visits <Tip term="usage-visits" /></th>
            <th className="num">Signed-in views <Tip term="usage-signed-in" /></th>
          </tr>
        </thead>
        <tbody>
          {data.topPages.map((p) => (
            <tr key={`${p.page}#${p.slug ?? ''}`}>
              <td>
                <code>{p.slug ? `${p.page}/${p.slug}` : p.page}</code>
              </td>
              <td className="num">{n(p.views)}</td>
              <td className="num">{n(p.visits)}</td>
              <td className="num">{n(p.signedInViews)}</td>
            </tr>
          ))}
          {data.topPages.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                None.
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            <td className="num">{n(data.totals.views)}</td>
            <td className="num">{n(data.totals.visits)}</td>
            <td className="num">{n(data.totals.signedInViews)}</td>
          </tr>
        </tfoot>
      </table>

      <table className="table">
        <caption>Top referrer hosts</caption>
        <thead>
          <tr>
            <th>Host</th>
            <th className="num">Visits</th>
          </tr>
        </thead>
        <tbody>
          {data.topReferrers.map((r) => (
            <tr key={r.host}>
              <td>
                <code>{r.host}</code>
              </td>
              <td className="num">{n(r.visits)}</td>
            </tr>
          ))}
          {data.topReferrers.length === 0 && (
            <tr>
              <td colSpan={2} className="muted">
                None.
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            <td className="num">{n(sum(data.topReferrers.map((r) => r.visits)))}</td>
          </tr>
        </tfoot>
      </table>

      <table className="table">
        <caption>API calls by route</caption>
        <thead>
          <tr>
            <th>Route</th>
            <th className="num">Calls</th>
            <th className="num">4xx <Tip term="usage-4xx" /></th>
            <th className="num">5xx</th>
          </tr>
        </thead>
        <tbody>
          {data.api.map((a) => (
            <tr key={a.route}>
              <td>
                <code>{a.route}</code>
              </td>
              <td className="num">{n(a.total)}</td>
              <td className="num">{pct(a['4xx'], a.total)}</td>
              <td className="num">{pct(a['5xx'], a.total)}</td>
            </tr>
          ))}
          {data.api.length === 0 && (
            <tr>
              <td colSpan={4} className="muted">
                None.
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            <td className="num">{n(apiTotal)}</td>
            <td className="num">{pct(sum(data.api.map((a) => a['4xx'])), apiTotal)}</td>
            <td className="num">{pct(sum(data.api.map((a) => a['5xx'])), apiTotal)}</td>
          </tr>
        </tfoot>
      </table>

      <table className="table">
        <caption>Feature events</caption>
        <thead>
          <tr>
            <th>Event</th>
            <th className="num">Count</th>
          </tr>
        </thead>
        <tbody>
          {data.events.map((e) => (
            <tr key={e.name}>
              <td>
                <code>{e.name}</code>
              </td>
              <td className="num">{n(e.count)}</td>
            </tr>
          ))}
          {data.events.length === 0 && (
            <tr>
              <td colSpan={2} className="muted">
                None.
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            <td className="num">{n(sum(data.events.map((e) => e.count)))}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

// ------------------------------------------------------------ Lambda execution

function LambdaSection({
  sel,
  notice,
  onChange,
  tick,
}: {
  sel: LambdaSel;
  notice: string | null;
  onChange(next: LambdaSel, notice: string | null): void;
  tick: number;
}) {
  const now = useMemo(() => Date.now(), [sel, tick]);
  const range = lambdaRange(sel, now);
  const reasons = periodReasons(range, now);
  const windowProblem = range && reasons.get(sel.period) ? reasons.get(sel.period)! : null;
  const incomplete = range === null;
  const path =
    range && !windowProblem
      ? `/usage/lambda?from=${encodeURIComponent(new Date(range.from).toISOString())}&to=${encodeURIComponent(new Date(range.to).toISOString())}&period=${sel.period}${sel.fn ? `&functions=${encodeURIComponent(sel.fn)}` : ''}`
      : null;
  const { data, error, loading } = useFetch<LambdaResponse>(path, tick);
  const zone = browserZone();

  // The function names seen so far, so the selector keeps its options after choosing one.
  const [known, setKnown] = useState<string[]>([]);
  useEffect(() => {
    if (data) setKnown((k) => [...new Set([...k, ...data.functions.map((f) => f.label)])].sort());
  }, [data]);
  const choices = sel.fn && !known.includes(sel.fn) ? [...known, sel.fn] : known;

  const change = (next: LambdaSel) => {
    const fixed = afterWindowChange(next, Date.now());
    onChange(fixed.sel, fixed.notice);
  };

  const shown = data?.functions ?? [];
  const empty = data !== null && shown.every((f) => totalInvocations(f) === 0);

  return (
    <Group title="Lambda execution">
      <Toolbar>
        <label>
          Window{' '}
          <select value={sel.win} onChange={(e) => change({ ...sel, win: e.target.value })}>
            {LAMBDA_PRESETS.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label}
              </option>
            ))}
            <option value="custom">Custom start and end</option>
          </select>
        </label>
        {sel.win === 'custom' && (
          <>
            <label>
              Start (<span>{zone}</span>){' '}
              <input type="datetime-local" value={toLocalInput(sel.from)} onChange={(e) => change({ ...sel, from: fromLocalInput(e.target.value) })} />
            </label>
            <label>
              End{' '}
              <input type="datetime-local" value={toLocalInput(sel.to)} onChange={(e) => change({ ...sel, to: fromLocalInput(e.target.value) })} />
            </label>
          </>
        )}
        <label>
          Bucket{' '}
          <select value={sel.period} onChange={(e) => change({ ...sel, period: Number(e.target.value) })}>
            {PERIODS.map((p) => (
              <option key={p} value={p} disabled={reasons.get(p) !== null && p !== sel.period} title={reasons.get(p) ?? undefined}>
                {periodLabel(p)}
                {reasons.get(p) !== null ? ' (not available)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          Function{' '}
          <select value={sel.fn} onChange={(e) => change({ ...sel, fn: e.target.value })}>
            <option value="">All functions</option>
            {choices.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </label>
      </Toolbar>
      {notice && (
        <p className="usage-notice" role="status">
          {notice}
        </p>
      )}
      {incomplete && <p className="muted">Choose a start and end.</p>}
      {windowProblem && (
        <p className="error" role="alert">
          {windowProblem}
        </p>
      )}
      <ErrorNote error={error} />
      {loading && !data && <p className="muted">Loading…</p>}
      {data && !windowProblem && (
        <div aria-busy={loading}>
          {empty ? (
            <p className="muted">No invocations in this window.</p>
          ) : (
            shown.map((f) => <FunctionCharts key={f.label} res={data} f={f} zone={zone} />)
          )}
        </div>
      )}
    </Group>
  );
}

function FunctionCharts({ res, f, zone }: { res: LambdaResponse; f: LambdaResponse['functions'][number]; zone: string }) {
  const s = useMemo(() => lambdaSeries(res, f), [res, f]);
  const invocations = useMemo(() => [s.time, s.invocations, s.errors], [s]);
  const durations = useMemo(() => [s.time, s.avg, s.p50, s.max], [s]);
  const xLabel = `Time (${zone})`;
  const calls = sum(s.invocations);
  const errors = sum(s.errors);
  return (
    <div className="usage-function">
      <h3>
        <code>{f.label}</code>: {calls.toLocaleString()} invocations, {errors.toLocaleString()} errors
      </h3>
      <Chart title={`${f.label}: invocations and errors`} xLabel={xLabel} yLabel={`Invocations per ${periodLabel(res.period)}`} data={invocations} series={INVOCATION_SERIES} />
      <SeriesTable title={`${f.label}: invocations and errors`} xLabel={xLabel} data={invocations} columns={INVOCATION_SERIES.map((c) => c.label)} zone={zone} />
      <Chart title={`${f.label}: execution time`} xLabel={xLabel} yLabel="Execution time (ms)" data={durations} series={DURATION_SERIES} />
      <SeriesTable title={`${f.label}: execution time`} xLabel={xLabel} data={durations} columns={DURATION_SERIES.map((c) => `${c.label} (ms)`)} zone={zone} />
    </div>
  );
}
