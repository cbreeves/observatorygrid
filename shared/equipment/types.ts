// SPDX-License-Identifier: Apache-2.0
// Equipment types and choice lists (docs/design/equipment.md §3–§5.1). Shared by the API and the site.
// Optional fields are optional: absent means "not entered", never a default; the capability summary
// reports such facts as 'unknown'.

export const OPTICS_DESIGNS = ['refractor', 'newtonian', 'sct', 'rc', 'maksutov', 'astrograph', 'camera-lens', 'other'] as const;
export const CORRECTOR_TYPES = ['reducer', 'flattener', 'reducer-flattener', 'barlow', 'coma-corrector'] as const;
export const CAMERA_KINDS = ['astro', 'dslr', 'mirrorless', 'planetary'] as const;
export const CAMERA_COLOURS = ['mono', 'osc'] as const;
export const BAYER_PATTERNS = ['RGGB', 'BGGR', 'GRBG', 'GBRG'] as const;
export const SHUTTERS = ['rolling', 'global'] as const;
/** Timing classes, worst to best (§4.1). */
export const TIMING_CLASSES = ['none', 'pc-ntp', 'pc-gps-pps', 'gps-frames'] as const;
export const FILTER_KINDS = [
  'L', 'R', 'G', 'B', 'Ha', 'OIII', 'SII', 'dual-band', 'tri-band', 'uv-ir-cut', 'light-pollution',
  'johnson-U', 'johnson-B', 'johnson-V', 'johnson-R', 'johnson-I',
  'sloan-u', 'sloan-g', 'sloan-r', 'sloan-i', 'sloan-z', 'other',
] as const;
export const FILTER_SIZES = ['1.25in', '2in', '31mm', '36mm', '50mm', 'other'] as const;
export const MOUNT_TYPES = ['geq', 'fork', 'alt-az', 'harmonic', 'tracker'] as const;
export const GUIDER_TYPES = ['guide-scope', 'oag'] as const;
export const TIMING_DEVICE_TYPES = ['video-time-inserter', 'gps-pps-receiver', 'ntp-server'] as const;
export const SPECTROGRAPH_TYPES = ['slitless-grating', 'slit', 'echelle', 'fibre'] as const;
export const ITEM_KINDS = [
  'optics', 'corrector', 'camera', 'filter', 'filter-wheel', 'mount', 'guider', 'focuser', 'timing-device', 'spectrograph',
] as const;
/** Programs an observer may take part in (§5.1). `other` is described in `programsOther`. */
export const PROGRAMS = ['exoclock', 'aavso', 'iota', 'mpc', 'other'] as const;

export type ItemKind = (typeof ITEM_KINDS)[number];
export type OpticsDesign = (typeof OPTICS_DESIGNS)[number];
export type CorrectorType = (typeof CORRECTOR_TYPES)[number];
export type CameraKind = (typeof CAMERA_KINDS)[number];
export type CameraColour = (typeof CAMERA_COLOURS)[number];
export type BayerPattern = (typeof BAYER_PATTERNS)[number];
export type Shutter = (typeof SHUTTERS)[number];
export type TimingClass = (typeof TIMING_CLASSES)[number];
export type FilterKind = (typeof FILTER_KINDS)[number];
export type FilterSize = (typeof FILTER_SIZES)[number];
export type MountType = (typeof MOUNT_TYPES)[number];
export type GuiderType = (typeof GUIDER_TYPES)[number];
export type TimingDeviceType = (typeof TIMING_DEVICE_TYPES)[number];
export type SpectrographType = (typeof SPECTROGRAPH_TYPES)[number];
export type Program = (typeof PROGRAMS)[number];

/** Common fields. brand, model and hwRevision are for the observer only: never in the capability summary. */
interface ItemBase {
  id: string;
  name: string;
  brand?: string;
  model?: string;
  hwRevision?: string;
  notes?: string;
  weightKg?: number;
}

