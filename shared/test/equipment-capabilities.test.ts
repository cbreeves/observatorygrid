// SPDX-License-Identifier: Apache-2.0
// Capability summary (shared/equipment/capabilities.ts), with worked examples checked by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BORTLE_TO_SQM, computeCapabilities, estimateLimitingMagnitude, skyBrightnessSqm, validateItem, validateTrain,
  type Item, type Site, type Train,
} from '../equipment/index.ts';

function mk(raw: Record<string, unknown>): Item {
  const r = validateItem(raw);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
}
const base = {
  mount: { id: 'm', kind: 'mount', name: 'Mount', mountType: 'geq', payloadKg: 10 },
  optics: { id: 'o', kind: 'optics', name: 'Refractor', design: 'refractor', apertureMm: 80, focalLengthMm: 480 },
  reducer: { id: 'r', kind: 'corrector', name: 'Reducer', type: 'reducer', factor: 0.8 },
  camera: { id: 'c', kind: 'camera', name: 'Cam', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 6248, heightPx: 4176 },
};
const items = (...extra: Record<string, unknown>[]) => [base.mount, base.optics, base.reducer, base.camera, ...extra].map(mk);
const train: Train = { id: 't', name: 'T', mountId: 'm', opticsId: 'o', correctorId: 'r', cameraId: 'c' };
const seeing3: Site = { id: 's', name: 'Home', location: { latitude: 0, longitude: 0 }, timeZone: 'UTC', seeingArcsec: 3 };

test('worked example: 80 mm f/6 refractor, 0.8x reducer, 3.76 um 6248x4176 camera, seeing 3"', () => {
  const s = computeCapabilities(train, items(), seeing3);
  // EFL = 480 x 0.8 = 384 mm; f/ = 384 / 80 = 4.8
  assert.equal(s.effectiveFocalLengthMm, 384);
  assert.equal(s.focalRatio, 4.8);
  // scale = 206.265 x 3.76 / 384 = 775.5564 / 384 = 2.01969 "/px
  assert.equal(s.imageScaleArcsecPerPx, 2.02);
  // sensor = 6248 x 3.76 / 1000 = 23.492 mm; 4176 x 3.76 / 1000 = 15.702 mm
  assert.deepEqual(s.sensorMm, { width: 23.492, height: 15.702 });
  // FOV = 3437.75 x 23.4925 / 384 = 210.3'; 3437.75 x 15.7018 / 384 = 140.6'
  // (the ticket's "about 211 x 141" is a rounded hand figure; the formula gives 210.3 x 140.6)
  assert.deepEqual(s.fovArcmin, { width: 210.3, height: 140.6 });
  // Dawes = 116 / 80 = 1.45"
  assert.equal(s.dawesArcsec, 1.45);
  // pixels per FWHM = 3 / 2.01969 = 1.485 -> 1.49, below 2: undersampled
  assert.deepEqual(s.sampling, { state: 'under', pixelsPerFwhm: 1.49 });
  assert.equal(s.colour, 'mono');
  assert.deepEqual(s.filters, []);
});

test('no corrector: factor 1; Barlow x2 doubles the focal length', () => {
  const noCorr = computeCapabilities({ ...train, correctorId: undefined }, items(), seeing3);
  // 480 mm, f/6, scale = 775.5564 / 480 = 1.6157
  assert.equal(noCorr.effectiveFocalLengthMm, 480);
  assert.equal(noCorr.focalRatio, 6);
  assert.equal(noCorr.imageScaleArcsecPerPx, 1.616);
  const barlow = { id: 'b', kind: 'corrector', name: 'Barlow', type: 'barlow', factor: 2 };
  const b = computeCapabilities({ ...train, correctorId: 'b' }, items(barlow), seeing3);
  // 960 mm, f/12, scale 0.8078, 3 / 0.8078 = 3.71 px per FWHM -> over
  assert.equal(b.effectiveFocalLengthMm, 960);
  assert.equal(b.focalRatio, 12);
  assert.equal(b.imageScaleArcsecPerPx, 0.808);
  assert.deepEqual(b.sampling, { state: 'over', pixelsPerFwhm: 3.71 });
});

