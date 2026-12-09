// SPDX-License-Identifier: Apache-2.0
// Visibility (shared/requests/visibility.ts) and path geometry (shared/requests/geo.ts), with worked cases whose
// answers follow from hand calculation (noted in comments) or from astronomy-engine directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Body, Equator, Horizon, Illumination, Observer } from 'astronomy-engine';
import type { Site } from '../equipment/index.ts';
import {
  EARTH_RADIUS_KM, VISIBILITY, checkVisibility, distanceKm, distanceToLineKm, distanceToSegmentKm, formatMinutes, inRegion,
  requestMinAltitude, siteHorizonAt, type ObservingConstraints, type RequestTime, type Target,
} from '../requests/index.ts';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const site = (lat: number, lon: number, extra: Partial<Site> = {}): Site => ({ id: 's', name: 'S', location: { latitude: lat, longitude: lon }, timeZone: 'UTC', ...extra });
const windows = (...w: [string, string][]): RequestTime => ({ mode: 'windows', windows: w.map(([startUtc, endUtc]) => ({ startUtc, endUtc })) });
const dark: ObservingConstraints = { minAltitudeDeg: 20, darkness: 'astronomical' };
// Polaris: J2000 RA 2h 31m 49s = 37.95°, Dec +89.264°. From latitude φ its altitude stays within φ ± 0.74°
// (90° − dec), so it is circumpolar for any φ > 0.74°.
const polaris: Target = { name: 'Polaris', raDeg: 37.95, decDeg: 89.264 };
const deepSouth: Target = { name: 'Deep south', raDeg: 100, decDeg: -60 };
const EVENING = (date: string): [string, string] => [`${date}T20:00:00Z`, `${date}T23:00:00Z`];

test('a target at dec −60° never rises for a site at +50°', () => {
  // Highest altitude = 90° − |φ − δ| = 90° − 110° = −20°: below the horizon all day.
  const r = checkVisibility([deepSouth], windows(EVENING('2026-12-20')), { darkness: 'any' }, site(50, 0), { now: NOW });
  assert.equal(r.pass, false);
  assert.equal(r.reason, 'Deep south never rises above 0° (or this site\'s horizon) during the window.');
  // ...but rises at 30° S, where its upper culmination is at 90° − |−30 − (−60)| = 60°. Over a whole night
  // it is observable at some time (RA 100° transits near local midnight in late December).
  const south = checkVisibility([deepSouth], windows(['2026-12-20T12:00:00Z', '2026-12-21T12:00:00Z']), dark, site(-30, 20), { now: NOW });
  assert.equal(south.pass, true, south.reason);
});

test('a transit window fully in daylight fails on darkness, not altitude', () => {
  // London (51.5° N) at the June solstice: the Sun is at 90 − 51.5 + 23.4 ≈ 62° at noon; Polaris is at ≈ 51.5°.
  const r = checkVisibility([polaris], windows(['2026-06-21T10:00:00Z', '2026-06-21T14:00:00Z']), { minAltitudeDeg: 30, darkness: 'nautical' }, site(51.5, 0), { now: NOW });
  assert.equal(r.pass, false);
  assert.equal(r.reason, 'Polaris is only above 30° in daylight or twilight during the window.');
  // `darkness: any` has no Sun limit.
  const any = checkVisibility([polaris], windows(['2026-06-21T10:00:00Z', '2026-06-21T14:00:00Z']), { minAltitudeDeg: 30, darkness: 'any' }, site(51.5, 0), { now: NOW });
  assert.equal(any.pass, true);
});

test('a circumpolar target is observable for the whole of a dark window', () => {
  // 50° N in late December: astronomical twilight ends about 18:00 UTC at longitude 0, so 20:00–23:00 is dark.
  const time: RequestTime = { ...windows(EVENING('2026-12-20')), minContinuousMin: 180 } as RequestTime;
  const r = checkVisibility([polaris], time, { minAltitudeDeg: 45, darkness: 'astronomical' }, site(50, 0), { now: NOW });
  assert.equal(r.pass, true, r.reason);
  assert.equal(r.reason, 'Polaris is observable for 3 h continuously (needs 3 h).');
  assert.deepEqual(r.windows, [0]);
  assert.equal(r.firstObservableMs, Date.parse('2026-12-20T20:00:00Z'));
});

