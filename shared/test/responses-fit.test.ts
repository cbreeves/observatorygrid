// SPDX-License-Identifier: Apache-2.0
// The request-fit report and the header-consistency checks (shared/responses/fit.ts; docs/design/frame-analysis.md
// §3.3, §3.5; T-100): coverage with gaps, thresholds that pass, fail or are unknown, excluded frames, and header
// inconsistencies (dark signal against exposure, capture times out of order, overlapping, outside the night).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AnalysisRow, FrameType } from '../responses/analysis.ts';
import type { Requirement, ScienceRequest } from '../requests/types.ts';
import {
  consistencyFindings, COVERAGE_PASS, MAX_REFS, requestFitReport, type AnalysisReport, type FitCheck, type FitContext,
} from '../responses/fit.ts';

const M57 = { name: 'M 57', raDeg: 283.396, decDeg: 33.029 };
/** Circumpolar from latitude 50°: observable all night with darkness `any`. */
const POLE = { name: 'Polaris', raDeg: 37.95, decDeg: 89.26 };
const WINDOW = { startUtc: '2026-12-21T20:00:00Z', endUtc: '2026-12-21T23:00:00Z' };
const NOW = Date.parse('2026-12-22T12:00:00Z');

type Req = FitContext['request'];

function request(over: Partial<Req> = {}): Req {
  return {
    targets: [M57],
    time: { mode: 'windows', windows: [WINDOW] },
    constraints: { darkness: 'any' },
    requirements: [],
    ...over,
  };
}

const ctx = (over: Partial<FitContext> = {}, req: Partial<Req> = {}): FitContext => ({
  request: request(req), night: { kind: 'window', index: 0 }, now: NOW, ...over,
});

interface RowOpts {
  name?: string;
  group?: string | null;
  frameType?: FrameType;
  at?: string | null;
  exposure?: number | null;
  filter?: string | null;
  flags?: AnalysisRow['flags'];
  solved?: { scale?: number; fov?: [number, number]; inField?: boolean | null } | false;
  median?: number;
  temperature?: number | null;
  layout?: 'mono' | 'cfa' | 'rgb';
  stack?: AnalysisRow['stack'];
  video?: Partial<NonNullable<AnalysisRow['video']>>;
  format?: AnalysisRow['format'];
  fileId?: string;
  entry?: string | null;
  part?: string | null;
}

let seq = 0;
function row(o: RowOpts = {}): AnalysisRow {
  seq += 1;
  const frameType = o.frameType ?? 'science';
  const solved = o.solved === undefined ? {} : o.solved;
  return {
    schemaVersion: 3, fileId: o.fileId ?? `f-${seq}`, entry: o.entry ?? null, part: o.part ?? null, index: null,
    format: o.format ?? 'fits', conversion: null, name: o.name ?? `frame_${seq}.fits`,
    group: o.group === undefined ? (frameType === 'science' ? 'M 57/R' : null) : o.group,
    status: 'analyzed', reason: null, frameType, typeMethod: 'category', sha256: null,
    image: { width: 100, height: 100, sampleType: 'uint16', saturationAdu: 65535, median: o.median ?? 1000, mean: o.median ?? 1000, std: 10, min: 0, max: 60000 },
    science: frameType === 'science' ? {
      starCount: 100, fwhmPx: 3, fwhmArcsec: 3.6, hfrPx: 1.6, eccentricity: 0.3, backgroundMedian: 900, backgroundNoise: 10,
      medianSnr: 40, brightStarFlux: 1e5, elongationAngleDeg: null, trails: 0, saturatedFraction: 0,
      solve: solved
        ? { status: 'solved', reason: null, hintSource: 'request-target', raDeg: M57.raDeg, decDeg: M57.decDeg, rotationDeg: 0,
            scaleArcsecPerPx: solved.scale ?? 1.2, fovWidthDeg: solved.fov?.[0] ?? 0.6, fovHeightDeg: solved.fov?.[1] ?? 0.4,
            targetInField: solved.inField === undefined ? true : solved.inField }
        : { status: 'not-solved', reason: { code: 'no-solution', message: 'No solution.' }, hintSource: 'request-target', raDeg: null, decDeg: null,
            rotationDeg: null, scaleArcsecPerPx: null, fovWidthDeg: null, fovHeightDeg: null, targetInField: null },
    } : null,
    bias: frameType === 'bias' ? { readNoiseAdu: 5, noiseAdu: 5, rowPatternAdu: 0.1, columnPatternAdu: 0.1 } : null,
    dark: frameType === 'dark' ? { noiseAdu: 6, hotPixels: 0, hotPixelFraction: 0, hotThresholdAdu: 1100 } : null,
    flat: null,
    headerHints: {
      dateObs: o.at === undefined ? null : o.at, exposureSeconds: o.exposure === undefined ? 60 : o.exposure, filter: o.filter ?? null,
      imageType: null, wcs: false, sensorTemperatureC: o.temperature ?? null, binning: null,
    },
    color: { layout: o.layout ?? 'mono', pattern: null, method: 'none', measuredOn: 'image' },
    channels: null, stack: o.stack ?? null,
    video: o.video ? {
      frames: 1000, framesFromHeader: null, sampleEvery: 100, sampledFrames: 10, timestamps: 'present', timeSource: 'ser-trailer',
      frameRateFromTimestamps: 25, frameRateFromHeader: null, durationSeconds: 40, statusChannel: null, gpsFixFrames: null, ...o.video,
    } : null,
    quality: null,
    flags: o.flags ?? [],
  };
}