test('sampling classes and boundaries; unknown without a site or seeing', () => {
  const cams = (px: number) => [base.mount, base.optics, { ...base.camera, pixelUm: px }].map(mk);
  const t: Train = { ...train, correctorId: undefined };
  // 480 mm: scale = 206.265 x px / 480. pixel 3 um -> scale 1.289"/px; the seeing values below are chosen as ppf x scale
  const at = (seeing: number, px: number) => computeCapabilities(t, cams(px), { ...seeing3, seeingArcsec: seeing }).sampling.state;
  assert.equal(at(1.9 * 206.265 * 3 / 480, 3), 'under'); // ppf = 1.9
  assert.equal(at(2 * 206.265 * 3 / 480, 3), 'good'); // ppf = 2.0 exactly: good
  assert.equal(at(3.5 * 206.265 * 3 / 480, 3), 'good'); // ppf = 3.5 exactly: good
  assert.equal(at(3.6 * 206.265 * 3 / 480, 3), 'over');
  assert.deepEqual(computeCapabilities(t, cams(3)).sampling, { state: 'unknown', pixelsPerFwhm: 'unknown' });
  const { seeingArcsec: _s, ...noSeeing } = seeing3;
  assert.equal(computeCapabilities(t, cams(3), noSeeing).sampling.state, 'unknown');
});

test('OSC camera adds the sampling note', () => {
  const osc = { ...base.camera, colour: 'osc', bayer: 'RGGB' };
  const s = computeCapabilities(train, [base.mount, base.optics, base.reducer, osc].map(mk), seeing3);
  assert.equal(s.colour, 'osc');
  assert.equal(s.sampling.state, 'under');
  assert.equal(s.sampling.note, 'colour sensor: effective sampling is about half');
  assert.equal(computeCapabilities(train, items(), seeing3).sampling.note, undefined);
});

test('filters: wheel slots, fixed filter, none', () => {
  const wheel = { id: 'w', kind: 'filter-wheel', name: 'W', slots: 5, size: '2in' };
  const f = (id: string, filterKind: string) => ({ id, kind: 'filter', name: id, filterKind, size: '2in' });
  const its = items(wheel, f('fa', 'R'), f('fb', 'johnson-V'), f('fc', 'R'), f('fd', 'Ha'));
  const withWheel = computeCapabilities({ ...train, wheelId: 'w', wheelSlots: { '4': 'fd', '1': 'fa', '2': 'fb', '3': 'fc' } }, its, seeing3);
  assert.deepEqual(withWheel.filters, ['R', 'johnson-V', 'Ha']); // slot order, no repeats
  assert.deepEqual(computeCapabilities({ ...train, filterId: 'fd' }, its, seeing3).filters, ['Ha']);
  assert.deepEqual(computeCapabilities({ ...train, wheelId: 'w' }, its, seeing3).filters, []); // empty wheel
  const r = validateTrain({ ...train, wheelId: 'w', wheelSlots: { '1': 'fa' } }, its, []);
  assert.ok(r.ok);
});

test('payload: every band, and unknown when any weight is missing', () => {
  const w = (kg: Record<string, number | undefined>) => {
    const it = [
      { ...base.mount, weightKg: 99 }, // the mount's own weight is ignored
      { ...base.optics, weightKg: kg.o }, { ...base.reducer, weightKg: kg.r }, { ...base.camera, weightKg: kg.c },
    ].map(mk);
    return computeCapabilities(train, it, seeing3).payload;
  };
  // mount payload 10 kg: ok <= 7, caution <= 10, over > 10
  assert.deepEqual(w({ o: 4, r: 0.5, c: 0.5 }), { state: 'ok', totalKg: 5, mountPayloadKg: 10 });
  assert.equal(w({ o: 5, r: 1, c: 1 }).state, 'ok'); // exactly 70%
  assert.equal(w({ o: 5, r: 1, c: 1.1 }).state, 'caution'); // 71%
  assert.equal(w({ o: 8, r: 1, c: 1 }).state, 'caution'); // exactly 100%
  assert.deepEqual(w({ o: 8, r: 1, c: 1.5 }), { state: 'over', totalKg: 10.5, mountPayloadKg: 10 });
  assert.deepEqual(w({ o: 5, r: undefined, c: 1 }), { state: 'unknown', totalKg: 'unknown', mountPayloadKg: 10 });
});