test('minimum altitude: Polaris from 50° N stays between about 49.3° and 50.7°', () => {
  const r = (minAltitudeDeg: number) => checkVisibility([polaris], windows(['2026-12-20T18:00:00Z', '2026-12-21T06:00:00Z']), { minAltitudeDeg, darkness: 'astronomical' }, site(50, 0), { now: NOW }).pass;
  assert.equal(r(49), true);
  assert.equal(r(51.5), false); // the highest it reaches is 50.74° plus under 0.02° of refraction
  // Airmass 1.5 → altitude asin(1/1.5) = 41.81°.
  assert.ok(Math.abs(requestMinAltitude({ maxAirmass: 1.5, darkness: 'any' }) - 41.81) < 0.01);
  assert.equal(requestMinAltitude({ minAltitudeDeg: 50, maxAirmass: 1.5, darkness: 'any' }), 50);
  assert.equal(requestMinAltitude({ darkness: 'any' }), 0);
});

test('the site horizon raises the minimum altitude at the target azimuth', () => {
  // A flat 55° horizon hides Polaris (~50°) from 50° N; a profile high only in the south doesn't.
  const w = windows(EVENING('2026-12-20'));
  assert.equal(checkVisibility([polaris], w, dark, site(50, 0, { horizonMinAltDeg: 55 }), { now: NOW }).pass, false);
  const southWall = [0, 0, 0, 0, 80, 0, 0, 0]; // N, NE, E, SE, S, SW, W, NW
  assert.equal(checkVisibility([polaris], w, dark, site(50, 0, { horizon: { altitudesDeg: southWall } }), { now: NOW }).pass, true);
  assert.equal(checkVisibility([polaris], w, dark, site(50, 0, { horizon: { altitudesDeg: [60, 0, 0, 0, 0, 0, 0, 0] } }), { now: NOW }).pass, false);
  // Interpolation between compass points: halfway from S (80°) to SW (0°) is 40°.
  assert.equal(siteHorizonAt({ horizon: { altitudesDeg: southWall } }, 202.5), 40);
  assert.equal(siteHorizonAt({ horizonMinAltDeg: 10, horizon: { altitudesDeg: southWall } }, 90), 10);
  assert.equal(siteHorizonAt({}, 123), 0);
});

test('continuous coverage shorter than needed fails with how much there is', () => {
  // Astronomical twilight ends at about 17:58 UTC (50° N, 0° E, 20 December), so the 16:00–20:00 window has
  // dark samples from 18:00 to 20:00: 2 h, and 3 h are needed.
  const time = { ...windows(['2026-12-20T16:00:00Z', '2026-12-20T20:00:00Z']), minContinuousMin: 180 } as RequestTime;
  const r = checkVisibility([polaris], time, dark, site(50, 0), { now: NOW });
  assert.equal(r.pass, false);
  assert.equal(r.reason, 'Polaris is observable for at most 2 h continuously; needs 3 h.');
});

test('several windows: the observable ones are listed', () => {
  const r = checkVisibility([polaris], windows(['2026-12-20T11:00:00Z', '2026-12-20T13:00:00Z'], EVENING('2026-12-21'), EVENING('2026-12-22')), dark, site(50, 0), { now: NOW });
  assert.equal(r.pass, true);
  assert.deepEqual(r.windows, [1, 2]);
  assert.match(r.reason, /observable in 2 of 3 windows\.$/);
});

