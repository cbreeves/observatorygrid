// SPDX-License-Identifier: Apache-2.0
// Request validation (shared/requests/validate.ts) and the science-case templates (shared/requests/templates.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REQUIREMENT_KEYS, SCIENCE_CASES, TEMPLATES, templateDraft, validateRequest, type RequestTime, type ScienceCase } from '../requests/index.ts';

const NOW = Date.parse('2026-12-01T00:00:00Z');

const base = () => ({
  title: '  WASP-12 b transit  ',
  scienceCase: 'exoplanet-transit',
  summary: 'Timing the transit of a hot Jupiter.',
  credit: { kind: 'acknowledgement' },
  delivery: {},
  observersWanted: 3,
  targets: [{ name: 'WASP-12', raDeg: 97.6366, decDeg: 29.6723, magMin: 11.5, magMax: 11.6, band: 'V' }],
  time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-21T01:00:00Z' }], minContinuousMin: 180 },
  constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
  requirements: [{ key: 'timing', value: { minClass: 'pc-ntp', maxMs: 1000 }, strength: 'hard' }],
});

test('a valid request is cleaned: trimmed, defaults applied, instants normalised', () => {
  const r = validateRequest(base(), NOW);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.value.title, 'WASP-12 b transit');
  assert.equal(r.value.priority, 'normal');
  assert.deepEqual(r.value.time, { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00.000Z', endUtc: '2026-12-21T01:00:00.000Z' }], minContinuousMin: 180 });
});

test('every error is reported at once, keyed by path', () => {
  const r = validateRequest({
    ...base(),
    title: 'x'.repeat(121),
    scienceCase: 'astrology',
    summary: '',
    observersWanted: 0,
    targets: [{ name: 'A', raDeg: 360, decDeg: -91 }, { raDeg: '1', decDeg: 0, magMin: 12, magMax: 11 }],
    time: { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-20T20:00:00Z' }, { startUtc: 'tomorrow', endUtc: '2026-12-21T01:00:00+01:00' }] },
    constraints: { minAltitudeDeg: 95, darkness: 'pitch' },
    requirements: [
      { key: 'frameRate', value: { fps: '30' }, strength: 'hard' },
      { key: 'frameRate', value: { fps: 30 }, strength: 'hard' },
      { key: 'availability', value: true, strength: 'hard' },
      { key: 'visibility', value: true, strength: 'preferred' },
      { key: 'occultationPath', value: true, strength: 'hard' },
      { key: 'warp', value: true, strength: 'hard' },
      { key: 'mono', value: false, strength: 'maybe' },
    ],
  }, NOW);
  assert.ok(!r.ok);
  assert.deepEqual(r.errors, {
    title: 'too_long',
    scienceCase: 'invalid',
    summary: 'required',
    observersWanted: 'too_low',
    'targets.0.raDeg': 'too_high',
    'targets.0.decDeg': 'too_low',
    'targets.1.name': 'required',
    'targets.1.raDeg': 'invalid',
    'targets.1.magMax': 'too_low',
    'time.windows.0.endUtc': 'too_low',
    'time.windows.1.startUtc': 'invalid',
    'time.windows.1.endUtc': 'invalid', // only UTC ("Z") instants
    'constraints.minAltitudeDeg': 'too_high',
    'constraints.darkness': 'invalid',
    'requirements.0.value.fps': 'invalid',
    'requirements.1.key': 'duplicate',
    'requirements.2.strength': 'not_allowed', // availability is preferred only
    'requirements.3.strength': 'not_allowed', // visibility is always hard
    'requirements.4.key': 'not_allowed', // no path
    'requirements.5.key': 'invalid',
    'requirements.6.value': 'invalid',
    'requirements.6.strength': 'invalid',
  });
});

test('time modes: windows, campaign and asap limits', () => {
  const t = (time: unknown) => validateRequest({ ...base(), time }, NOW);
  // minContinuousMin longer than every window
  assert.deepEqual(t({ mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-20T22:00:00Z' }], minContinuousMin: 61 }),
    { ok: false, errors: { 'time.minContinuousMin': 'too_high' } });
  assert.deepEqual(t({ mode: 'windows', windows: [] }), { ok: false, errors: { 'time.windows': 'required' } });
  assert.deepEqual(t({ mode: 'windows', windows: [{ startUtc: '2026-12-01T00:00:00Z', endUtc: '2026-12-16T00:00:00Z' }] }),
    { ok: false, errors: { 'time.windows.0.endUtc': 'too_high' } }); // > 14 days
  const campaign: RequestTime = { mode: 'campaign', startDate: '2026-12-01', endDate: '2026-12-10', cadence: { kind: 'interval', everyMin: 15 }, minNights: 5 };
  assert.ok(t(campaign).ok);
  assert.deepEqual(t({ ...campaign, minNights: 11 }), { ok: false, errors: { 'time.minNights': 'too_high' } });
  assert.deepEqual(t({ ...campaign, endDate: '2026-11-30' }), { ok: false, errors: { 'time.endDate': 'too_low' } });
  assert.deepEqual(t({ ...campaign, startDate: '2026-02-30' }), { ok: false, errors: { 'time.startDate': 'invalid' } });
  assert.deepEqual(t({ ...campaign, cadence: { kind: 'interval' } }), { ok: false, errors: { 'time.cadence.everyMin': 'required' } });
  assert.ok(t({ mode: 'asap', withinHours: 24, untilUtc: '2026-12-05T00:00:00Z' }).ok);
  assert.deepEqual(t({ mode: 'asap', withinHours: 0, untilUtc: '2027-03-01T00:00:00Z' }),
    { ok: false, errors: { 'time.withinHours': 'too_low', 'time.untilUtc': 'too_high' } });
  assert.deepEqual(t({ mode: 'sometime' }), { ok: false, errors: { 'time.mode': 'invalid' } });
});

test('location constraints need their requirement, and the reverse', () => {
  const path = { centreLine: [{ lat: 10, lon: 20 }, { lat: 12, lon: 25 }], halfWidthKm: 40, uncertaintyKm: 10 };
  const region = { latMin: -60, latMax: -20, lonMin: 170, lonMax: -170 }; // crosses the antimeridian
  const req = (location: unknown, requirements: unknown[]) => validateRequest({ ...base(), location, requirements }, NOW);
  const ok = req({ path, region }, [{ key: 'occultationPath', value: true, strength: 'hard' }, { key: 'region', value: true, strength: 'preferred' }]);
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepEqual(ok.value.location, { path, region });
  assert.deepEqual(req({ path, region }, []), { ok: false, errors: { 'location.path': 'not_allowed', 'location.region': 'not_allowed' } });
  assert.deepEqual(req({ path: { centreLine: [{ lat: 91, lon: 0 }], halfWidthKm: 0 } }, [{ key: 'occultationPath', value: true, strength: 'hard' }]),
    { ok: false, errors: { 'location.path.centreLine.0.lat': 'too_high', 'location.path.halfWidthKm': 'too_low' } }); // an invalid path is still a path
  assert.deepEqual(req({ region: { latMin: 10, latMax: 10, lonMin: 5, lonMax: 5 } }, [{ key: 'region', value: true, strength: 'hard' }]),
    { ok: false, errors: { 'location.region.latMax': 'too_low', 'location.region.lonMax': 'invalid' } });
});

test('common fields: program, credit, delivery, links and URLs', () => {
  const r = validateRequest({
    ...base(),
    program: { name: 'ExoClock', url: 'https://www.exoclock.space' },
    credit: { kind: 'co-authorship', detail: 'On the resulting paper.' },
    delivery: { externalReport: { kind: 'exoclock' }, formatNotes: 'Calibrated FITS with DATE-OBS, EXPTIME and FILTER.' },
    reportBy: '2027-01-15',
    priority: 'urgent',
    targets: [{ name: 'WASP-12', raDeg: 97.6, decDeg: 29.7, links: [{ label: 'Finder', url: 'https://example.org/finder' }] }],
  }, NOW);
  assert.ok(r.ok, JSON.stringify(r));
  const bad = validateRequest({
    ...base(),
    program: { name: 'P', url: 'http://insecure.example.org' },
    credit: { kind: 'money' },
    delivery: { externalReport: { kind: 'url' } },
    reportBy: '15/01/2027',
    priority: 'whenever',
    targets: [{ name: 'T', raDeg: 1, decDeg: 1, links: [{ label: 'x', url: 'https://user:pw@example.org' }] }],
  }, NOW);
  assert.deepEqual(bad, {
    ok: false,
    errors: {
      'program.url': 'invalid', 'credit.kind': 'invalid', 'delivery.externalReport.url': 'required', reportBy: 'invalid',
      priority: 'invalid', 'targets.0.links.0.url': 'invalid',
    },
  });
});

test('requirement values are checked per key', () => {
  const one = (q: unknown) => validateRequest({ ...base(), requirements: [q] }, NOW);
  assert.ok(one({ key: 'filters', value: { match: 'all-of', kinds: ['johnson-V', 'clear'] }, strength: 'hard' }).ok);
  assert.deepEqual(one({ key: 'filters', value: { match: 'some', kinds: ['V', 'clear', 'clear'] }, strength: 'hard' }),
    { ok: false, errors: { 'requirements.0.value.match': 'invalid', 'requirements.0.value.kinds.0': 'invalid', 'requirements.0.value.kinds.2': 'duplicate' } });
  assert.deepEqual(one({ key: 'imageScale', value: {}, strength: 'hard' }), { ok: false, errors: { 'requirements.0.value.minArcsecPerPx': 'required' } });
  assert.deepEqual(one({ key: 'imageScale', value: { minArcsecPerPx: 3, maxArcsecPerPx: 1 }, strength: 'hard' }), { ok: false, errors: { 'requirements.0.value.maxArcsecPerPx': 'too_low' } });
  assert.deepEqual(one({ key: 'timing', value: { minClass: 'none' }, strength: 'hard' }), { ok: false, errors: { 'requirements.0.value.minClass': 'invalid' } });
  assert.deepEqual(one({ key: 'spectroscopy', value: { minResolvingPower: 1000, minNm: 700, maxNm: 400 }, strength: 'hard' }), { ok: false, errors: { 'requirements.0.value.maxNm': 'too_low' } });
  assert.deepEqual(one({ key: 'skyQuality', value: { bortleMax: 4.5 }, strength: 'hard' }), { ok: false, errors: { 'requirements.0.value.bortleMax': 'invalid' } });
  assert.deepEqual(one({ key: 'fovMin', strength: 'hard' }), { ok: false, errors: { 'requirements.0.value': 'required' } });
  assert.deepEqual(one({ key: 'mono', value: 'yes', strength: 'hard' }), { ok: false, errors: { 'requirements.0.value': 'invalid' } });
});

test('templates: every science case has one, Custom shows none, and their keys are all in the registry', () => {
  assert.deepEqual(Object.keys(TEMPLATES).sort(), [...SCIENCE_CASES].sort());
  assert.deepEqual(TEMPLATES.custom.requirements, []);
  for (const t of Object.values(TEMPLATES)) {
    for (const q of t.requirements) assert.ok(REQUIREMENT_KEYS.includes(q.key) && q.key !== 'visibility', `${t.scienceCase}: ${q.key}`);
    assert.ok(t.help.length > 20);
  }
  assert.equal(TEMPLATES['exoplanet-transit'].time.beforeMin, 30);
  assert.equal(TEMPLATES.occultation.time.afterMin, 2);
  assert.equal(TEMPLATES.transient.time.withinHours, 24);
  assert.equal(TEMPLATES.occultation.observersWanted, 20);
});

test('template defaults validate, in each suggested time mode', () => {
  const times: Record<string, unknown> = {
    windows: { mode: 'windows', windows: [{ startUtc: '2026-12-20T21:00:00Z', endUtc: '2026-12-20T23:00:00Z' }] },
    campaign: { mode: 'campaign', startDate: '2026-12-10', endDate: '2027-01-10', cadence: { kind: 'nightly' }, minNights: 5 },
    asap: { mode: 'asap', withinHours: 24, untilUtc: '2026-12-08T00:00:00Z' },
  };
  for (const sc of SCIENCE_CASES as readonly ScienceCase[]) {
    const t = TEMPLATES[sc];
    for (const mode of [t.time.mode, ...t.time.alternatives]) {
      const draft = templateDraft(sc);
      const r = validateRequest({
        title: t.label, summary: t.help, credit: { kind: 'none' }, delivery: {},
        targets: [{ name: 'T', raDeg: 10, decDeg: 20 }],
        time: times[mode],
        location: sc === 'occultation' ? { path: { centreLine: [{ lat: 40, lon: -3 }, { lat: 42, lon: 2 }], halfWidthKm: 30 } } : undefined,
        ...draft,
      }, NOW);
      assert.ok(r.ok, `${sc}/${mode}: ${JSON.stringify(r)}`);
      assert.deepEqual(r.value.requirements, t.requirements);
    }
  }
  // The draft is a copy: editing it leaves the template alone.
  const d = templateDraft('variable-stars');
  d.requirements.length = 0;
  assert.equal(TEMPLATES['variable-stars'].requirements.length, 6);
});

test('photometry: only a Custom request asks for it, with true; false and null mean no; anything else is invalid (T-104)', () => {
  const custom = { ...base(), scienceCase: 'custom' };
  const yes = validateRequest({ ...custom, photometry: true }, NOW);
  assert.ok(yes.ok, JSON.stringify(yes));
  assert.equal(yes.value.photometry, true);
  for (const off of [false, null, undefined]) {
    const r = validateRequest({ ...custom, photometry: off }, NOW);
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal('photometry' in r.value, false, String(off));
  }
  const notCustom = validateRequest({ ...base(), photometry: true }, NOW);
  assert.ok(!notCustom.ok);
  assert.equal(notCustom.errors.photometry, 'not_allowed');
  for (const bad of ['yes', 1, {}]) {
    const r = validateRequest({ ...custom, photometry: bad }, NOW);
    assert.ok(!r.ok);
    assert.equal(r.errors.photometry, 'invalid');
  }
});