test('payload counts wheel, its filters, guiding gear once each', () => {
  const wheel = { id: 'w', kind: 'filter-wheel', name: 'W', slots: 3, size: '2in', weightKg: 1 };
  const flt = { id: 'a', kind: 'filter', name: 'a', filterKind: 'R', size: '2in', weightKg: 0.1 };
  const gd = { id: 'g', kind: 'guider', name: 'g', guiderType: 'oag', weightKg: 0.2 };
  const gc = { ...base.camera, id: 'c2', weightKg: 0.3 };
  const it = [{ ...base.mount }, { ...base.optics, weightKg: 1 }, { ...base.camera, weightKg: 1 }, wheel, flt, gd, gc].map(mk);
  const t: Train = { id: 't', name: 'T', mountId: 'm', opticsId: 'o', cameraId: 'c', wheelId: 'w', wheelSlots: { '1': 'a', '2': 'a' }, guiderId: 'g', guideCameraId: 'c2' };
  // 1 + 1 + 1 (wheel) + 0.1 (filter once) + 0.2 + 0.3 = 3.6
  assert.deepEqual(computeCapabilities(t, it, seeing3).payload, { state: 'ok', totalKg: 3.6, mountPayloadKg: 10 });
});

test('automation: known, unknown and absent', () => {
  const none = computeCapabilities(train, items(), seeing3).automation;
  assert.deepEqual(none, { autofocus: false, rotator: false, guided: false, goto: 'unknown', nonSidereal: 'unknown', unattended: 'unknown', portable: 'unknown' });
  const m = { ...base.mount, goto: true, nonSidereal: false, portable: true };
  const foc = { id: 'f', kind: 'focuser', name: 'F', motorised: true };
  const gd = { id: 'g', kind: 'guider', name: 'G', guiderType: 'oag' };
  const gc = { ...base.camera, id: 'c2' };
  const it = [m, base.optics, base.reducer, base.camera, foc, gd, gc].map(mk);
  const t: Train = { ...train, focuserId: 'f', guiderId: 'g', guideCameraId: 'c2', unattended: true };
  assert.deepEqual(computeCapabilities(t, it, seeing3).automation, {
    autofocus: true, rotator: 'unknown', guided: true, goto: true, nonSidereal: false, unattended: true, portable: true,
  });
  const rot = [m, base.optics, base.reducer, base.camera, { ...foc, rotator: true }].map(mk);
  assert.equal(computeCapabilities({ ...train, focuserId: 'f' }, rot, seeing3).automation.rotator, true);
});

