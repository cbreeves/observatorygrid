// SPDX-License-Identifier: Apache-2.0
// Equipment validation (shared/equipment/validate.ts). Run by `npm --prefix api test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  displayName, validateItem, validateProfile, validateSite, validateTrain,
  type Item, type Site,
} from '../equipment/index.ts';

const optics = { id: 'o1', kind: 'optics', name: 'Refractor', design: 'refractor', apertureMm: 80, focalLengthMm: 480 };
const camera = { id: 'c1', kind: 'camera', name: 'Cam', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 6248, heightPx: 4176 };
const mount = { id: 'm1', kind: 'mount', name: 'Mount', mountType: 'geq', payloadKg: 10 };

function item(raw: Record<string, unknown>): Item {
  const r = validateItem(raw);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}
function errs(raw: unknown) {
  const r = validateItem(raw);
  assert.equal(r.ok, false);
  return r.ok ? {} : r.errors;
}

test('minimal valid item of every kind', () => {
  const kinds: Record<string, unknown>[] = [
    optics, { id: 'k', kind: 'corrector', name: 'x', type: 'reducer', factor: 0.8 }, camera,
    { id: 'f', kind: 'filter', name: 'x', filterKind: 'Ha', size: '2in' },
    { id: 'w', kind: 'filter-wheel', name: 'x', slots: 7, size: '2in' }, mount,
    { id: 'g', kind: 'guider', name: 'x', guiderType: 'oag' }, { id: 'z', kind: 'focuser', name: 'x', motorised: true },
    { id: 't', kind: 'timing-device', name: 'x', deviceType: 'gps-pps-receiver', accuracyMs: 0.1 },
    { id: 's', kind: 'spectrograph', name: 'x', specType: 'slit', resolvingPower: 1000, minNm: 400, maxNm: 700 },
  ];
  assert.equal(kinds.length, 10);
  for (const k of kinds) assert.equal(item(k).kind, k.kind);
});

test('optional fields stay absent: nothing is defaulted', () => {
  const c = item(camera) as unknown as Record<string, unknown>;
  for (const k of ['readNoiseE', 'peakQePct', 'timing', 'shutter', 'video', 'weightKg', 'brand']) assert.equal(k in c, false, k);
});

test('every field error is returned at once', () => {
  const e = errs({ id: 'o1', kind: 'optics', name: '', design: 'x', apertureMm: 5, focalLengthMm: 'long' });
  assert.deepEqual(e, { name: 'required', design: 'invalid', apertureMm: 'too_low', focalLengthMm: 'invalid' });
});

test('kind and id', () => {
  assert.deepEqual(errs({}), { kind: 'required' });
  assert.deepEqual(errs({ kind: 'telescope' }), { kind: 'invalid' });
  assert.deepEqual(errs(null), { kind: 'required' });
  assert.equal(errs({ ...optics, id: undefined }).id, 'required');
  assert.equal(errs({ ...optics, id: 'a/b' }).id, 'invalid');
});

