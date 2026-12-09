// SPDX-License-Identifier: Apache-2.0
// The requirement registry (shared/requests/registry.ts): every evaluator's pass, fail and unknown (unknown from a
// missing field, with its fix), and matching and ranking (shared/requests/match.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCapabilities, type Item, type Profile, type Site, type Train } from '../equipment/index.ts';
import {
  LIMITING_MAG_BORDERLINE, REGISTRY, REQUIREMENT_KEYS, effectiveRequirements, evaluateRequest, evaluateRequirement, rankRequests,
  soonestStart, type EvalContext, type Evaluation, type PairInput, type RequestEvaluation, type RequirementKey,
  type RequirementValue, type ScienceRequest,
} from '../requests/index.ts';

const NOW = Date.parse('2026-12-01T00:00:00Z');
type Raw = Record<string, unknown>;

const ITEMS = {
  mount: { id: 'm', kind: 'mount', name: 'Mount', mountType: 'geq', payloadKg: 20, nonSidereal: true, portable: true },
  optics: { id: 'o', kind: 'optics', name: 'Scope', design: 'sct', apertureMm: 203, focalLengthMm: 2032, obstructionPct: 34 },
  camera: {
    id: 'c', kind: 'camera', name: 'Cam', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 3096, heightPx: 2080,
    peakQePct: 80, readNoiseE: 1.5, minExposureS: 0.0001, maxFps: 20, maxFpsRoi: 120, shutter: 'global', video: true,
    timing: 'gps-frames', timingAccuracyMs: 1,
  },
  filterV: { id: 'fv', kind: 'filter', name: 'V', filterKind: 'johnson-V', size: '1.25in' },
  guider: { id: 'g', kind: 'guider', name: 'OAG', guiderType: 'oag' },
  guideCam: { id: 'gc', kind: 'camera', name: 'Guide cam', cameraKind: 'planetary', colour: 'mono', pixelUm: 2.9, widthPx: 1936, heightPx: 1096 },
  spectro: { id: 'sp', kind: 'spectrograph', name: 'Spec', specType: 'slit', resolvingPower: 1500, minNm: 380, maxNm: 750 },
  ntp: { id: 'td', kind: 'timing-device', name: 'NTP', deviceType: 'ntp-server', accuracyMs: 20 },
} satisfies Record<string, Raw>;

const SITE: Site = {
  id: 'home', name: 'Home', location: { latitude: 50, longitude: 0 }, timeZone: 'Europe/London', bortle: 4, sqm: 21.2,
  seeingArcsec: 2.5, mpcCode: 'X99',
};
const PROFILE: Profile = { aavsoCode: 'XYZ', travelKm: 100, availability: { weekdays: [0, 1, 2, 3, 4, 5, 6], blackouts: [] } };

const REQUEST: ScienceRequest = {
  title: 'R', scienceCase: 'custom', summary: 'S', credit: { kind: 'none' }, delivery: {}, observersWanted: 1, priority: 'normal',
  targets: [{ name: 'Polaris', raDeg: 37.95, decDeg: 89.264 }],
  time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T20:00:00Z', endUtc: '2026-12-20T23:00:00Z' }] },
  constraints: { minAltitudeDeg: 30, darkness: 'astronomical' },
  requirements: [],
};

/** A context with the base train (mount, optics, camera, V filter, OAG, spectrograph); fields can be overridden or removed (undefined). */
function ctx(o: { mount?: Raw; optics?: Raw; camera?: Raw; train?: Partial<Train>; site?: Partial<Site>; profile?: Partial<Profile>; request?: Partial<ScienceRequest> } = {}): EvalContext {
  const strip = (r: Raw) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
  const items = [
    strip({ ...ITEMS.mount, ...o.mount }), strip({ ...ITEMS.optics, ...o.optics }), strip({ ...ITEMS.camera, ...o.camera }),
    ITEMS.filterV, ITEMS.guider, ITEMS.guideCam, ITEMS.spectro, ITEMS.ntp,
  ] as unknown as Item[];
  const train = strip({
    id: 't', name: 'Train', mountId: 'm', opticsId: 'o', cameraId: 'c', filterId: 'fv', guiderId: 'g', guideCameraId: 'gc',
    spectrographId: 'sp', unattended: true, ...o.train,
  }) as unknown as Train;
  const site = strip({ ...SITE, ...o.site }) as unknown as Site;
  const profile = strip({ ...PROFILE, ...o.profile }) as Profile;
  return { request: { ...REQUEST, ...o.request }, train, items, site, profile, now: NOW, summary: computeCapabilities(train, items, site) };
}