test('timing: timing device vs GPS camera vs missing', () => {
  const dev = (deviceType: string, accuracyMs: number) => ({ id: 'd', kind: 'timing-device', name: 'D', deviceType, accuracyMs });
  const cam = (extra: Record<string, unknown>) => ({ ...base.camera, ...extra });
  const t = (c: Record<string, unknown>, d?: Record<string, unknown>) =>
    computeCapabilities(d ? { ...train, timingId: 'd' } : train, [base.mount, base.optics, base.reducer, cam(c), ...(d ? [d] : [])].map(mk), seeing3).timing;
  // not entered -> unknown (also with a device: the camera may be the better source)
  assert.deepEqual(t({}), { class: 'unknown', accuracyMs: 'unknown', source: 'unknown' });
  assert.deepEqual(t({}, dev('gps-pps-receiver', 0.1)), { class: 'unknown', accuracyMs: 'unknown', source: 'unknown' });
  // camera says none, no device
  assert.deepEqual(t({ timing: 'none' }), { class: 'none', accuracyMs: 'unknown', source: 'none' });
  // PC clock only, accuracy not entered
  assert.deepEqual(t({ timing: 'pc-ntp' }), { class: 'pc-ntp', accuracyMs: 'unknown', source: 'camera' });
  // GPS camera is its own source
  assert.deepEqual(t({ timing: 'gps-frames', timingAccuracyMs: 1 }), { class: 'gps-frames', accuracyMs: 1, source: 'camera' });
  // a GPS-PPS device beats a PC-NTP camera
  assert.deepEqual(t({ timing: 'pc-ntp', timingAccuracyMs: 500 }, dev('gps-pps-receiver', 0.5)), { class: 'pc-gps-pps', accuracyMs: 0.5, source: 'timing-device' });
  // a GPS camera beats a GPS-PPS device (higher class)
  assert.deepEqual(t({ timing: 'gps-frames', timingAccuracyMs: 1 }, dev('gps-pps-receiver', 0.1)), { class: 'gps-frames', accuracyMs: 1, source: 'camera' });
  // same class: smaller accuracy wins
  assert.deepEqual(t({ timing: 'pc-ntp', timingAccuracyMs: 300 }, dev('ntp-server', 50)), { class: 'pc-ntp', accuracyMs: 50, source: 'timing-device' });
  assert.deepEqual(t({ timing: 'pc-ntp', timingAccuracyMs: 30 }, dev('ntp-server', 50)), { class: 'pc-ntp', accuracyMs: 30, source: 'camera' });
  // a video time inserter counts as GPS-derived time
  assert.equal(t({ timing: 'none' }, dev('video-time-inserter', 0.02)).class, 'pc-gps-pps');
});

test('speed: entered values and unknown', () => {
  assert.deepEqual(computeCapabilities(train, items(), seeing3).speed, {
    minExposureS: 'unknown', maxFps: 'unknown', maxFpsRoi: 'unknown', shutter: 'unknown', video: 'unknown',
  });
  const cam = { ...base.camera, minExposureS: 0.00005, maxFps: 60, maxFpsRoi: 400, shutter: 'global', video: false };
  const s = computeCapabilities(train, [base.mount, base.optics, base.reducer, cam].map(mk), seeing3).speed;
  assert.deepEqual(s, { minExposureS: 0.00005, maxFps: 60, maxFpsRoi: 400, shutter: 'global', video: false });
});

test('spectroscopy: none without a spectrograph', () => {
  assert.equal(computeCapabilities(train, items(), seeing3).spectroscopy, 'none');
  const sp = { id: 'sp', kind: 'spectrograph', name: 'S', specType: 'slit', resolvingPower: 1000, minNm: 380, maxNm: 750 };
  assert.deepEqual(computeCapabilities({ ...train, spectrographId: 'sp' }, items(sp), seeing3).spectroscopy, {
    specType: 'slit', resolvingPower: 1000, minNm: 380, maxNm: 750,
  });
});

test('brand, model and revision never reach the summary', () => {
  const cam = { ...base.camera, brand: 'SecretBrand', model: 'SecretModel', hwRevision: 'SecretRev' };
  const s = JSON.stringify(computeCapabilities(train, [base.mount, base.optics, base.reducer, cam].map(mk), seeing3));
  assert.ok(!/Secret/.test(s));
});

test('wrong references throw (validate the train first)', () => {
  assert.throws(() => computeCapabilities({ ...train, mountId: 'o' }, items(), seeing3));
  assert.throws(() => computeCapabilities({ ...train, cameraId: 'zzz' }, items(), seeing3));
});

// ------------------------------------------------------------ limiting magnitude

test('Bortle to SQM table', () => {
  for (let b = 1; b <= 9; b++) assert.ok(BORTLE_TO_SQM[b] !== undefined);
  for (let b = 1; b < 9; b++) assert.ok(BORTLE_TO_SQM[b]! > BORTLE_TO_SQM[b + 1]!, 'darker classes are brighter in mag/arcsec2');
  assert.equal(skyBrightnessSqm({ sqm: 21.3, bortle: 7 }), 21.3); // SQM wins
  assert.equal(skyBrightnessSqm({ bortle: 4 }), 21.1);
  assert.equal(skyBrightnessSqm({}), 'unknown');
  assert.equal(skyBrightnessSqm(undefined), 'unknown');
});

