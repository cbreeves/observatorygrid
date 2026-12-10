// SPDX-License-Identifier: Apache-2.0
// CloudWatch: GetMetricData as api/src/handlers/usage-read.ts builds it (AWS/Lambda,
// FunctionName dimension, Sum and p50, TimestampAscending, NextToken loop), over
// synthetic data seeded with PutMetricData.
import { RUN_ID, Partly, assert, check, client, sdk, summary } from './lib.mjs';

const { CloudWatchClient, GetMetricDataCommand, PutMetricDataCommand } = sdk('@aws-sdk/client-cloudwatch');
const cw = client(CloudWatchClient);

const fn = `og-spike-${RUN_ID}`;
const period = 300;
const now = Math.floor(Date.now() / (period * 1000)) * period * 1000;
const from = now - 3 * period * 1000;
// Skewed so that p50 differs from the Average: bucket 0 p50 30 / avg 40; bucket 1
// p50 300 / avg 400 / max 1000; bucket 2 has no data.
const buckets = [[10, 20, 30, 40, 100], [100, 200, 300, 400, 1000]];

await check('PutMetricData', 'seed: AWS/Lambda Invocations and Duration, past timestamps', async () => {
  for (const [b, durations] of buckets.entries()) {
    const ts = new Date(from + b * period * 1000 + 1000);
    const Dimensions = [{ Name: 'FunctionName', Value: fn }];
    await cw.send(new PutMetricDataCommand({
      Namespace: 'AWS/Lambda',
      MetricData: [
        { MetricName: 'Invocations', Dimensions, Timestamp: ts, Value: durations.length, Unit: 'Count' },
        ...durations.map((d) => ({ MetricName: 'Duration', Dimensions, Timestamp: ts, Value: d, Unit: 'Milliseconds' })),
      ],
    }));
  }
});

const query = (id, metric, stat) => ({
  Id: id,
  ReturnData: true,
  MetricStat: { Metric: { Namespace: 'AWS/Lambda', MetricName: metric, Dimensions: [{ Name: 'FunctionName', Value: fn }] }, Period: period, Stat: stat },
});

async function getAll(queries) {
  const results = new Map();
  let token;
  do {
    const out = await cw.send(new GetMetricDataCommand({
      StartTime: new Date(from), EndTime: new Date(now), ScanBy: 'TimestampAscending', MetricDataQueries: queries, NextToken: token,
    }));
    for (const r of out.MetricDataResults ?? []) {
      const prev = results.get(r.Id) ?? { Timestamps: [], Values: [] };
      results.set(r.Id, { Timestamps: [...prev.Timestamps, ...(r.Timestamps ?? [])], Values: [...prev.Values, ...(r.Values ?? [])] });
    }
    token = out.NextToken;
  } while (token);
  return results;
}

const series = (r) => (r?.Timestamps ?? []).map((t, i) => [new Date(t).getTime(), r.Values[i]]).sort((a, b) => a[0] - b[0]);

await check('GetMetricData', 'Sum of Invocations per period', async () => {
  const r = await getAll([query('f0_invocations', 'Invocations', 'Sum')]);
  const s = series(r.get('f0_invocations'));
  assert(s.length === 2 && s[0][1] === 5 && s[1][1] === 5, `got ${JSON.stringify(s)}`);
  assert(s[0][0] === from && s[1][0] === from + period * 1000, `timestamps not aligned to the period: ${JSON.stringify(s.map((x) => new Date(x[0]).toISOString()))}`);
});
await check('GetMetricData', 'p50 of Duration per period', async () => {
  const r = await getAll([query('f0_durationp50', 'Duration', 'p50')]);
  const s = series(r.get('f0_durationp50'));
  assert(s.length === 2, `got ${JSON.stringify(s)}`);
  const [a, b] = [s[0][1], s[1][1]];
  if (a === 30 && b === 300) return;
  if (a === 40 && b === 400) throw new Partly('answered with the Average (40, 400), not the median (30, 300)');
  throw new Error(`p50 values ${a}, ${b} (expected 30, 300)`);
});
await check('GetMetricData', 'Sum, Average, Maximum without p50', async () => {
  const r = await getAll([query('f0_invocations', 'Invocations', 'Sum'), query('f0_durationavg', 'Duration', 'Average'), query('f0_durationmax', 'Duration', 'Maximum')]);
  assert(series(r.get('f0_durationavg'))[1]?.[1] === 400 && series(r.get('f0_durationmax'))[1]?.[1] === 1000, 'wrong values');
});
await check('GetMetricData', 'the Usage tab query: Sum, Average, p50, Maximum, two functions, one call', async () => {
  const qs = [query('f0_invocations', 'Invocations', 'Sum'), query('f0_durationp50', 'Duration', 'p50'), query('f0_durationmax', 'Duration', 'Maximum'), query('f0_durationavg', 'Duration', 'Average'),
    { ...query('f1_invocations', 'Invocations', 'Sum'), MetricStat: { ...query('x', 'Invocations', 'Sum').MetricStat, Metric: { Namespace: 'AWS/Lambda', MetricName: 'Invocations', Dimensions: [{ Name: 'FunctionName', Value: `${fn}-none` }] } } }];
  const r = await getAll(qs);
  assert(r.has('f0_invocations') && r.has('f0_durationp50') && r.has('f0_durationmax') && r.has('f1_invocations'), `ids: ${[...r.keys()]}`);
  assert(series(r.get('f1_invocations')).length === 0, 'data for an unknown function');
  const max = series(r.get('f0_durationmax'));
  assert(max[1]?.[1] === 1000, `Maximum: ${JSON.stringify(max)}`);
  const avg = series(r.get('f0_durationavg'));
  assert(avg[1]?.[1] === 400, `Average: ${JSON.stringify(avg)}`);
});
summary();