const ev = <K extends RequirementKey>(key: K, value: RequirementValue[K], c: EvalContext = ctx()): Evaluation => evaluateRequirement(key, value, c);
/** Asserts the outcome (and the fix, when given) and returns the reason. */
function expect(e: Evaluation, outcome: Evaluation['outcome'], fix?: Evaluation['fix']): string {
  assert.equal(e.outcome, outcome, e.reason);
  assert.deepEqual(e.fix, fix, e.reason);
  assert.match(e.reason, /^[A-Z].*\.$/, 'a sentence');
  return e.reason;
}

test('the registry has an evaluator for every key', () => {
  assert.deepEqual(Object.keys(REGISTRY).sort(), [...REQUIREMENT_KEYS].sort());
});

test('filters: any-of and all-of; clear is an unfiltered train or luminance; never unknown (filters are always known)', () => {
  assert.equal(expect(ev('filters', { match: 'any-of', kinds: ['johnson-R', 'johnson-V'] }), 'pass'), 'This train has Johnson V.');
  assert.equal(expect(ev('filters', { match: 'all-of', kinds: ['johnson-B', 'johnson-V'] }), 'fail', { kind: 'add', itemKind: 'filter' }),
    'Needs Johnson B and Johnson V filters; this train lacks Johnson B.');
  expect(ev('filters', { match: 'any-of', kinds: ['Ha', 'clear'] }), 'fail', { kind: 'add', itemKind: 'filter' });
  expect(ev('filters', { match: 'any-of', kinds: ['clear'] }, ctx({ train: { filterId: undefined } })), 'pass');
});

test('mono: never unknown (colour is required on a camera)', () => {
  expect(ev('mono', true), 'pass');
  assert.equal(expect(ev('mono', true, ctx({ camera: { colour: 'osc', bayer: 'RGGB' } })), 'fail', { kind: 'add', itemKind: 'camera' }),
    'Needs a mono camera; this train has a colour (OSC) camera.');
});

test('imageScale and fovMin: from the geometry, never unknown', () => {
  // scale = 206.265 × 3.76 / 2032 = 0.3817 "/px; FOV short side = 3437.75 × 7.821 mm / 2032 = 13.2′
  assert.equal(expect(ev('imageScale', { minArcsecPerPx: 0.3, maxArcsecPerPx: 1 }), 'pass'), 'Image scale 0.38 "/px is within 0.3–1 "/px.');
  assert.equal(expect(ev('imageScale', { minArcsecPerPx: 0.5 }), 'fail'), 'Needs an image scale of at least 0.5 "/px; this train gives 0.38 "/px.');
  expect(ev('imageScale', { maxArcsecPerPx: 0.3 }), 'fail');
  assert.equal(expect(ev('fovMin', { arcmin: 13 }), 'pass'), 'Field of view 13.2′ on the shorter side (needs 13′).');
  expect(ev('fovMin', { arcmin: 20 }), 'fail');
});

test('apertureMin: from the optics (aperture is required, so unknown only if the optics are missing)', () => {
  expect(ev('apertureMin', { mm: 200 }), 'pass');
  assert.equal(expect(ev('apertureMin', { mm: 250 }), 'fail'), 'Needs an aperture of at least 250 mm; this train has 203 mm.');
  const c = ctx();
  expect(evaluateRequirement('apertureMin', { mm: 200 }, { ...c, items: c.items.filter((i) => i.kind !== 'optics') }), 'unknown', { kind: 'add', itemKind: 'optics' });
});