const at = (base: string, seconds: number) => new Date(Date.parse(base) + seconds * 1000).toISOString().replace('.000Z', '');

/** Frames every `every` seconds from `start` for `count` frames, `exposure` s each. */
function series(start: string, count: number, every = 60, exposure = 55, o: RowOpts = {}): AnalysisRow[] {
  return Array.from({ length: count }, (_, i) => row({ at: at(start, i * every), exposure, ...o }));
}

const checks = (r: AnalysisReport, key: FitCheck['key']) => r.checks.filter((c) => c.key === key);
const one = (r: AnalysisReport, key: FitCheck['key']) => {
  const c = checks(r, key);
  assert.equal(c.length, 1, `${key}: ${JSON.stringify(r.checks)}`);
  return c[0]!;
};
const req = (...requirements: Requirement[]): Partial<Req> => ({ requirements });

// ------------------------------------------------------------ coverage

test('coverage of a window: a gap is listed, the share fails below the threshold, continuity is checked', () => {
  const rows = [...series('2026-12-21T20:00:00Z', 60), ...series('2026-12-21T22:00:00Z', 60)];
  const r = requestFitReport(rows, ctx({}, { time: { mode: 'windows', windows: [WINDOW], minContinuousMin: 30 } }));
  assert.equal(r.coverage.length, 1);
  const c = r.coverage[0]!;
  assert.equal(c.basis, 'period'); // no site region: the window itself
  assert.equal(c.basisMinutes, 180);
  assert.equal(c.frames, 120);
  assert.ok(Math.abs(c.coveredMinutes - 2 * (59 * 60 + 55) / 60) < 1e-9, String(c.coveredMinutes));
  assert.ok(c.share! < COVERAGE_PASS);
  assert.deepEqual(c.gaps.map((g) => [g.startUtc, g.endUtc]), [['2026-12-21T20:59:55.000Z', '2026-12-21T22:00:00.000Z']]);
  assert.equal(c.gapsTruncated, false);
  const cov = one(r, 'coverage');
  assert.equal(cov.outcome, 'fail');
  assert.equal(cov.target, 'M 57');
  assert.equal(cov.window, 0);
  assert.match(cov.reason, /^Needs 90 % of window 1 covered; usable frames of M 57 cover 67 % .*Gaps: 20:59–22:00 UTC\.$/);
  const cont = one(r, 'continuous');
  assert.equal(cont.outcome, 'pass');
  assert.match(cont.reason, /continuously in window 1 \(needs 30 min\)/);
  assert.equal(r.outcome, 'fail');
});