test('the Moon: separation and illumination limits apply while it is up', () => {
  // Full Moon on 2026-12-24 (about 01:30 UTC). From 40° N, 0° E at midnight it is high in the south.
  const observer = new Observer(40, 0, 0);
  const mid = new Date('2026-12-24T00:00:00Z');
  const moon = Equator(Body.Moon, mid, observer, false, true); // J2000, topocentric
  const moonAlt = (d: Date) => {
    const eq = Equator(Body.Moon, d, observer, true, true); // of date, for Horizon
    return Horizon(d, observer, eq.ra, eq.dec, 'normal').altitude;
  };
  assert.ok(moonAlt(mid) > 40, `the Moon is up (${moonAlt(mid)})`);
  assert.ok(Illumination(Body.Moon, mid).phase_fraction > 0.95);
  const nearMoon: Target = { name: 'Near the Moon', raDeg: moon.ra * 15, decDeg: moon.dec + 3 };
  const w = windows(['2026-12-23T23:30:00Z', '2026-12-24T00:30:00Z']);
  const s = site(40, 0);
  assert.equal(checkVisibility([nearMoon], w, { minAltitudeDeg: 20, darkness: 'astronomical' }, s, { now: NOW }).pass, true);
  const sep = checkVisibility([nearMoon], w, { minAltitudeDeg: 20, darkness: 'astronomical', moonMinSepDeg: 20 }, s, { now: NOW });
  assert.equal(sep.pass, false);
  assert.equal(sep.reason, 'The Moon is too close or too bright whenever the target is up in the dark during the window.');
  // Polaris is ~50° from the Moon: separation is fine, but a bright-Moon limit still fails while the Moon is up...
  assert.equal(checkVisibility([polaris], w, { darkness: 'astronomical', moonMinSepDeg: 20 }, s, { now: NOW }).pass, true);
  assert.equal(checkVisibility([polaris], w, { darkness: 'astronomical', moonMaxIllumPct: 50 }, s, { now: NOW }).pass, false);
  // ...and doesn't apply once the Moon has set: on the night of 17–18 December it is down from 02:00 to 04:00 UTC.
  const late = windows(['2026-12-18T02:00:00Z', '2026-12-18T04:00:00Z']);
  for (const t of ['2026-12-18T02:00:00Z', '2026-12-18T04:00:00Z']) assert.ok(moonAlt(new Date(t)) < 0, `the Moon has set by ${t}`);
  assert.equal(checkVisibility([polaris], late, { darkness: 'astronomical', moonMaxIllumPct: 10 }, s, { now: NOW }).pass, true);
});

test('campaign: every night of a short winter campaign; a long one samples nights and says so', () => {
  const short: RequestTime = { mode: 'campaign', startDate: '2026-12-01', endDate: '2026-12-10', cadence: { kind: 'nightly' }, minNights: 10, minMinutesPerNight: 120 };
  const r = checkVisibility([polaris], short, dark, site(50, 0), { now: NOW });
  assert.equal(r.pass, true, r.reason);
  assert.equal(r.reason, 'Polaris is observable for at least 2 h on 10 of 10 nights; needs 10.');
  const long: RequestTime = { mode: 'campaign', startDate: '2027-01-01', endDate: '2027-06-30', cadence: { kind: 'interval', everyMin: 15 }, minNights: 100 };
  const l = checkVisibility([polaris], long, dark, site(50, 0), { now: NOW });
  // At 50° N the Sun's midnight depth at the June solstice is −(90 − 50 − 23.4) = −16.6°: no astronomical
  // darkness from about late May to mid July, so those nights are lost (147 of 181 counted, scaled from 21).
  assert.equal(l.pass, true, l.reason);
  assert.equal(l.reason, 'Polaris is observable on about 147 of 181 nights (checked 21 nights spread over the campaign); needs 100.');
  assert.equal(VISIBILITY.campaignNightsChecked, 21);
});

test('campaign: a target near the Sun is lost for the season', () => {
  // RA 90°, Dec +23.4° is the Sun's own position at the June solstice.
  const summer: RequestTime = { mode: 'campaign', startDate: '2027-06-10', endDate: '2027-06-30', cadence: { kind: 'nightly' }, minNights: 1 };
  const r = checkVisibility([{ name: 'Behind the Sun', raDeg: 90, decDeg: 23.4 }], summer, { minAltitudeDeg: 10, darkness: 'nautical' }, site(30, 0), { now: NOW });
  assert.equal(r.pass, false);
  assert.equal(r.reason, 'Behind the Sun is only above 10° in daylight or twilight on any night of the campaign.');
});

