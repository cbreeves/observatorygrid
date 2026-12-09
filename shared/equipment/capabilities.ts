// SPDX-License-Identifier: Apache-2.0
// A train's capability summary (docs/design/equipment.md §4.1), computed identically by the API (stored on the
// train) and the site (live panel). Facts the observer hasn't entered are 'unknown', never a default.
import type { CameraItem, FilterKind, Item, ItemOfKind, Site, TimingClass, Train } from './types.ts';
import { TIMING_CLASSES } from './types.ts';

export type Unknown = 'unknown';
export const UNKNOWN: Unknown = 'unknown';
/** A yes/no fact that may not have been entered. */
export type Tri = boolean | Unknown;

// ------------------------------------------------------------ constants (documented)

/** Arcseconds per radian ÷ 1000: scale = 206.265 × pixel (µm) ÷ focal length (mm). */
export const ARCSEC_PER_RAD_K = 206.265;
/** FOV (arcmin) = 3437.75 × sensor side (mm) ÷ focal length (mm). */
export const ARCMIN_PER_RAD = 3437.75;
/** Dawes limit (arcsec) = 116 ÷ aperture (mm). */
export const DAWES_K = 116;
/** Pixels per FWHM below this is undersampled; above SAMPLING_GOOD_MAX is oversampled. */
export const SAMPLING_GOOD_MIN = 2;
export const SAMPLING_GOOD_MAX = 3.5;
/** The payload is `ok` up to this fraction of the mount's payload, `caution` up to 100%. */
export const PAYLOAD_OK_FRACTION = 0.7;
export const OSC_NOTE = 'colour sensor: effective sampling is about half';

/** Limiting-magnitude model constants (see `estimateLimitingMagnitude`). */
export const LIMMAG = {
  /** SNR the estimate reaches. */
  snr: 10,
  /** Exposure, seconds. */
  exposureS: 60,
  /**
   * Photon flux of a V = 0 star, photons per second per cm² in the V band: the Bessell V zero point
   * (3.63e-9 erg/s/cm²/Å at 5500 Å, ≈ 1000 photons/s/cm²/Å) × ≈ 890 Å bandwidth.
   */
  v0PhotonFlux: 8.9e5,
  /** Telescope throughput (mirrors or lenses, coatings, filter). A single typical value, not per design. */
  opticsTransmission: 0.8,
  /** Atmospheric transmission in V at a typical altitude (about 0.25 mag extinction). Sky brightness already includes it. */
  atmosphereTransmission: 0.8,
  /** Photometry aperture radius = this × the seeing FWHM. */
  apertureRadiusFwhm: 1.5,
} as const;

/**
 * Bortle class → sky brightness (V mag/arcsec², "SQM"). Representative mid-range values of the commonly
 * cited correspondence; the true range within a class is wide (class 4 spans about 20.5–21.7), so this is
 * a rough conversion, used only when the site has no SQM reading.
 */
export const BORTLE_TO_SQM: Readonly<Record<number, number>> = {
  1: 22.0, 2: 21.9, 3: 21.75, 4: 21.1, 5: 20.0, 6: 19.2, 7: 18.65, 8: 18.0, 9: 17.5,
};

/** Sky brightness in mag/arcsec²: the site's SQM, else its Bortle class converted, else unknown. */
export function skyBrightnessSqm(site?: Pick<Site, 'sqm' | 'bortle'>): number | Unknown {
  if (site?.sqm !== undefined) return site.sqm;
  if (site?.bortle !== undefined && BORTLE_TO_SQM[site.bortle] !== undefined) return BORTLE_TO_SQM[site.bortle]!;
  return UNKNOWN;
}

// ------------------------------------------------------------ summary types

export type SamplingState = 'under' | 'good' | 'over' | Unknown;
export type PayloadState = 'ok' | 'caution' | 'over' | Unknown;

export interface TimingSummary {
  class: TimingClass | Unknown;
  /** Accuracy of the best source in ms; unknown when the class is `none` or the accuracy wasn't entered. */
  accuracyMs: number | Unknown;
  source: 'camera' | 'timing-device' | 'none' | Unknown;
}