test('limitingMag: pass, fail, borderline unknown, and unknown with the first missing fact as the fix', () => {
  const lm = ctx().summary.limitingMagnitude.value as number;
  assert.equal(typeof lm, 'number');
  expect(ev('limitingMag', { mag: lm - 1 }), 'pass');
  expect(ev('limitingMag', { mag: lm + 1 }), 'fail');
  assert.match(expect(ev('limitingMag', { mag: lm + LIMITING_MAG_BORDERLINE }), 'unknown'), /too close to call \(borderline, estimated\)\.$/);
  expect(ev('limitingMag', { mag: lm - LIMITING_MAG_BORDERLINE }), 'unknown');
  assert.equal(expect(ev('limitingMag', { mag: 12 }, ctx({ camera: { readNoiseE: undefined } })), 'unknown', { kind: 'item', itemId: 'c', field: 'readNoiseE' }),
    "Needs a limiting magnitude of 12; it can't be estimated without the camera's read noise: add it.");
  expect(ev('limitingMag', { mag: 12 }, ctx({ site: { seeingArcsec: undefined } })), 'unknown', { kind: 'site', siteId: 'home', field: 'seeingArcsec' });
  expect(ev('limitingMag', { mag: 12 }, ctx({ site: { sqm: undefined, bortle: undefined } })), 'unknown', { kind: 'site', siteId: 'home', field: 'sqm' });
});

test('timing: class and accuracy, from the camera or a timing device', () => {
  assert.equal(expect(ev('timing', { minClass: 'pc-gps-pps', maxMs: 10 }), 'pass'), 'This train has GPS-timestamped frames (±1 ms).');
  const noTiming = { timing: undefined, timingAccuracyMs: undefined };
  assert.equal(expect(ev('timing', { minClass: 'pc-gps-pps' }, ctx({ camera: noTiming })), 'unknown', { kind: 'item', itemId: 'c', field: 'timing' }),
    "Needs GPS PPS timing; your camera's timing isn't recorded: add it.");
  // Camera on NTP without an accuracy: an NTP timing device (±20 ms) is the better source.
  const ntpCam = { timing: 'pc-ntp', timingAccuracyMs: undefined };
  expect(ev('timing', { minClass: 'pc-ntp', maxMs: 50 }, ctx({ camera: ntpCam, train: { timingId: 'td' } })), 'pass');
  assert.equal(expect(ev('timing', { minClass: 'pc-ntp', maxMs: 10 }, ctx({ camera: ntpCam, train: { timingId: 'td' } })), 'fail', { kind: 'add', itemKind: 'timing-device' }),
    "Needs PC clock with NTP (±10 ms or better); this train's timing is ±20 ms.");
  expect(ev('timing', { minClass: 'pc-ntp', maxMs: 10 }, ctx({ camera: ntpCam })), 'unknown', { kind: 'item', itemId: 'c', field: 'timingAccuracyMs' });
  assert.equal(expect(ev('timing', { minClass: 'pc-gps-pps' }, ctx({ camera: ntpCam })), 'fail', { kind: 'add', itemKind: 'timing-device' }),
    'Needs GPS PPS timing; this train has PC clock with NTP.');
});

