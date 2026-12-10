import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignWindow, checkWindow, minPeriodForStart, PERIODS } from '../src/lib/metric-window.ts';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const check = (fromAgoMs: number, toAgoMs: number, period: number) =>
  checkWindow({ from: NOW - fromAgoMs, to: NOW - toAgoMs, period, now: NOW });
const rules = (c: ReturnType<typeof checkWindow>) => c.refusals.map((r) => r.rule).sort();

test('the allowed periods', () => {
  assert.deepEqual([...PERIODS], [60, 300, 900, 1800, 3600, 21600, 86400]);
  for (const p of PERIODS) assert.equal(check(HOUR, 0, p).ok, true, `period ${p}`);
});

test('any other period is refused, with a reason and the smallest that works', () => {
  for (const p of [0, 1, 30, 120, 600, 7200, 43200, 172800, NaN]) {
    const c = check(HOUR, 0, p);
    assert.equal(c.ok, false, `period ${p}`);
    assert.deepEqual(rules(c), ['period']);
    assert.match(c.refusals[0].reason, /bucket size must be one of 1 min, 5 min, 15 min, 30 min, 1 hour, 6 hours, 1 day/);
    assert.equal(c.smallestPeriod, 60);
  }
});

test('from must be before to', () => {
  const same = check(HOUR, HOUR, 60);
  assert.deepEqual(rules(same), ['order']);
  assert.equal(same.smallestPeriod, null, 'no period fixes an empty window');
  assert.deepEqual(rules(check(HOUR, 2 * HOUR, 60)), ['order']);
  const invalid = checkWindow({ from: NaN, to: NOW, period: 60, now: NOW });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.smallestPeriod, null);
});

test('to may be at most one period in the future', () => {
  assert.equal(check(HOUR, -MIN, 60).ok, true, 'exactly one period ahead');
  const c = check(HOUR, -MIN - 1, 60);
  assert.deepEqual(rules(c), ['future']);
  assert.match(c.refusals[0].reason, /more than one bucket \(1 min\) in the future/);
  assert.equal(c.smallestPeriod, 300, 'a larger bucket allows the same end');
  assert.equal(check(HOUR, -2 * DAY, 86400).ok, false);
});

test('window start under 15 days old: 1-minute buckets allowed', () => {
  assert.equal(minPeriodForStart(NOW - 15 * DAY + 1, NOW), 60);
  assert.equal(check(15 * DAY - MIN, 15 * DAY - 2 * MIN, 60).ok, true);
});

test('window start 15 days old or more: at least 5 minutes', () => {
  assert.equal(minPeriodForStart(NOW - 15 * DAY, NOW), 300);
  const c = check(15 * DAY, 15 * DAY - HOUR, 60);
  assert.deepEqual(rules(c), ['retention']);
  assert.match(c.refusals[0].reason, /15 or more days ago needs buckets of at least 5 min/);
  assert.equal(c.smallestPeriod, 300);
  assert.equal(check(15 * DAY, 15 * DAY - HOUR, 300).ok, true);
});

test('window start 63 days old or more: at least 1 hour', () => {
  assert.equal(minPeriodForStart(NOW - 63 * DAY + 1, NOW), 300);
  assert.equal(minPeriodForStart(NOW - 63 * DAY, NOW), 3600);
  for (const p of [60, 300, 900, 1800]) {
    const c = check(63 * DAY, 62 * DAY, p);
    assert.deepEqual(rules(c), ['retention'], `period ${p}`);
    assert.match(c.refusals[0].reason, /63 or more days ago needs buckets of at least 1 hour/);
    assert.equal(c.smallestPeriod, 3600);
  }
  assert.equal(check(63 * DAY, 62 * DAY, 3600).ok, true);
});

test('window start more than 455 days old: refused at every period', () => {
  assert.equal(minPeriodForStart(NOW - 455 * DAY, NOW), 3600, 'exactly 455 days is allowed');
  assert.equal(check(455 * DAY, 454 * DAY, 3600).ok, true);
  assert.equal(minPeriodForStart(NOW - 455 * DAY - 1, NOW), null);
  const c = check(455 * DAY + HOUR, 454 * DAY, 86400);
  assert.deepEqual(rules(c), ['too_old']);
  assert.match(c.refusals[0].reason, /keeps Lambda metrics for 455 days/);
  assert.equal(c.smallestPeriod, null);
});

test('at most 1,440 points per series', () => {
  assert.equal(check(24 * HOUR, 0, 60).ok, true, '24 h at 1 min = 1,440');
  const c = check(24 * HOUR + MIN, 0, 60);
  assert.deepEqual(rules(c), ['points']);
  assert.match(c.refusals[0].reason, /1441 buckets; at most 1440/);
  assert.equal(c.smallestPeriod, 300);
  assert.equal(check(5 * DAY, 0, 300).ok, true, '5 days at 5 min');
  assert.equal(check(5 * DAY + 5 * MIN, 0, 300).ok, false);
  assert.equal(check(30 * DAY, 0, 1800).ok, true, '30 days at 30 min = 1,440');
  assert.deepEqual(rules(check(30 * DAY, 0, 900)), ['points']);
});

test('points are counted over the window aligned to the period', () => {
  // 24 h, but not on minute boundaries: aligned it spans 1,441 minutes.
  const from = NOW - 24 * HOUR + 30_000;
  const c = checkWindow({ from, to: NOW + 30_000, period: 60, now: NOW });
  assert.deepEqual(rules(c), ['points']);
  assert.deepEqual(alignWindow(from, NOW + 30_000, 60), { from: from - 30_000, to: NOW + MIN });
  assert.deepEqual(alignWindow(Date.parse('2026-12-09T05:10:00Z'), Date.parse('2026-12-09T13:00:00Z'), 21600), {
    from: Date.parse('2026-12-09T00:00:00Z'), to: Date.parse('2026-12-09T18:00:00Z'),
  });
});

test('several broken rules are all reported', () => {
  const c = check(100 * DAY, 0, 60);
  assert.deepEqual(rules(c), ['points', 'retention']);
  assert.equal(c.smallestPeriod, 21600, '100 days: 1 hour is 2,400 points; 6 hours is 400');
});