test('bounds of every numeric field (inside passes, outside fails)', () => {
  const cases: [Record<string, unknown>, string, number, number][] = [
    [optics, 'apertureMm', 10, 2000], [optics, 'focalLengthMm', 10, 20000], [optics, 'obstructionPct', 0, 60],
    [optics, 'weightKg', 0, 500],
    [{ id: 'k', kind: 'corrector', name: 'x', type: 'reducer', factor: 1 }, 'factor', 0.3, 5],
    [{ id: 'k', kind: 'corrector', name: 'x', type: 'reducer', factor: 1 }, 'backFocusMm', 0, 500],
    [camera, 'pixelUm', 1, 30], [camera, 'widthPx', 100, 20000], [camera, 'heightPx', 100, 20000], [camera, 'cooled', 0, 70],
    [camera, 'bitDepth', 8, 32], [camera, 'readNoiseE', 0, 100], [camera, 'fullWellE', 100, 5_000_000], [camera, 'peakQePct', 1, 100],
    [camera, 'minExposureS', 0.000001, 3600], [camera, 'maxFps', 0.1, 10000], [camera, 'maxFpsRoi', 0.1, 100000],
    [camera, 'timingAccuracyMs', 0.001, 60000],
    [{ id: 'f', kind: 'filter', name: 'x', filterKind: 'Ha', size: '2in' }, 'centreNm', 100, 3000],
    [{ id: 'f', kind: 'filter', name: 'x', filterKind: 'Ha', size: '2in' }, 'bandwidthNm', 0.5, 1000],
    [{ id: 'w', kind: 'filter-wheel', name: 'x', slots: 7, size: '2in' }, 'slots', 1, 12],
    [mount, 'payloadKg', 0.1, 500], [mount, 'guidedRmsArcsec', 0.01, 20],
    [{ id: 'g', kind: 'guider', name: 'x', guiderType: 'oag' }, 'apertureMm', 10, 2000],
    [{ id: 'g', kind: 'guider', name: 'x', guiderType: 'oag' }, 'focalLengthMm', 10, 20000],
    [{ id: 't', kind: 'timing-device', name: 'x', deviceType: 'ntp-server', accuracyMs: 5 }, 'accuracyMs', 0.001, 60000],
    [{ id: 's', kind: 'spectrograph', name: 'x', specType: 'slit', resolvingPower: 1000, minNm: 400, maxNm: 700 }, 'resolvingPower', 10, 1_000_000],
    [{ id: 's', kind: 'spectrograph', name: 'x', specType: 'slit', resolvingPower: 1000, minNm: 400, maxNm: 700 }, 'linesPerMm', 10, 5000],
  ];
  for (const [base, key, min, max] of cases) {
    assert.ok(validateItem({ ...base, [key]: min }).ok, `${key} at min`);
    assert.ok(validateItem({ ...base, [key]: max }).ok, `${key} at max`);
    assert.equal(errs({ ...base, [key]: Number.isInteger(min) ? min - 1 : min - min / 10 })[key], 'too_low', `${key} below`);
    assert.equal(errs({ ...base, [key]: Math.ceil(max * 1.01) + 1 })[key], 'too_high', `${key} above`);
    assert.equal(errs({ ...base, [key]: Number.NaN })[key], 'invalid', `${key} NaN`);
    assert.equal(errs({ ...base, [key]: '5' })[key], 'invalid', `${key} string`);
  }
  // spectrograph minNm / maxNm bounds
  const spec = { id: 's', kind: 'spectrograph', name: 'x', specType: 'slit', resolvingPower: 1000, minNm: 400, maxNm: 700 };
  assert.equal(errs({ ...spec, minNm: 99 }).minNm, 'too_low');
  assert.equal(errs({ ...spec, maxNm: 3001 }).maxNm, 'too_high');
  assert.equal(errs({ ...spec, maxNm: 400 }).maxNm, 'too_low'); // max must exceed min
  // integers
  assert.equal(errs({ ...camera, widthPx: 100.5 }).widthPx, 'invalid');
  assert.equal(errs({ id: 'w', kind: 'filter-wheel', name: 'x', slots: 2.5, size: '2in' }).slots, 'invalid');
});

test('text lengths and identity fields', () => {
  assert.equal(errs({ ...optics, name: 'x'.repeat(81) }).name, 'too_long');
  assert.equal(errs({ ...optics, brand: 'x'.repeat(61) }).brand, 'too_long');
  assert.equal(errs({ ...optics, model: 'x'.repeat(81) }).model, 'too_long');
  assert.equal(errs({ ...optics, hwRevision: 'x'.repeat(41) }).hwRevision, 'too_long');
  assert.equal(errs({ ...optics, notes: 'x'.repeat(501) }).notes, 'too_long');
  assert.equal(errs({ ...optics, name: 'a\u0000b' }).name, 'invalid');
  const i = item({ ...optics, name: '  Scope ', brand: ' ', model: ' M1 ', notes: 'a\nb' });
  assert.equal(i.name, 'Scope');
  assert.equal(i.brand, undefined);
  assert.equal(i.model, 'M1');
  assert.equal(i.notes, 'a\nb');
});

test('OSC needs a Bayer pattern; mono drops it', () => {
  assert.equal(errs({ ...camera, colour: 'osc' }).bayer, 'required');
  assert.equal(errs({ ...camera, colour: 'osc', bayer: 'XXXX' }).bayer, 'invalid');
  assert.ok(validateItem({ ...camera, colour: 'osc', bayer: 'RGGB' }).ok);
  assert.equal((item({ ...camera, bayer: 'RGGB' }) as { bayer?: string }).bayer, undefined);
});

test('displayName', () => {
  assert.equal(displayName({ name: 'Scope', brand: 'Acme', model: 'AP80', hwRevision: '2' }), 'Scope, Acme AP80 (rev 2)');
  assert.equal(displayName({ name: 'Scope', brand: 'Acme' }), 'Scope, Acme');
  assert.equal(displayName({ name: 'Scope', model: 'AP80' }), 'Scope, AP80');
  assert.equal(displayName({ name: 'Scope', hwRevision: 'B' }), 'Scope (rev B)');
  assert.equal(displayName({ name: 'Scope' }), 'Scope');
});

// ------------------------------------------------------------ trains