export type LimitingMagnitude =
  | { value: number; estimate: true; snr: number; exposureS: number }
  | { value: Unknown; estimate: true; missing: string[] };

export interface CapabilitySummary {
  effectiveFocalLengthMm: number;
  focalRatio: number;
  imageScaleArcsecPerPx: number;
  sensorMm: { width: number; height: number };
  fovArcmin: { width: number; height: number };
  dawesArcsec: number;
  sampling: { state: SamplingState; pixelsPerFwhm: number | Unknown; note?: string };
  /** Filter kinds available, in slot order without repeats; empty for an unfiltered train. */
  filters: FilterKind[];
  colour: 'mono' | 'osc';
  payload: { state: PayloadState; totalKg: number | Unknown; mountPayloadKg: number };
  automation: {
    autofocus: boolean;
    rotator: Tri;
    guided: boolean;
    goto: Tri;
    nonSidereal: Tri;
    unattended: Tri;
    portable: Tri;
  };
  timing: TimingSummary;
  speed: {
    minExposureS: number | Unknown;
    maxFps: number | Unknown;
    maxFpsRoi: number | Unknown;
    shutter: 'rolling' | 'global' | Unknown;
    video: Tri;
  };
  spectroscopy:
    | 'none'
    | { specType: string; resolvingPower: number; minNm: number; maxNm: number };
  limitingMagnitude: LimitingMagnitude;
}

// ------------------------------------------------------------ helpers

const round = (x: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};
const tri = (v: boolean | undefined): Tri => (v === undefined ? UNKNOWN : v);

/** Timing class of a timing device. A video time inserter stamps GPS-derived time into the video. */
const DEVICE_CLASS = { 'video-time-inserter': 'pc-gps-pps', 'gps-pps-receiver': 'pc-gps-pps', 'ntp-server': 'pc-ntp' } as const;

// ------------------------------------------------------------ limiting magnitude

/**
 * V magnitude reaching SNR 10 in 60 s (an estimate). Model, with S the star's electrons, N the noise
 * background, per photometry aperture of n pixels:
 *   area A = π (D/2)² (1 − (obstruction/100)²), in cm²   (a missing obstruction counts as none)
 *   k = v0PhotonFlux × A × exposure × QE × opticsTransmission   (electrons per unit flux, before the sky/atmosphere)
 *   S(m) = k × atmosphereTransmission × 10^(−0.4 m)
 *   sky per pixel B = k × 10^(−0.4 × SQM) × scale²
 *   n = max(1, π (1.5 × seeing / scale)²)
 *   SNR = S / √(S + n (B + readNoise²))   (shot noise of the star and sky, and read noise; dark current ignored)
 * Solving SNR = 10 for S gives S = 50 + √(2500 + 100 n (B + R²)), and m = −2.5 log10(S ÷ (k × atmosphereTransmission)).
 * The result is rounded to 0.1 mag. Unknown (listing `missing`) without QE, read noise, sky brightness or seeing.
 */
export function estimateLimitingMagnitude(input: {
  apertureMm: number;
  obstructionPct?: number;
  imageScaleArcsecPerPx: number;
  peakQePct?: number;
  readNoiseE?: number;
  skySqm: number | Unknown;
  seeingArcsec?: number;
}): LimitingMagnitude {
  const missing: string[] = [];
  if (input.peakQePct === undefined) missing.push('peakQePct');
  if (input.readNoiseE === undefined) missing.push('readNoiseE');
  if (input.skySqm === UNKNOWN) missing.push('skyBrightness');
  if (input.seeingArcsec === undefined) missing.push('seeingArcsec');
  if (missing.length || input.peakQePct === undefined || input.readNoiseE === undefined || input.skySqm === UNKNOWN || input.seeingArcsec === undefined) {
    return { value: UNKNOWN, estimate: true, missing };
  }
  const obstruction = (input.obstructionPct ?? 0) / 100;
  const areaCm2 = Math.PI * (input.apertureMm / 20) ** 2 * (1 - obstruction ** 2);
  const k = LIMMAG.v0PhotonFlux * areaCm2 * LIMMAG.exposureS * (input.peakQePct / 100) * LIMMAG.opticsTransmission;
  const scale = input.imageScaleArcsecPerPx;
  const skyPerPixel = k * 10 ** (-0.4 * input.skySqm) * scale ** 2;
  const nPix = Math.max(1, Math.PI * ((LIMMAG.apertureRadiusFwhm * input.seeingArcsec) / scale) ** 2);
  const noise = nPix * (skyPerPixel + input.readNoiseE ** 2);
  const snr = LIMMAG.snr;
  const signal = (snr * snr + Math.sqrt(snr ** 4 + 4 * snr * snr * noise)) / 2;
  const mag = -2.5 * Math.log10(signal / (k * LIMMAG.atmosphereTransmission));
  return { value: round(mag, 1), estimate: true, snr, exposureS: LIMMAG.exposureS };
}