test('maxExposure, frameRate, globalShutter and video: from the camera', () => {
  expect(ev('maxExposure', { s: 0.1 }), 'pass');
  expect(ev('maxExposure', { s: 0.00001 }), 'fail', { kind: 'add', itemKind: 'camera' });
  expect(ev('maxExposure', { s: 0.1 }, ctx({ camera: { minExposureS: undefined } })), 'unknown', { kind: 'item', itemId: 'c', field: 'minExposureS' });

  assert.equal(expect(ev('frameRate', { fps: 100 }), 'pass'), 'Your camera reaches 120 fps with a region of interest (needs 100).');
  expect(ev('frameRate', { fps: 200 }), 'fail', { kind: 'add', itemKind: 'camera' });
  expect(ev('frameRate', { fps: 10 }, ctx({ camera: { maxFpsRoi: undefined } })), 'pass'); // full frame is enough
  expect(ev('frameRate', { fps: 30 }, ctx({ camera: { maxFpsRoi: undefined } })), 'unknown', { kind: 'item', itemId: 'c', field: 'maxFpsRoi' });
  expect(ev('frameRate', { fps: 30 }, ctx({ camera: { maxFps: undefined, maxFpsRoi: undefined } })), 'unknown', { kind: 'item', itemId: 'c', field: 'maxFps' });

  expect(ev('globalShutter', true), 'pass');
  expect(ev('globalShutter', true, ctx({ camera: { shutter: 'rolling' } })), 'fail', { kind: 'add', itemKind: 'camera' });
  expect(ev('globalShutter', true, ctx({ camera: { shutter: undefined } })), 'unknown', { kind: 'item', itemId: 'c', field: 'shutter' });

  expect(ev('video', true), 'pass');
  expect(ev('video', true, ctx({ camera: { video: false } })), 'fail', { kind: 'add', itemKind: 'camera' });
  expect(ev('video', true, ctx({ camera: { video: undefined } })), 'unknown', { kind: 'item', itemId: 'c', field: 'video' });
});

test('spectroscopy: resolving power and coverage; never unknown (spectrograph fields are required)', () => {
  assert.equal(expect(ev('spectroscopy', { minResolvingPower: 1000, minNm: 400, maxNm: 700 }), 'pass'),
    "This train's spectrograph has R = 1500 and covers 380–750 nm.");
  expect(ev('spectroscopy', { minResolvingPower: 5000 }), 'fail');
  assert.equal(expect(ev('spectroscopy', { minResolvingPower: 1000, minNm: 350 }), 'fail'),
    "Needs a spectrograph with R ≥ 1000 covering 350–… nm; this train's spectrograph covers 380–750 nm.");
  assert.equal(expect(ev('spectroscopy', { minResolvingPower: 1000 }, ctx({ train: { spectrographId: undefined } })), 'fail', { kind: 'add', itemKind: 'spectrograph' }),
    'Needs a spectrograph with R ≥ 1000; this train has none.');
});

test('nonSidereal: from the mount', () => {
  expect(ev('nonSidereal', true), 'pass');
  expect(ev('nonSidereal', true, ctx({ mount: { nonSidereal: false } })), 'fail', { kind: 'add', itemKind: 'mount' });
  expect(ev('nonSidereal', true, ctx({ mount: { nonSidereal: undefined } })), 'unknown', { kind: 'item', itemId: 'm', field: 'nonSidereal' });
});

test('autoguiding: a guider on the train; never unknown', () => {
  expect(ev('autoguiding', true), 'pass');
  expect(ev('autoguiding', true, ctx({ train: { guiderId: undefined, guideCameraId: undefined } })), 'fail', { kind: 'add', itemKind: 'guider' });
});

test('unattended: from the train', () => {
  expect(ev('unattended', true), 'pass');
  expect(ev('unattended', true, ctx({ train: { unattended: false } })), 'fail', { kind: 'train', trainId: 't', field: 'unattended' });
  expect(ev('unattended', true, ctx({ train: { unattended: undefined } })), 'unknown', { kind: 'train', trainId: 't', field: 'unattended' });
});