test('coverage: a fully covered window passes; frames excluded by quality flags leave a gap and are counted', () => {
  const rows = series('2026-12-21T20:00:00Z', 180);
  // Pass first: nothing excluded.
  const full = requestFitReport(rows, ctx());
  assert.equal(one(full, 'coverage').outcome, 'pass');
  assert.equal(full.coverage[0]!.gaps.length, 0);
  assert.equal(one(full, 'frames').outcome, 'pass');
  assert.equal(full.outcome, 'pass');
  // Clouds from 21:00 to 21:30: 30 frames flagged.
  for (let i = 60; i < 90; i++) rows[i]!.flags = ['clouds'];
  rows[100]!.flags = ['trail', 'elongated'];
  const r = requestFitReport(rows, ctx());
  assert.equal(r.excluded.frames, 31);
  assert.equal(r.excluded.byFlag.clouds, 30);
  assert.equal(r.excluded.byFlag.trail, 1);
  assert.equal(r.excluded.byFlag.elongated, 1);
  assert.equal(r.excluded.byFlag.focus, 0);
  assert.deepEqual(r.integration, [{
    target: 'M 57', requested: true, filter: 'R', filterRequested: null, frames: 180, usableFrames: 149, excludedFrames: 31,
    stackedFrames: 0, integrationSecondsFromHeader: 149 * 55, framesWithoutExposure: 0, medianFwhmArcsec: 3.6, medianSnr: 40,
  }]);
  assert.match(one(r, 'frames').reason, /^149 usable frames of M 57 \(31 frames excluded by quality flags\)\.$/);
  const gaps = r.coverage[0]!.gaps;
  assert.deepEqual(gaps.map((g) => [g.startUtc, g.endUtc]), [['2026-12-21T20:59:55.000Z', '2026-12-21T21:30:00.000Z']]);
  assert.equal(one(r, 'coverage').outcome, 'fail'); // 30 of 180 minutes missing: 83 %
});

test('coverage: the basis is the observable time from the site region; frames without times are unknown', () => {
  const rows = series('2026-12-21T20:00:00Z', 180, 60, 55, { group: 'Polaris/R' });
  const withRegion = requestFitReport(rows, ctx({ siteRegion: { lat: 50, lon: 0 } }, { targets: [POLE] }));
  assert.equal(withRegion.coverage[0]!.basis, 'observable');
  assert.equal(one(withRegion, 'coverage').outcome, 'pass');
  assert.match(one(withRegion, 'coverage').reason, /Polaris is observable in window 1/);
  // A target that never rises there: the window is the basis.
  const south = { name: 'South', raDeg: 0, decDeg: -85 };
  const never = requestFitReport(series('2026-12-21T20:00:00Z', 10, 60, 55, { group: 'South' }), ctx({ siteRegion: { lat: 50, lon: 0 } }, { targets: [south] }));
  assert.equal(never.coverage[0]!.basis, 'period');
  // No DATE-OBS at all: unknown, not fail.
  const untimed = requestFitReport([row(), row()], ctx());
  assert.equal(one(untimed, 'coverage').outcome, 'unknown');
  assert.match(one(untimed, 'coverage').reason, /give no capture times/);
  // A target of the request with no frames at all: fail.
  const two = requestFitReport(series('2026-12-21T20:00:00Z', 5), ctx({}, { targets: [M57, POLE] }));
  const frames = checks(two, 'frames');
  assert.deepEqual(frames.map((c) => [c.target, c.outcome]), [['M 57', 'pass'], ['Polaris', 'fail']]);
  assert.equal(checks(two, 'coverage').find((c) => c.target === 'Polaris')!.outcome, 'fail');
});

test('a date night in windows mode covers the windows it overlaps; a night outside them fails', () => {
  const windows = [WINDOW, { startUtc: '2026-12-25T20:00:00Z', endUtc: '2026-12-25T21:00:00Z' }];
  const r = requestFitReport(series('2026-12-21T20:00:00Z', 180), ctx({ night: { kind: 'date', date: '2026-12-21' }, siteRegion: { lat: 50, lon: 0 } }, { time: { mode: 'windows', windows } }));
  assert.equal(one(r, 'night').outcome, 'pass');
  assert.deepEqual(r.coverage.map((c) => c.window), [0]);
  const off = requestFitReport([], ctx({ night: { kind: 'date', date: '2026-12-23' } }, { time: { mode: 'windows', windows } }));
  assert.equal(one(off, 'night').outcome, 'fail');
  assert.equal(off.coverage.length, 0);
});