// ------------------------------------------------------------ the summary

/**
 * Computes a train's capability summary. The train must already be valid against `items` (validateTrain);
 * a reference that doesn't resolve throws.
 */
export function computeCapabilities(train: Train, items: readonly Item[], site?: Site): CapabilitySummary {
  const byId = new Map(items.map((i) => [i.id, i]));
  const get = <K extends Item['kind']>(id: string | undefined, kind: K, what: string): ItemOfKind<K> | undefined => {
    if (id === undefined) return undefined;
    const item = byId.get(id);
    if (!item || item.kind !== kind) throw new Error(`train ${what} does not refer to a ${kind} item`);
    return item as ItemOfKind<K>;
  };
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) throw new Error(`train has no ${what}`);
    return v;
  };

  const mount = need(get(train.mountId, 'mount', 'mountId'), 'mount');
  const optics = need(get(train.opticsId, 'optics', 'opticsId'), 'optics');
  const camera = need(get(train.cameraId, 'camera', 'cameraId'), 'camera');
  const corrector = get(train.correctorId, 'corrector', 'correctorId');
  const focuser = get(train.focuserId, 'focuser', 'focuserId');
  const guider = get(train.guiderId, 'guider', 'guiderId');
  const guideCamera = get(train.guideCameraId, 'camera', 'guideCameraId');
  const timingDevice = get(train.timingId, 'timing-device', 'timingId');
  const spectrograph = get(train.spectrographId, 'spectrograph', 'spectrographId');
  const wheel = get(train.wheelId, 'filter-wheel', 'wheelId');
  const fixedFilter = get(train.filterId, 'filter', 'filterId');
  const wheelFilters = Object.entries(train.wheelSlots ?? {})
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([slot, id]) => need(get(id, 'filter', `wheelSlots.${slot}`), 'filter'));

  // Geometry
  const efl = optics.focalLengthMm * (corrector?.factor ?? 1);
  const scale = (ARCSEC_PER_RAD_K * camera.pixelUm) / efl;
  const sensorW = (camera.widthPx * camera.pixelUm) / 1000;
  const sensorH = (camera.heightPx * camera.pixelUm) / 1000;

  // Sampling
  const seeing = site?.seeingArcsec;
  const ppf = seeing === undefined ? undefined : seeing / scale;
  const state: SamplingState = ppf === undefined ? UNKNOWN : ppf < SAMPLING_GOOD_MIN ? 'under' : ppf <= SAMPLING_GOOD_MAX ? 'good' : 'over';
  const sampling: CapabilitySummary['sampling'] = { state, pixelsPerFwhm: ppf === undefined ? UNKNOWN : round(ppf, 2) };
  if (camera.colour === 'osc') sampling.note = OSC_NOTE;

  // Filters
  const filterKinds: FilterKind[] = [];
  for (const f of wheel ? wheelFilters : fixedFilter ? [fixedFilter] : []) {
    if (!filterKinds.includes(f.filterKind)) filterKinds.push(f.filterKind);
  }

  // Payload: every item except the mount, each counted once.
  const carried = new Map<string, Item>();
  for (const i of [optics, corrector, camera, wheel, fixedFilter, ...wheelFilters, guider, guideCamera, focuser, timingDevice, spectrograph]) {
    if (i) carried.set(i.id, i);
  }
  const weights = [...carried.values()].map((i) => i.weightKg);
  let payload: CapabilitySummary['payload'];
  if (weights.some((w) => w === undefined)) {
    payload = { state: UNKNOWN, totalKg: UNKNOWN, mountPayloadKg: mount.payloadKg };
  } else {
    const total = (weights as number[]).reduce((a, b) => a + b, 0);
    const ratio = total / mount.payloadKg;
    payload = {
      state: ratio <= PAYLOAD_OK_FRACTION + 1e-9 ? 'ok' : ratio <= 1 + 1e-9 ? 'caution' : 'over',
      totalKg: round(total, 3),
      mountPayloadKg: mount.payloadKg,
    };
  }

  return {
    effectiveFocalLengthMm: round(efl, 1),
    focalRatio: round(efl / optics.apertureMm, 2),
    imageScaleArcsecPerPx: round(scale, 3),
    sensorMm: { width: round(sensorW, 3), height: round(sensorH, 3) },
    fovArcmin: { width: round((ARCMIN_PER_RAD * sensorW) / efl, 1), height: round((ARCMIN_PER_RAD * sensorH) / efl, 1) },
    dawesArcsec: round(DAWES_K / optics.apertureMm, 2),
    sampling,
    filters: filterKinds,
    colour: camera.colour,
    payload,
    automation: {
      autofocus: focuser?.motorised ?? false,
      rotator: focuser ? tri(focuser.rotator) : false,
      guided: guider !== undefined,
      goto: tri(mount.goto),
      nonSidereal: tri(mount.nonSidereal),
      unattended: tri(train.unattended),
      portable: tri(mount.portable),
    },
    timing: bestTiming(camera, timingDevice),
    speed: {
      minExposureS: camera.minExposureS ?? UNKNOWN,
      maxFps: camera.maxFps ?? UNKNOWN,
      maxFpsRoi: camera.maxFpsRoi ?? UNKNOWN,
      shutter: camera.shutter ?? UNKNOWN,
      video: tri(camera.video),
    },
    spectroscopy: spectrograph
      ? { specType: spectrograph.specType, resolvingPower: spectrograph.resolvingPower, minNm: spectrograph.minNm, maxNm: spectrograph.maxNm }
      : 'none',
    limitingMagnitude: estimateLimitingMagnitude({
      apertureMm: optics.apertureMm,
      obstructionPct: optics.obstructionPct,
      imageScaleArcsecPerPx: scale,
      peakQePct: camera.peakQePct,
      readNoiseE: camera.readNoiseE,
      skySqm: skyBrightnessSqm(site),
      seeingArcsec: seeing,
    }),
  };
}