const wheel = item({ id: 'w1', kind: 'filter-wheel', name: 'Wheel', slots: 3, size: '2in' });
const fR = item({ id: 'fR', kind: 'filter', name: 'R', filterKind: 'R', size: '2in' });
const fG = item({ id: 'fG', kind: 'filter', name: 'G', filterKind: 'G', size: '1.25in' });
const guider = item({ id: 'g1', kind: 'guider', name: 'Guider', guiderType: 'guide-scope' });
const guideCam = item({ id: 'c2', kind: 'camera', name: 'Guide cam', cameraKind: 'planetary', colour: 'mono', pixelUm: 3, widthPx: 1280, heightPx: 960 });
const site: Site = { id: 's1', name: 'Home', location: { latitude: 10, longitude: 20 }, timeZone: 'UTC' };
const all: Item[] = [item(mount), item(optics), item(camera), wheel, fR, fG, guider, guideCam];
const train = { id: 't1', name: 'Main', mountId: 'm1', opticsId: 'o1', cameraId: 'c1' };
const terrs = (t: unknown, items: Item[] = all) => {
  const r = validateTrain(t, items, [site]);
  assert.equal(r.ok, false);
  return r.ok ? {} : r.errors;
};

test('a minimal train and a full train validate', () => {
  assert.ok(validateTrain(train, all, [site]).ok);
  const full = { ...train, wheelId: 'w1', wheelSlots: { '1': 'fR' }, guiderId: 'g1', guideCameraId: 'c2', siteId: 's1', unattended: true };
  const r = validateTrain(full, all, [site]);
  assert.ok(r.ok);
});

test('train: required slots, missing items, wrong kinds', () => {
  assert.deepEqual(terrs({ id: 't1', name: 'x' }), { mountId: 'required', opticsId: 'required', cameraId: 'required' });
  assert.deepEqual(terrs({ ...train, mountId: 'nope' }), { mountId: 'missing_item' });
  assert.deepEqual(terrs({ ...train, mountId: 'o1', opticsId: 'm1' }), { mountId: 'wrong_kind', opticsId: 'wrong_kind' });
  assert.equal(terrs({ ...train, correctorId: 'c1' }).correctorId, 'wrong_kind');
  assert.equal(terrs({ ...train, focuserId: 'c1' }).focuserId, 'wrong_kind');
  assert.equal(terrs({ ...train, timingId: 'c1' }).timingId, 'wrong_kind');
  assert.equal(terrs({ ...train, spectrographId: 'c1' }).spectrographId, 'wrong_kind');
  assert.equal(terrs({ ...train, siteId: 'zzz' }).siteId, 'missing_item');
});

test('train: guider needs a guide camera and vice versa; not the imaging camera', () => {
  assert.equal(terrs({ ...train, guiderId: 'g1' }).guideCameraId, 'required');
  assert.equal(terrs({ ...train, guideCameraId: 'c2' }).guiderId, 'required');
  assert.equal(terrs({ ...train, guiderId: 'g1', guideCameraId: 'c1' }).guideCameraId, 'duplicate');
  assert.equal(terrs({ ...train, guiderId: 'c2', guideCameraId: 'c2' }).guiderId, 'wrong_kind');
});

test('train: wheel slots and filter sizes', () => {
  const w = { ...train, wheelId: 'w1' };
  assert.ok(validateTrain({ ...w, wheelSlots: { '1': 'fR', '3': 'fR' } }, all, [site]).ok); // same filter in two slots is fine
  assert.equal(terrs({ ...w, wheelSlots: { '1': 'fG' } })['wheelSlots.1'], 'size_mismatch');
  assert.equal(terrs({ ...w, wheelSlots: { '4': 'fR' } })['wheelSlots.4'], 'invalid'); // the wheel has 3 slots
  assert.equal(terrs({ ...w, wheelSlots: { '0': 'fR' } })['wheelSlots.0'], 'invalid');
  assert.equal(terrs({ ...w, wheelSlots: { '1': 'fR', '2': 'fR', '3': 'fR', '4': 'fR' } }).wheelSlots, 'too_many');
  assert.equal(terrs({ ...w, wheelSlots: { '1': 'zzz' } })['wheelSlots.1'], 'missing_item');
  assert.equal(terrs({ ...w, wheelSlots: { '1': 'w1' } })['wheelSlots.1'], 'wrong_kind');
  assert.equal(terrs({ ...train, wheelId: 'fR' }).wheelId, 'wrong_kind');
  assert.equal(terrs({ ...train, wheelSlots: { '1': 'fR' } }).wheelId, 'required');
  assert.equal(terrs({ ...w, filterId: 'fR' }).filterId, 'invalid'); // wheel or fixed filter, not both
  assert.ok(validateTrain({ ...train, filterId: 'fG' }, all, [site]).ok); // a fixed filter has no wheel to match
  assert.equal(terrs({ ...train, filterId: 'w1' }).filterId, 'wrong_kind');
});