test('campaign nights: minutes per night, the interval cadence, and nights outside the campaign', () => {
  const time = { mode: 'campaign' as const, startDate: '2026-12-20', endDate: '2026-12-31', cadence: { kind: 'interval' as const, everyMin: 10 }, minNights: 3, minMinutesPerNight: 60 };
  const rows = [...series('2026-12-21T20:00:00Z', 60, 60, 55, { group: 'Polaris' }), ...series('2026-12-21T21:30:00Z', 60, 60, 55, { group: 'Polaris' })];
  const c = ctx({ night: { kind: 'date', date: '2026-12-21' }, siteRegion: { lat: 50, lon: 0 } }, { targets: [POLE], time, constraints: { darkness: 'astronomical' } });
  const r = requestFitReport(rows, c);
  assert.equal(one(r, 'night').outcome, 'pass');
  const cov = one(r, 'coverage');
  assert.equal(cov.outcome, 'pass', cov.reason);
  assert.match(cov.reason, /^Usable frames of Polaris cover 2 h of the night \(needs 1 h\)\. Gaps: 18:00–20:00 UTC, 20:59–21:30 UTC, 22:29–05:5\d UTC\.$/);
  // The basis is the astronomically dark time at 50° N (about 18:00 to 06:00 UTC in December).
  assert.equal(r.coverage[0]!.basis, 'observable');
  assert.ok(r.coverage[0]!.basisMinutes > 11 * 60 && r.coverage[0]!.basisMinutes < 12.5 * 60, String(r.coverage[0]!.basisMinutes));
  assert.ok(r.coverage[0]!.gaps.some((g) => g.startUtc === '2026-12-21T20:59:55.000Z' && g.endUtc === '2026-12-21T21:30:00.000Z'));
  const cad = one(r, 'cadence');
  assert.equal(cad.outcome, 'fail');
  assert.match(cad.reason, /^Needs a frame every 10 min; usable frames of Polaris are up to 31 min apart\.$/);
  // Not enough minutes, and a night outside the campaign.
  const short = requestFitReport(series('2027-01-02T20:00:00Z', 30, 60, 55, { group: 'Polaris' }), { ...c, night: { kind: 'date', date: '2027-01-02' } });
  assert.equal(one(short, 'night').outcome, 'fail');
  assert.equal(one(short, 'coverage').outcome, 'fail');
  assert.equal(one(short, 'cadence').outcome, 'pass');
  // Without the region, a campaign night still counts minutes (no share).
  const noRegion = requestFitReport(rows, { ...c, siteRegion: undefined });
  assert.equal(noRegion.coverage[0]!.share, null);
  assert.equal(one(noRegion, 'coverage').outcome, 'pass');
});

test('asap: the first usable frame must be within the start period', () => {
  const time = { mode: 'asap' as const, withinHours: 24, untilUtc: '2026-12-30T00:00:00Z' };
  const base = ctx({ night: { kind: 'date', date: '2026-12-21' } }, { time, publishedAt: '2026-12-21T12:00:00Z' });
  assert.equal(one(requestFitReport(series('2026-12-21T20:00:00Z', 3), base), 'start').outcome, 'pass');
  const late = { ...base, request: { ...base.request, publishedAt: '2026-12-19T12:00:00Z' } };
  const r = requestFitReport(series('2026-12-21T20:00:00Z', 3), late);
  assert.equal(one(r, 'start').outcome, 'fail');
  assert.match(one(r, 'start').reason, /^Needs observing to start by 2026-12-20 12:00 UTC \(24 h after publication\); the first usable frame is from 2026-12-21 20:00 UTC\.$/);
  assert.equal(one(requestFitReport([row()], base), 'start').outcome, 'unknown');
  // No region on a night: the share is unknown.
  assert.equal(one(requestFitReport(series('2026-12-21T20:00:00Z', 3), base), 'coverage').outcome, 'unknown');
});

// ------------------------------------------------------------ thresholds