/**
 * The best of the camera's timing and the timing device (§4.1): the higher class wins; at equal class the
 * smaller known accuracy wins. A `gps-frames` camera is its own source. If the camera's timing isn't
 * entered the result is unknown, even with a device, because the camera may be the better source.
 */
function bestTiming(camera: CameraItem, device: ItemOfKind<'timing-device'> | undefined): TimingSummary {
  if (camera.timing === undefined) return { class: UNKNOWN, accuracyMs: UNKNOWN, source: UNKNOWN };
  const cam = { cls: camera.timing, acc: camera.timing === 'none' ? undefined : camera.timingAccuracyMs, source: 'camera' as const };
  const dev = device ? { cls: DEVICE_CLASS[device.deviceType] as TimingClass, acc: device.accuracyMs, source: 'timing-device' as const } : undefined;
  let best: { cls: TimingClass; acc: number | undefined; source: 'camera' | 'timing-device' } = cam;
  if (dev) {
    const rank = (c: TimingClass) => TIMING_CLASSES.indexOf(c);
    const better =
      rank(dev.cls) > rank(cam.cls) ||
      (rank(dev.cls) === rank(cam.cls) && dev.acc !== undefined && (cam.acc === undefined || dev.acc < cam.acc));
    if (better) best = dev;
  }
  return { class: best.cls, accuracyMs: best.acc ?? UNKNOWN, source: best.cls === 'none' ? 'none' : best.source };
}