test('limiting magnitude: worked example', () => {
  // 80 mm, no obstruction, scale 2.0197"/px, QE 80%, read noise 3.5 e-, SQM 21.0, seeing 3", 60 s, SNR 10.
  //   A = pi x 4^2 = 50.27 cm2
  //   k = 8.9e5 x 50.27 x 60 x 0.8 (QE) x 0.8 (optics) = 1.718e9
  //   sky/pixel = k x 10^(-8.4) x 2.0197^2 = 1.718e9 x 3.981e-9 x 4.079 = 27.9 e-
  //   n = pi x (1.5 x 3 / 2.0197)^2 = pi x 4.964 = 15.6 px
  //   noise = 15.6 x (27.9 + 3.5^2) = 15.6 x 40.15 = 626
  //   S = 50 + sqrt(2500 + 100 x 626) = 50 + 255.2 = 305.2 e-
  //   m = -2.5 log10(305.2 / (1.718e9 x 0.8)) = -2.5 log10(2.221e-7) = 16.63 -> 16.6
  const input = { apertureMm: 80, imageScaleArcsecPerPx: 2.0197, peakQePct: 80, readNoiseE: 3.5, skySqm: 21.0, seeingArcsec: 3 };
  assert.deepEqual(estimateLimitingMagnitude(input), { value: 16.6, estimate: true, snr: 10, exposureS: 60 });
  // an obstruction of 30% (diameter) removes 9% of the area: 0.04 mag fainter
  const obstructed = estimateLimitingMagnitude({ ...input, obstructionPct: 30 });
  assert.ok(obstructed.value !== 'unknown' && obstructed.value < 16.6 + 0.01 && obstructed.value >= 16.5);
  // a brighter sky and larger aperture move it the right way
  const bright = estimateLimitingMagnitude({ ...input, skySqm: 18.5 });
  assert.ok(bright.value !== 'unknown' && bright.value < 16.6);
  const big = estimateLimitingMagnitude({ ...input, apertureMm: 200 });
  assert.ok(big.value !== 'unknown' && big.value > 17.5);
});

test('limiting magnitude in a summary: from a Bortle site, and unknown when inputs are missing', () => {
  const cam = { ...base.camera, peakQePct: 80, readNoiseE: 3.5 };
  const full = [base.mount, base.optics, base.reducer, cam].map(mk);
  const sqm: Site = { ...seeing3, sqm: 21.0 };
  const viaSqm = computeCapabilities(train, full, sqm).limitingMagnitude;
  assert.equal(viaSqm.value, 16.6);
  // the same sky given as Bortle 4 (SQM 21.1 in the table) is 0.1 mag different at most
  const viaBortle = computeCapabilities(train, full, { ...seeing3, bortle: 4 }).limitingMagnitude;
  assert.ok(typeof viaBortle.value === 'number' && Math.abs(viaBortle.value - 16.6) <= 0.1);

  const lm = (it: Item[], s?: Site) => computeCapabilities(train, it, s).limitingMagnitude;
  assert.deepEqual(lm(items(), sqm), { value: 'unknown', estimate: true, missing: ['peakQePct', 'readNoiseE'] });
  assert.deepEqual(lm([base.mount, base.optics, base.reducer, { ...base.camera, readNoiseE: 3.5 }].map(mk), sqm), { value: 'unknown', estimate: true, missing: ['peakQePct'] });
  assert.deepEqual(lm([base.mount, base.optics, base.reducer, { ...base.camera, peakQePct: 80 }].map(mk), sqm), { value: 'unknown', estimate: true, missing: ['readNoiseE'] });
  assert.deepEqual(lm(full, seeing3), { value: 'unknown', estimate: true, missing: ['skyBrightness'] });
  assert.deepEqual(lm(full, undefined), { value: 'unknown', estimate: true, missing: ['skyBrightness', 'seeingArcsec'] });
});