test('thresholds pass: filters, mono, image scale, field of view, exposure', () => {
  const r = requestFitReport(series('2026-12-21T20:00:00Z', 180, 60, 55, { filter: 'Red' }), ctx({}, req(
    { key: 'filters', value: { match: 'any-of', kinds: ['R', 'V' as never] }, strength: 'hard' },
    { key: 'mono', value: true, strength: 'hard' },
    { key: 'imageScale', value: { minArcsecPerPx: 0.5, maxArcsecPerPx: 2 }, strength: 'hard' },
    { key: 'fovMin', value: { arcmin: 20 }, strength: 'hard' },
    { key: 'maxExposure', value: { s: 60 }, strength: 'hard' },
  )));
  for (const key of ['filters', 'mono', 'imageScale', 'fovMin', 'maxExposure'] as const) assert.equal(one(r, key).outcome, 'pass', `${key}: ${one(r, key).reason}`);
  assert.equal(one(r, 'imageScale').reason, 'Measured image scale 1.2 "/px is within 0.5–2 "/px.');
  assert.equal(one(r, 'fovMin').reason, 'Measured field of view 24′ on the shorter side (needs 20′).');
  assert.equal(one(r, 'target-in-field').outcome, 'pass');
  assert.equal(r.integration[0]!.filterRequested, true);
  assert.equal(r.outcome, 'pass');
});

test('thresholds fail: filters, colour, image scale, field of view, exposure, target outside the field', () => {
  const rows = series('2026-12-21T20:00:00Z', 180, 60, 120, { filter: 'Ha', layout: 'cfa', solved: { scale: 3, fov: [0.3, 0.2], inField: false } });
  const r = requestFitReport(rows, ctx({}, req(
    { key: 'filters', value: { match: 'all-of', kinds: ['R', 'B'] }, strength: 'hard' },
    { key: 'mono', value: true, strength: 'hard' },
    { key: 'imageScale', value: { maxArcsecPerPx: 2 }, strength: 'hard' },
    { key: 'fovMin', value: { arcmin: 20 }, strength: 'hard' },
    { key: 'maxExposure', value: { s: 60 }, strength: 'hard' },
  )));
  assert.equal(one(r, 'filters').reason, 'Needs frames through R and B; this response has none through R or B.');
  assert.equal(one(r, 'mono').reason, 'Needs a mono camera; 180 usable frames are colour (a Bayer mosaic).');
  assert.equal(one(r, 'imageScale').reason, 'Needs an image scale of at most 2 "/px; the plate solutions give 3 "/px.');
  assert.equal(one(r, 'fovMin').reason, 'Needs a field of view of at least 20′; the plate solutions give 12′ on the shorter side.');
  assert.equal(one(r, 'maxExposure').reason, 'Needs exposures of 60 s or shorter; 180 frames are longer (up to 120 s, from the headers).');
  assert.equal(one(r, 'target-in-field').reason, 'M 57 is outside the solved field in 180 of 180 solved frames.');
  for (const key of ['filters', 'mono', 'imageScale', 'fovMin', 'maxExposure', 'target-in-field'] as const) assert.equal(one(r, key).outcome, 'fail', key);
  assert.equal(r.integration[0]!.filterRequested, false);
  assert.equal(r.outcome, 'fail');
});