test('skyQuality: Bortle or SQM, converted through the table when only one is entered', () => {
  assert.equal(expect(ev('skyQuality', { bortleMax: 4, sqmMin: 21 }), 'pass'), 'Your site is Bortle 4, SQM 21.2 (needs Bortle 4 or darker or SQM 21 or more).');
  expect(ev('skyQuality', { bortleMax: 3 }), 'fail');
  expect(ev('skyQuality', { sqmMin: 21.5 }), 'fail');
  // Only SQM entered: Bortle 4 ↔ 21.1 in BORTLE_TO_SQM.
  expect(ev('skyQuality', { bortleMax: 4 }, ctx({ site: { bortle: undefined } })), 'pass');
  expect(ev('skyQuality', { bortleMax: 3 }, ctx({ site: { bortle: undefined } })), 'fail');
  // Only Bortle entered: class 4 is about SQM 21.1, decided only when 0.5 or more from the limit.
  expect(ev('skyQuality', { sqmMin: 20.5 }, ctx({ site: { sqm: undefined } })), 'pass');
  expect(ev('skyQuality', { sqmMin: 21.7 }, ctx({ site: { sqm: undefined } })), 'fail');
  expect(ev('skyQuality', { sqmMin: 21 }, ctx({ site: { sqm: undefined } })), 'unknown', { kind: 'site', siteId: 'home', field: 'sqm' });
  expect(ev('skyQuality', { bortleMax: 4 }, ctx({ site: { sqm: undefined, bortle: undefined } })), 'unknown', { kind: 'site', siteId: 'home', field: 'sqm' });
});

test('mpcCode and aavsoCode: present passes; absent is unknown, never pass', () => {
  expect(ev('mpcCode', true), 'pass');
  expect(ev('mpcCode', true, ctx({ site: { mpcCode: undefined } })), 'unknown', { kind: 'site', siteId: 'home', field: 'mpcCode' });
  expect(ev('aavsoCode', true), 'pass');
  assert.equal(expect(ev('aavsoCode', true, ctx({ profile: { aavsoCode: undefined } })), 'unknown', { kind: 'profile', field: 'aavsoCode' }),
    "Needs an AAVSO observer code; yours isn't recorded: add it to your profile.");
});

test('occultationPath: inside, within the uncertainty, inside only with travel, and the unknowns', () => {
  // The path runs along the equator from 0° to 10° E with a 50 km half-width; the site is at 5° E. 1° = 111.2 km.
  const path = { centreLine: [{ lat: 0, lon: 0 }, { lat: 0, lon: 10 }], halfWidthKm: 50 };
  const at = (lat: number, o: Parameters<typeof ctx>[0] = {}, extra: Raw = {}) =>
    ev('occultationPath', true, ctx({ ...o, site: { location: { latitude: lat, longitude: 5 }, ...o.site }, request: { location: { path: { ...path, ...extra } } } }));
  assert.equal(expect(at(0.3), 'pass'), 'Your site is inside the path, 33 km from its centre line (half-width 50 km).');
  // 1° off: 111 km from the centre, 61 km outside.
  assert.equal(expect(at(1, {}, { uncertaintyKm: 70 }), 'pass'), 'Your site is 61 km outside the path, within its 70 km uncertainty.');
  assert.equal(expect(at(1), 'pass'), 'Your site is 61 km outside the path, within your 100 km travel distance with a portable mount.');
  assert.equal(expect(at(1, { profile: { travelKm: 50 } }), 'fail', { kind: 'profile', field: 'travelKm' }), 'Your site is 61 km outside the path, beyond your 50 km travel distance.');
  expect(at(1, { mount: { portable: false } }), 'fail');
  expect(at(1, { mount: { portable: undefined } }), 'unknown', { kind: 'item', itemId: 'm', field: 'portable' });
  expect(at(1, { profile: { travelKm: undefined } }), 'unknown', { kind: 'profile', field: 'travelKm' });
  // Inside needs neither a portable mount nor a travel distance.
  expect(at(0.3, { mount: { portable: undefined }, profile: { travelKm: undefined } }), 'pass');
});

test('region: inside or outside the box; never unknown (the site location is required)', () => {
  const r = (box: Raw) => ev('region', true, ctx({ request: { location: { region: box as never } } }));
  expect(r({ latMin: 40, latMax: 60, lonMin: -10, lonMax: 10 }), 'pass');
  assert.equal(expect(r({ latMin: -60, latMax: -20, lonMin: -10, lonMax: 10 }), 'fail'),
    'Needs a site between latitudes -60° and -20° and longitudes -10° and 10°; yours is outside.');
});