// ------------------------------------------------------------ sites and profile

const siteIn = { id: 's1', name: 'Home', location: { latitude: 51.5, longitude: -0.1 }, timeZone: 'Europe/London' };
const serrs = (s: unknown) => {
  const r = validateSite(s);
  assert.equal(r.ok, false);
  return r.ok ? {} : r.errors;
};

test('site: valid, normalised, and optional fields stay absent', () => {
  const r = validateSite({ ...siteIn, mpcCode: ' j95 ', bortle: 4, sqm: 21.1, seeingArcsec: 2.5, horizonMinAltDeg: 15, elevationM: 40, permanent: true });
  assert.ok(r.ok);
  assert.equal(r.ok && r.value.mpcCode, 'J95');
  const bare = validateSite(siteIn);
  assert.ok(bare.ok);
  assert.deepEqual(Object.keys(bare.ok ? bare.value : {}).sort(), ['id', 'location', 'name', 'timeZone']);
});

test('site: errors and bounds', () => {
  assert.deepEqual(serrs({ id: 's1' }), { name: 'required', location: 'required', timeZone: 'required' });
  assert.deepEqual(serrs({ ...siteIn, location: { latitude: 91, longitude: -181 } }), { 'location.latitude': 'too_high', 'location.longitude': 'too_low' });
  assert.deepEqual(serrs({ ...siteIn, location: {} }), { 'location.latitude': 'required', 'location.longitude': 'required' });
  assert.equal(serrs({ ...siteIn, timeZone: 'Mars/Olympus' }).timeZone, 'invalid');
  assert.equal(serrs({ ...siteIn, mpcCode: 'AB' }).mpcCode, 'invalid');
  assert.equal(serrs({ ...siteIn, bortle: 10 }).bortle, 'too_high');
  assert.equal(serrs({ ...siteIn, bortle: 0 }).bortle, 'too_low');
  assert.equal(serrs({ ...siteIn, bortle: 4.5 }).bortle, 'invalid');
  assert.equal(serrs({ ...siteIn, sqm: 15.9 }).sqm, 'too_low');
  assert.equal(serrs({ ...siteIn, sqm: 22.6 }).sqm, 'too_high');
  assert.equal(serrs({ ...siteIn, seeingArcsec: 0.2 }).seeingArcsec, 'too_low');
  assert.equal(serrs({ ...siteIn, horizonMinAltDeg: 61 }).horizonMinAltDeg, 'too_high');
  assert.equal(serrs({ ...siteIn, horizonMinAltDeg: -1 }).horizonMinAltDeg, 'too_low');
  assert.equal(serrs({ ...siteIn, elevationM: 9001 }).elevationM, 'too_high');
  assert.equal(serrs({ ...siteIn, horizon: { altitudesDeg: [1, 2, 3] } }).horizon, 'invalid');
  assert.ok(validateSite({ ...siteIn, horizon: { altitudesDeg: new Array(8).fill(10) } }).ok);
  assert.ok(validateSite({ ...siteIn, horizon: { altitudesDeg: new Array(16).fill(10) } }).ok);
  assert.equal(serrs({ ...siteIn, horizon: { altitudesDeg: new Array(8).fill(91) } }).horizon, 'too_high');
});

test('profile', () => {
  assert.ok(validateProfile({}).ok);
  const r = validateProfile({
    aavsoCode: 'abc', programs: ['aavso', 'iota'], travelKm: 150,
    availability: { weekdays: [6, 5], blackouts: [{ start: '2027-01-01', end: '2027-01-10' }] }, notifications: { email: true },
  });
  assert.ok(r.ok);
  assert.equal(r.ok && r.value.aavsoCode, 'ABC');
  assert.deepEqual(r.ok && r.value.availability?.weekdays, [5, 6]);
  const bad = validateProfile({
    aavsoCode: 'a b', programs: ['nasa'], travelKm: -1, availability: { weekdays: [7], blackouts: [{ start: '2027-02-30', end: '2027-03-01' }] },
  });
  assert.deepEqual(bad.ok ? {} : bad.errors, {
    travelKm: 'too_low', aavsoCode: 'invalid', programs: 'invalid', 'availability.weekdays': 'invalid', 'availability.blackouts': 'invalid',
  });
  assert.equal((validateProfile({ travelKm: 20001 }) as { errors: Record<string, string> }).errors.travelKm, 'too_high');
  assert.equal((validateProfile({ programs: ['mpc', 'mpc'] }) as { errors: Record<string, string> }).errors.programs, 'duplicate');
  const reversed = validateProfile({ availability: { weekdays: [], blackouts: [{ start: '2027-03-02', end: '2027-03-01' }] } });
  assert.equal(reversed.ok, false);
});