test('thresholds unknown: unsolved frames, no exposure, unrecognized filters, limiting magnitude', () => {
  const rows = series('2026-12-21T20:00:00Z', 180, 60, null as never, { filter: 'Foo-7nm', solved: false, exposure: null });
  const r = requestFitReport(rows, ctx({}, req(
    { key: 'filters', value: { match: 'any-of', kinds: ['R'] }, strength: 'hard' },
    { key: 'imageScale', value: { minArcsecPerPx: 0.5 }, strength: 'hard' },
    { key: 'fovMin', value: { arcmin: 20 }, strength: 'preferred' },
    { key: 'limitingMag', value: { mag: 15 }, strength: 'hard' },
    { key: 'maxExposure', value: { s: 60 }, strength: 'hard' },
  )));
  for (const key of ['filters', 'imageScale', 'fovMin', 'limitingMag', 'maxExposure', 'target-in-field'] as const) {
    assert.equal(one(r, key).outcome, 'unknown', `${key}: ${one(r, key).reason}`);
  }
  assert.match(one(r, 'limitingMag').reason, /^Needs a limiting magnitude of 15; the analysis doesn't measure one yet/);
  assert.match(one(r, 'filters').reason, /recognize/);
  assert.equal(one(r, 'fovMin').strength, 'preferred');
  assert.equal(r.integration[0]!.integrationSecondsFromHeader, null);
  assert.equal(r.integration[0]!.framesWithoutExposure, 180);
  assert.equal(r.outcome, 'unknown');
});

test('a preferred requirement that fails does not fail the report', () => {
  const r = requestFitReport(series('2026-12-21T20:00:00Z', 180, 60, 55, { layout: 'rgb' }), ctx({}, req({ key: 'mono', value: true, strength: 'preferred' })));
  assert.equal(one(r, 'mono').outcome, 'fail');
  assert.equal(r.outcome, 'pass');
});

test('timing, frame rate and video come from the video files', () => {
  const gps = row({ format: 'adv', video: { timestamps: 'present', timeSource: 'adv-utc', gpsFixFrames: 1000, frameRateFromTimestamps: 30 }, at: '2026-12-21T20:00:00Z' });
  const ser = row({ format: 'ser', video: { frameRateFromTimestamps: 10 }, at: '2026-12-21T20:00:00Z' });
  const avi = row({ format: 'avi', video: { timestamps: 'none', timeSource: 'none', frameRateFromTimestamps: null, durationSeconds: null, frameRateFromHeader: 25 } });
  const reqs = req(
    { key: 'timing', value: { minClass: 'gps-frames' }, strength: 'hard' },
    { key: 'frameRate', value: { fps: 25 }, strength: 'hard' },
    { key: 'video', value: true, strength: 'hard' },
  );
  const good = requestFitReport([gps], ctx({}, reqs));
  assert.deepEqual(['timing', 'frameRate', 'video'].map((k) => one(good, k as FitCheck['key']).outcome), ['pass', 'pass', 'pass']);
  assert.equal(one(good, 'timing').reason, 'Every frame of the 1 ADV video has a GPS time fix.');
  const slow = requestFitReport([ser], ctx({}, reqs));
  assert.equal(one(slow, 'timing').outcome, 'unknown');
  assert.equal(one(slow, 'frameRate').outcome, 'fail');
  assert.match(one(slow, 'frameRate').reason, /^Needs 25 fps; 1 video runs slower \(down to 10 fps/);
  const untimed = requestFitReport([avi], ctx({}, reqs));
  assert.equal(one(untimed, 'timing').outcome, 'fail');
  assert.equal(one(untimed, 'frameRate').outcome, 'unknown');
  const partialFix = requestFitReport([row({ format: 'adv', video: { timeSource: 'adv-utc', gpsFixFrames: 10 } })], ctx({}, reqs));
  assert.equal(one(partialFix, 'timing').outcome, 'fail');
  const frames = requestFitReport(series('2026-12-21T20:00:00Z', 3), ctx({}, req(
    { key: 'timing', value: { minClass: 'pc-ntp' }, strength: 'hard' }, { key: 'video', value: true, strength: 'hard' },
    { key: 'frameRate', value: { fps: 25 }, strength: 'preferred' },
  )));
  assert.equal(one(frames, 'timing').outcome, 'unknown');
  assert.match(one(frames, 'timing').reason, /don't show how the clock was synchronised/);
  assert.equal(one(frames, 'video').outcome, 'fail');
  assert.equal(one(frames, 'frameRate').outcome, 'fail');
  const none = requestFitReport([row()], ctx({}, req({ key: 'timing', value: { minClass: 'pc-ntp' }, strength: 'hard' })));
  assert.equal(one(none, 'timing').outcome, 'fail');
});

test('integration per target and filter; groups that are not the request\'s targets; stacked lights', () => {
  const rows = [
    ...series('2026-12-21T20:00:00Z', 3, 60, 60, { group: 'M57/R' }),
    ...series('2026-12-21T20:10:00Z', 2, 60, 30, { group: 'm-57/B', filter: 'B' }),
    row({ group: 'M 57/R', stack: { kind: 'stacked', method: 'header-hint', framesFromHeader: 20 }, exposure: 1200 }),
    ...series('2026-12-21T21:00:00Z', 2, 60, 60, { group: 'NGC 7000/Ha' }),
  ];
  const r = requestFitReport(rows, ctx({}, { targets: [M57, POLE], requirements: [{ key: 'filters', value: { match: 'any-of', kinds: ['R'] }, strength: 'hard' }] }));
  const brief = r.integration.map((i) => [i.target, i.requested, i.filter, i.filterRequested, i.frames, i.stackedFrames, i.integrationSecondsFromHeader]);
  // Polaris has no frames, so no integration (its `frames` check fails); NGC 7000 is not one of the targets.
  assert.deepEqual(brief, [
    ['M 57', true, 'B', false, 2, 0, 60],
    ['M 57', true, 'R', true, 4, 1, 180],
    ['NGC 7000', false, 'Ha', false, 2, 0, 120],
  ]);
  assert.equal(checks(r, 'frames').find((c) => c.target === 'Polaris')!.outcome, 'fail');
  assert.ok(!r.checks.some((c) => c.target === 'NGC 7000'));
});

// ------------------------------------------------------------ header consistency

const night = (over: Partial<FitContext> = {}) => ({ request: request(), night: { kind: 'window', index: 0 } as const, ...over });

test('header consistency: dark signal must rise with the header exposure', () => {
  const bad = [
    row({ frameType: 'bias', median: 1000, exposure: 0 }),
    ...[1, 2].map(() => row({ frameType: 'dark', median: 1100, exposure: 60 })),
    ...[1, 2, 3].map((i) => row({ frameType: 'dark', median: 1010, exposure: 300, name: `dark_300_${i}.fits` })),
  ];
  const f = consistencyFindings(bad, night());
  assert.equal(f.length, 1);
  assert.equal(f[0]!.code, 'dark-signal');
  assert.equal(f[0]!.count, 3);
  assert.deepEqual(f[0]!.frames.map((x) => x.name), ['dark_300_1.fits', 'dark_300_2.fits', 'dark_300_3.fits']);
  assert.match(f[0]!.message, /^The darks of 300 s \(median 1010 ADU\) are darker than those of 60 s \(1100 ADU\)/);
  // Darker than the bias.
  const belowBias = consistencyFindings([row({ frameType: 'bias', median: 1000 }), row({ frameType: 'dark', median: 950, exposure: 30 })], night());
  assert.match(belowBias[0]!.message, /darker than the bias/);
  // Consistent: rising, or within the tolerance; at another temperature or size they are not compared.
  const ok = [
    row({ frameType: 'bias', median: 1000 }), row({ frameType: 'dark', median: 1005, exposure: 60 }), row({ frameType: 'dark', median: 1030, exposure: 300 }),
    row({ frameType: 'dark', median: 1029, exposure: 600 }),
    row({ frameType: 'dark', median: 900, exposure: 900, temperature: -20 }),
  ];
  assert.deepEqual(consistencyFindings(ok, night()), []);
});

test('header consistency: capture times out of order, overlapping, outside the night; video times', () => {
  const t0 = '2026-12-21T20:00:00Z';
  const lights = [1, 2, 3, 4, 5].map((i) => row({ name: `light_${String(i).padStart(3, '0')}.fits`, exposure: 60, at: at(t0, [0, 70, 140, 100, 280][i - 1]!) }));
  // light_004 (t+100 s) is earlier than light_003 (t+140 s); in time order it starts before light_002's exposure
  // (70–130 s) ends, and light_003 before light_004's (100–160 s) ends.
  const f = consistencyFindings(lights, night());
  assert.deepEqual(f.map((x) => x.code), ['time-order', 'time-overlap']);
  assert.deepEqual(f[0]!.frames.map((x) => x.name), ['light_004.fits']);
  assert.match(f[0]!.message, /^1 numbered frame has an earlier capture time \(DATE-OBS\) than a frame numbered before it/);
  assert.deepEqual(f[1]!.frames.map((x) => x.name), ['light_004.fits', 'light_003.fits']);
  assert.match(f[1]!.message, /^2 frames start before the previous frame's exposure ends/);
  // In order and spaced by their exposure: nothing. A tiny overlap (clock rounding) is within the tolerance.
  const fine = [0, 60, 119.6, 180].map((s, i) => row({ name: `light_${i}.fits`, exposure: 60, at: at(t0, s) }));
  assert.deepEqual(consistencyFindings(fine, night()), []);
  // Missing times are not an inconsistency.
  assert.deepEqual(consistencyFindings([row({ name: 'a1.fits' }), row({ name: 'a2.fits' }), row({ name: 'a3.fits' })], night()), []);
  // Outside the window (with its 30 min slack): lights only; a dark from a library is fine.
  const outside = consistencyFindings([
    row({ at: '2026-12-14T21:00:00' }), row({ at: '2026-12-21T19:45:00' }), row({ frameType: 'dark', at: '2026-11-01T10:00:00' }),
  ], night());
  assert.deepEqual(outside.map((x) => [x.code, x.count]), [['time-outside-night', 1]]);
  assert.match(outside[0]!.message, /outside the window this response covers/);
  const byDate = consistencyFindings([row({ at: '2026-12-23T03:00:00Z' })], night({ night: { kind: 'date', date: '2026-12-21' }, siteRegion: { lat: 50, lon: 0 } }));
  assert.deepEqual(byDate.map((x) => x.code), ['time-outside-night']);
  // A video whose frame times go backwards.
  const video = consistencyFindings([row({ format: 'ser', video: { timestamps: 'invalid' } })], night());
  assert.deepEqual(video.map((x) => x.code), ['video-time-order']);
});

test('header consistency: filters against groups, and the analysis flags on header type and WCS', () => {
  const rows = [
    row({ group: 'M 57/R', filter: 'Ha' }), row({ group: 'M 57/R', filter: 'Red' }), row({ group: 'M 57/Ha 7nm', filter: 'Ha' }),
    row({ frameType: 'flat', group: 'B', filter: 'V' }), row({ frameType: 'flat', group: 'L', filter: 'Lum' }),
    row({ flags: ['image-type-mismatch'] }), row({ flags: ['header-wcs-mismatch', 'drift'] }),
  ];
  const f = consistencyFindings(rows, night());
  assert.deepEqual(f.map((x) => [x.code, x.count]), [['filter-group', 2], ['image-type', 1], ['header-wcs', 1]]);
  assert.match(f[0]!.message, /^2 frames' FILTER header names another filter than their group/);
});

test('findings list at most MAX_REFS frames but count them all; the report is plain JSON', () => {
  const darks = [row({ frameType: 'dark', median: 1200, exposure: 10 }), ...Array.from({ length: 30 }, () => row({ frameType: 'dark', median: 1000, exposure: 100 }))];
  const r = requestFitReport([...darks, ...series('2026-12-21T20:00:00Z', 5)], ctx());
  const d = r.consistency.find((x) => x.code === 'dark-signal')!;
  assert.equal(d.count, 30);
  assert.equal(d.frames.length, MAX_REFS);
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
  assert.equal(r.version, 1);
  assert.equal(r.computedAt, new Date(NOW).toISOString());
});

test('rows that are not analysis rows are ignored; failed rows count for nothing', () => {
  const failed = { ...row(), status: 'failed', frameType: null, science: null } as unknown as AnalysisRow;
  const r = requestFitReport([null, 5, 'x', { fileId: 1 }, failed], ctx());
  assert.equal(one(r, 'frames').outcome, 'fail');
  assert.deepEqual(r.integration, []);
  assert.deepEqual(r.consistency, []);
});

test('the request type is the shared one', () => {
  // Compile-time: a stored request (RequestInput + publishedAt) is accepted as the context's request.
  const stored: Pick<ScienceRequest, 'targets' | 'time' | 'constraints' | 'requirements' | 'publishedAt'> = request();
  assert.ok(requestFitReport([], { request: stored, night: { kind: 'window', index: 0 }, now: NOW }));
});