test('asap: observable within the start period, or not', () => {
  const pub = Date.parse('2026-12-20T12:00:00Z');
  const asap: RequestTime = { mode: 'asap', withinHours: 24, untilUtc: '2026-12-23T00:00:00Z' };
  const r = checkVisibility([polaris], asap, dark, site(50, 0), { now: pub + 3_600_000, publishedAt: pub });
  assert.equal(r.pass, true);
  // Astronomical darkness begins at about 17:58 UTC; samples run every 5 min from 13:00.
  assert.equal(r.reason, 'Polaris is observable from 2026-12-20 18:00 UTC, within the 24 h start period.');
  const never = checkVisibility([deepSouth], asap, dark, site(50, 0), { now: pub, publishedAt: pub });
  assert.equal(never.pass, false);
  assert.equal(never.reason, "Deep south never rises above 20° (or this site's horizon) before the request ends.");
  const over = checkVisibility([polaris], asap, dark, site(50, 0), { now: Date.parse('2026-12-23T01:00:00Z'), publishedAt: pub });
  assert.deepEqual(over, { pass: false, reason: 'The period to start observing has passed.' });
});

test('formatMinutes', () => {
  assert.equal(formatMinutes(45), '45 min');
  assert.equal(formatMinutes(120), '2 h');
  assert.equal(formatMinutes(185), '3 h 5 min');
});

// ------------------------------------------------------------ geometry

const KM_PER_DEG = (EARTH_RADIUS_KM * Math.PI) / 180; // 111.195 km

test('great-circle distances', () => {
  assert.ok(Math.abs(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) - KM_PER_DEG) < 1e-9);
  // Paris (48.8566, 2.3522) to London (51.5074, −0.1278): about 343.5 km on this sphere.
  assert.ok(Math.abs(distanceKm({ lat: 48.8566, lon: 2.3522 }, { lat: 51.5074, lon: -0.1278 }) - 343.5) < 1);
});

test('distance to a path centre line: cross-track inside a segment, end point beyond it', () => {
  const equator = [{ lat: 0, lon: 0 }, { lat: 0, lon: 10 }];
  // Cross-track from the equator is the latitude: 0.3° → 33.36 km.
  assert.ok(Math.abs(distanceToLineKm({ lat: 0.3, lon: 5 }, equator) - 0.3 * KM_PER_DEG) < 1e-6);
  assert.ok(Math.abs(distanceToLineKm({ lat: -1, lon: 5 }, equator) - KM_PER_DEG) < 1e-6);
  // Beyond the east end: distance to (0, 10), 2° away.
  assert.ok(Math.abs(distanceToSegmentKm({ lat: 0, lon: 12 }, equator[0]!, equator[1]!) - 2 * KM_PER_DEG) < 1e-6);
  // A bent line: the nearer segment wins. (0,10) → (10,10) runs north along lon 10; (5, 11) is 1° of longitude
  // at latitude 5 away: asin(sin(1°)·cos(5°)) ≈ 0.99619° → 110.77 km.
  const bent = [...equator, { lat: 10, lon: 10 }];
  assert.ok(Math.abs(distanceToLineKm({ lat: 5, lon: 11 }, bent) - 110.77) < 0.01);
  // One point: plain distance. No points: infinitely far.
  assert.ok(Math.abs(distanceToLineKm({ lat: 1, lon: 0 }, [{ lat: 0, lon: 0 }]) - KM_PER_DEG) < 1e-9);
  assert.equal(distanceToLineKm({ lat: 1, lon: 0 }, []), Infinity);
  // Across the antimeridian: segment (0, 179) → (0, −179); (0.5, 180) is 0.5° off it, not 179° away.
  assert.ok(Math.abs(distanceToLineKm({ lat: 0.5, lon: 180 }, [{ lat: 0, lon: 179 }, { lat: 0, lon: -179 }]) - 0.5 * KM_PER_DEG) < 1e-6);
});

test('region boxes, including across the antimeridian', () => {
  const box = { latMin: -50, latMax: -20, lonMin: 110, lonMax: 160 };
  assert.equal(inRegion({ lat: -33.9, lon: 151.2 }, box), true); // Sydney
  assert.equal(inRegion({ lat: -36.8, lon: 174.8 }, box), false); // Auckland
  const wrap = { latMin: -50, latMax: -20, lonMin: 160, lonMax: -170 };
  assert.equal(inRegion({ lat: -36.8, lon: 174.8 }, wrap), true);
  assert.equal(inRegion({ lat: -36.8, lon: -175 }, wrap), true);
  assert.equal(inRegion({ lat: -36.8, lon: -100 }, wrap), false);
  assert.equal(inRegion({ lat: -20, lon: 110 }, box), true); // edges are inside
});