test('availability: weekdays and blackouts in the site time zone; unknown without availability', () => {
  // The window 2026-12-20 20:00–23:00 UTC is Sunday evening in London.
  expect(ev('availability', true), 'pass');
  expect(ev('availability', true, ctx({ profile: { availability: { weekdays: [1, 2, 3, 4, 5], blackouts: [] } } })), 'fail', { kind: 'profile', field: 'availability' });
  expect(ev('availability', true, ctx({ profile: { availability: { weekdays: [0], blackouts: [{ start: '2026-12-19', end: '2026-12-26' }] } } })), 'fail', { kind: 'profile', field: 'availability' });
  expect(ev('availability', true, ctx({ profile: { availability: undefined } })), 'unknown', { kind: 'profile', field: 'availability' });
  // In Auckland (UTC+13 in December) the same window is Monday morning.
  expect(ev('availability', true, ctx({ site: { timeZone: 'Pacific/Auckland' }, profile: { availability: { weekdays: [1], blackouts: [] } } })), 'pass');
  // A campaign counts each of its dates.
  const campaign = { mode: 'campaign', startDate: '2026-12-14', endDate: '2026-12-20', cadence: { kind: 'nightly' }, minNights: 1 } as const;
  assert.equal(expect(ev('availability', true, ctx({ request: { time: campaign }, profile: { availability: { weekdays: [6, 0], blackouts: [] } } })), 'pass'),
    "You're available on 2 of the 7 dates this request covers.");
});

test('visibility: from the request time and constraints and the site', () => {
  const v = expect(ev('visibility', true), 'pass');
  assert.equal(v, 'Polaris is observable for 3 h continuously.');
  expect(ev('visibility', true, ctx({ site: { location: { latitude: -50, longitude: 0 } } })), 'fail');
});

// ------------------------------------------------------------ matching

const pairFrom = (c: EvalContext, siteId = c.site.id): PairInput => ({ train: c.train, items: c.items, site: { ...c.site, id: siteId } });

test('evaluateRequest: match, match-if and no per pair; visibility is always first and hard; the best pair', () => {
  const request: ScienceRequest = {
    ...REQUEST,
    requirements: [
      { key: 'visibility', value: true, strength: 'hard' }, // listed or not, evaluated once, as hard
      { key: 'timing', value: { minClass: 'pc-gps-pps', maxMs: 10 }, strength: 'hard' },
      { key: 'mono', value: true, strength: 'preferred' },
      { key: 'aavsoCode', value: true, strength: 'preferred' },
    ],
  };
  assert.deepEqual(effectiveRequirements(request).map((q) => q.key), ['visibility', 'timing', 'mono', 'aavsoCode']);
  const good = pairFrom(ctx(), 'home');
  const unknownTiming = pairFrom(ctx({ camera: { timing: undefined } }), 'home');
  const southern = pairFrom(ctx({ site: { location: { latitude: -40, longitude: 0 } } }), 'south');
  const res = evaluateRequest(request, [southern, unknownTiming, good], { aavsoCode: 'ABC' }, { now: NOW });
  assert.deepEqual(res.pairs.map((p) => [p.siteId, p.outcome]), [['south', 'no'], ['home', 'match-if'], ['home', 'match']]);
  assert.equal(res.outcome, 'match');
  assert.equal(res.best, res.pairs[2]);
  assert.equal(res.best!.preferredPassed, 2);
  assert.deepEqual(res.best!.results.map((r) => [r.key, r.strength, r.outcome]), [
    ['visibility', 'hard', 'pass'], ['timing', 'hard', 'pass'], ['mono', 'preferred', 'pass'], ['aavsoCode', 'preferred', 'pass'],
  ]);
  assert.equal(res.pairs[1]!.hardUnknown, 1);
  assert.deepEqual(res.pairs[0]!.results[0]!.windows, []);
  // A failing preferred requirement doesn't stop a match; an unknown hard one makes it match-if.
  const onlyIf = evaluateRequest(request, [unknownTiming], {}, { now: NOW });
  assert.equal(onlyIf.outcome, 'match-if');
  assert.equal(onlyIf.best!.results[3]!.outcome, 'unknown');
  // No pairs: no match.
  assert.deepEqual(evaluateRequest(request, [], {}, { now: NOW }), { outcome: 'no', pairs: [], best: undefined });
});