export interface OpticsItem extends ItemBase {
  kind: 'optics';
  design: OpticsDesign;
  apertureMm: number;
  focalLengthMm: number;
  /** Central obstruction as a percentage of the aperture diameter. */
  obstructionPct?: number;
}
export interface CorrectorItem extends ItemBase {
  kind: 'corrector';
  type: CorrectorType;
  factor: number;
  backFocusMm?: number;
}
export interface CameraItem extends ItemBase {
  kind: 'camera';
  cameraKind: CameraKind;
  colour: CameraColour;
  /** Required when `colour` is `osc`; dropped for mono. */
  bayer?: BayerPattern;
  pixelUm: number;
  widthPx: number;
  heightPx: number;
  /** Cooling, in °C below ambient. */
  cooled?: number;
  bitDepth?: number;
  readNoiseE?: number;
  fullWellE?: number;
  peakQePct?: number;
  shutter?: Shutter;
  minExposureS?: number;
  /** Full frame. */
  maxFps?: number;
  maxFpsRoi?: number;
  /** Records SER/AVI video. */
  video?: boolean;
  timing?: TimingClass;
  timingAccuracyMs?: number;
}
export interface FilterItem extends ItemBase {
  kind: 'filter';
  filterKind: FilterKind;
  centreNm?: number;
  bandwidthNm?: number;
  size: FilterSize;
}
export interface FilterWheelItem extends ItemBase {
  kind: 'filter-wheel';
  slots: number;
  size: FilterSize;
}
export interface MountItem extends ItemBase {
  kind: 'mount';
  mountType: MountType;
  payloadKg: number;
  goto?: boolean;
  guidedRmsArcsec?: number;
  /** Can track comets and asteroids at their own rate. */
  nonSidereal?: boolean;
  portable?: boolean;
}
export interface GuiderItem extends ItemBase {
  kind: 'guider';
  guiderType: GuiderType;
  apertureMm?: number;
  focalLengthMm?: number;
}
export interface FocuserItem extends ItemBase {
  kind: 'focuser';
  motorised: boolean;
  rotator?: boolean;
}
export interface TimingDeviceItem extends ItemBase {
  kind: 'timing-device';
  deviceType: TimingDeviceType;
  accuracyMs: number;
}
export interface SpectrographItem extends ItemBase {
  kind: 'spectrograph';
  specType: SpectrographType;
  resolvingPower: number;
  minNm: number;
  maxNm: number;
  linesPerMm?: number;
}

export type Item =
  | OpticsItem | CorrectorItem | CameraItem | FilterItem | FilterWheelItem
  | MountItem | GuiderItem | FocuserItem | TimingDeviceItem | SpectrographItem;

export type ItemOfKind<K extends ItemKind> = Extract<Item, { kind: K }>;

/** An imaging train (§4): slots refer to items by id. */
export interface Train {
  id: string;
  name: string;
  mountId: string;
  opticsId: string;
  correctorId?: string;
  cameraId: string;
  /** A filter wheel, with `wheelSlots` (slot number "1".."12" → filter id)... */
  wheelId?: string;
  wheelSlots?: Record<string, string>;
  /** ...or one fixed filter. Not both. */
  filterId?: string;
  guiderId?: string;
  /** The guide camera; required with a guider and only allowed with one. */
  guideCameraId?: string;
  focuserId?: string;
  timingId?: string;
  spectrographId?: string;
  /** The default site for this train. */
  siteId?: string;
  /** Can run a night without the observer present (scheduler, roof control, safety monitor). */
  unattended?: boolean;
}

export interface Horizon {
  /** Minimum altitude (degrees) per compass point, starting at north and going clockwise; 8 or 16 values. */
  altitudesDeg: number[];
}

export interface Site {
  id: string;
  name: string;
  /** Exact location: private (stored encrypted, §6). */
  location: { latitude: number; longitude: number };
  /** A fixed observatory, as opposed to a temporary or travel site. */
  permanent?: boolean;
  /** Minor Planet Center observatory code, 3 characters. */
  mpcCode?: string;
  elevationM?: number;
  bortle?: number;
  sqm?: number;
  /** Typical seeing FWHM. */
  seeingArcsec?: number;
  horizonMinAltDeg?: number;
  horizon?: Horizon;
  /** IANA time zone name. */
  timeZone: string;
}

export interface BlackoutRange {
  /** Inclusive ISO dates (YYYY-MM-DD). */
  start: string;
  end: string;
}

export interface Profile {
  aavsoCode?: string;
  programs?: Program[];
  programsOther?: string;
  travelKm?: number;
  availability?: {
    /** 0 = Sunday ... 6 = Saturday. */
    weekdays: number[];
    blackouts: BlackoutRange[];
  };
  /** Reserved for the later notification feature: stored, unused. */
  notifications?: Record<string, unknown>;
}

/** Field path → error code. Codes: required, invalid, too_long, too_low, too_high, too_many, duplicate, missing_item, wrong_kind, size_mismatch. */
export type FieldErrors = Record<string, string>;
export type Validation<T> = { ok: true; value: T } | { ok: false; errors: FieldErrors };