test('the best pair prefers more preferred requirements passed, then fewer unknown hard ones', () => {
  const request: ScienceRequest = { ...REQUEST, requirements: [{ key: 'mono', value: true, strength: 'preferred' }] };
  const osc = pairFrom(ctx({ camera: { colour: 'osc', bayer: 'RGGB' } }), 'a');
  const mono = pairFrom(ctx(), 'b');
  assert.equal(evaluateRequest(request, [osc, mono], {}, { now: NOW }).best!.siteId, 'b');
});

// ------------------------------------------------------------ ranking

function entry(id: string, outcome: RequestEvaluation['outcome'], priority: ScienceRequest['priority'], preferredPassed: number, start: string) {
  const request: ScienceRequest = { ...REQUEST, id, priority, time: { mode: 'windows', windows: [{ startUtc: start, endUtc: '2027-01-31T00:00:00Z' }] } };
  const best = { trainId: 't', siteId: 's', outcome, results: [], preferredPassed, hardUnknown: 0 };
  return { request, evaluation: { outcome, pairs: [best], best } };
}

test('rankRequests: outcome, then priority, then preferred passed, then the soonest window', () => {
  const entries = [
    entry('no-urgent', 'no', 'urgent', 5, '2026-12-02T00:00:00Z'),
    entry('if-normal', 'match-if', 'normal', 0, '2026-12-02T00:00:00Z'),
    entry('match-normal-late', 'match', 'normal', 1, '2026-12-20T00:00:00Z'),
    entry('match-normal-soon', 'match', 'normal', 1, '2026-12-05T00:00:00Z'),
    entry('match-normal-more', 'match', 'normal', 2, '2026-12-25T00:00:00Z'),
    entry('match-high', 'match', 'high', 0, '2026-12-30T00:00:00Z'),
    entry('match-urgent', 'match', 'urgent', 0, '2026-12-30T00:00:00Z'),
  ];
  assert.deepEqual(rankRequests(entries, NOW).map((e) => e.request.id), [
    'match-urgent', 'match-high', 'match-normal-more', 'match-normal-soon', 'match-normal-late', 'if-normal', 'no-urgent',
  ]);
  assert.equal(entries[0]!.request.id, 'no-urgent', 'the input is not reordered');
});

test('soonestStart: the next start for each time mode; Infinity once over', () => {
  const w = { ...REQUEST, time: { mode: 'windows', windows: [{ startUtc: '2026-11-01T00:00:00Z', endUtc: '2026-11-02T00:00:00Z' }, { startUtc: '2026-12-10T00:00:00Z', endUtc: '2026-12-11T00:00:00Z' }] } } as ScienceRequest;
  assert.equal(soonestStart(w, NOW), Date.parse('2026-12-10T00:00:00Z'));
  assert.equal(soonestStart(w, Date.parse('2026-12-12T00:00:00Z')), Infinity);
  const c = { ...REQUEST, time: { mode: 'campaign', startDate: '2026-11-20', endDate: '2026-12-10', cadence: { kind: 'nightly' }, minNights: 1 } } as ScienceRequest;
  assert.equal(soonestStart(c, NOW), NOW); // under way
  const a = { ...REQUEST, publishedAt: '2026-12-02T00:00:00.000Z', time: { mode: 'asap', withinHours: 24, untilUtc: '2026-12-05T00:00:00Z' } } as ScienceRequest;
  assert.equal(soonestStart(a, NOW), Date.parse('2026-12-02T00:00:00Z'));
});
