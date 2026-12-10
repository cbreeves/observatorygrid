// SPDX-License-Identifier: Apache-2.0
// Science requests (docs/design/science-requests.md §3): the request, its time modes, observing and location
// constraints, and requirements. Shared by the API and the site.
import type { FieldErrors, FilterKind, ItemKind, TimingClass, Validation } from '../equipment/types.ts';

export type { FieldErrors, Validation };

export const SCIENCE_CASES = [
  'exoplanet-transit', 'variable-stars', 'occultation', 'astrometry', 'transient', 'spectroscopy', 'high-speed',
  'deep-imaging', 'custom',
] as const;
export const CREDIT_KINDS = ['co-authorship', 'acknowledgement', 'none'] as const;
export const EXTERNAL_REPORTS = ['aavso', 'mpc', 'exoclock', 'url'] as const;
export const PRIORITIES = ['normal', 'high', 'urgent'] as const;
export const TIME_MODES = ['windows', 'campaign', 'asap'] as const;
export const CADENCE_KINDS = ['nightly', 'interval'] as const;
/** Sun altitude limits: astronomical twilight ends at −18°, nautical at −12°; `any` has no limit. */
export const DARKNESS = ['astronomical', 'nautical', 'any'] as const;
export const REQUEST_STATUSES = ['draft', 'published', 'closed', 'cancelled', 'expired'] as const;
export const STRENGTHS = ['hard', 'preferred'] as const;
export const FILTER_MATCH = ['any-of', 'all-of'] as const;
/**
 * The requirement registry's keys (§5), in display order. `visibility` is always evaluated (as hard), whether or
 * not it is listed; `availability` may only be preferred.
 */
export const REQUIREMENT_KEYS = [
  'visibility', 'filters', 'mono', 'imageScale', 'fovMin', 'apertureMin', 'limitingMag', 'timing', 'maxExposure',
  'frameRate', 'globalShutter', 'video', 'spectroscopy', 'nonSidereal', 'autoguiding', 'unattended', 'skyQuality',
  'mpcCode', 'aavsoCode', 'occultationPath', 'region', 'availability',
] as const;

export type ScienceCase = (typeof SCIENCE_CASES)[number];
export type CreditKind = (typeof CREDIT_KINDS)[number];
export type ExternalReport = (typeof EXTERNAL_REPORTS)[number];
export type Priority = (typeof PRIORITIES)[number];
export type TimeMode = (typeof TIME_MODES)[number];
export type Darkness = (typeof DARKNESS)[number];
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export type Strength = (typeof STRENGTHS)[number];
export type RequirementKey = (typeof REQUIREMENT_KEYS)[number];

/** A filter a request may ask for: an equipment filter kind, or `clear` (no filter, or luminance). */
export type RequestFilter = FilterKind | 'clear';

// ------------------------------------------------------------ the request

export interface Link {
  label: string;
  /** https:// only. */
  url: string;
}

export interface Target {
  name: string;
  /** J2000; for a moving object, its position at the middle of the window. */
  raDeg: number;
  decDeg: number;
  /** Brightness range (numerically magMin ≤ magMax: magMin is the brightest). */
  magMin?: number;
  magMax?: number;
  /** The band of magMin/magMax, e.g. "V". */
  band?: string;
  /** Moving objects. */
  motionArcsecPerMin?: number;
  notes?: string;
  links?: Link[];
}

export interface TimeWindow {
  /** ISO 8601 UTC instants. */
  startUtc: string;
  endUtc: string;
}

export type Cadence = { kind: 'nightly' } | { kind: 'interval'; everyMin: number };

export type RequestTime =
  | { mode: 'windows'; windows: TimeWindow[]; minContinuousMin?: number }
  | {
      mode: 'campaign';
      /** Inclusive ISO dates (YYYY-MM-DD): the nights starting on these dates. */
      startDate: string;
      endDate: string;
      cadence: Cadence;
      minNights: number;
      /** Observable minutes a night needs to count; any observable time counts without it. */
      minMinutesPerNight?: number;
    }
  | { mode: 'asap'; withinHours: number; untilUtc: string };

export interface ObservingConstraints {
  /** Defaults to 0 (the horizon) when neither this nor `maxAirmass` is given. */
  minAltitudeDeg?: number;
  /** Converted to an altitude with the plane-parallel airmass, alt = asin(1 / X). */
  maxAirmass?: number;
  darkness: Darkness;
  /** Applied while the Moon is above the horizon. */
  moonMinSepDeg?: number;
  moonMaxIllumPct?: number;
}

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface OccultationPath {
  /** The centre line, 1–500 points, in order. */
  centreLine: GeoPoint[];
  halfWidthKm: number;
  uncertaintyKm?: number;
}

/** A latitude/longitude box. `lonMin > lonMax` means the box crosses the antimeridian. */
export interface Region {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

export interface LocationConstraints {
  path?: OccultationPath;
  region?: Region;
}

export type RequirementValue = {
  visibility: true;
  filters: { match: (typeof FILTER_MATCH)[number]; kinds: RequestFilter[] };
  mono: true;
  imageScale: { minArcsecPerPx?: number; maxArcsecPerPx?: number };
  fovMin: { arcmin: number };
  apertureMin: { mm: number };
  limitingMag: { mag: number };
  timing: { minClass: Exclude<TimingClass, 'none'>; maxMs?: number };
  maxExposure: { s: number };
  frameRate: { fps: number };
  globalShutter: true;
  video: true;
  spectroscopy: { minResolvingPower: number; minNm?: number; maxNm?: number };
  nonSidereal: true;
  autoguiding: true;
  unattended: true;
  skyQuality: { bortleMax?: number; sqmMin?: number };
  mpcCode: true;
  aavsoCode: true;
  /** The path itself is `location.path`. */
  occultationPath: true;
  /** The box itself is `location.region`. */
  region: true;
  availability: true;
};

export type Requirement = {
  [K in RequirementKey]: { key: K; value: RequirementValue[K]; strength: Strength };
}[RequirementKey];

export interface Credit {
  kind: CreditKind;
  detail?: string;
}

export interface Delivery {
  externalReport?: { kind: ExternalReport; url?: string };
  formatNotes?: string;
}

/** What a researcher writes; server-managed fields (id, owner, status, timestamps) are added by the API. */
export interface RequestInput {
  title: string;
  scienceCase: ScienceCase;
  /** Custom requests only: the analysis also measures a light curve (docs/design/photometry.md decision 1; T-104). */
  photometry?: true;
  summary: string;
  program?: { name: string; url?: string };
  credit: Credit;
  delivery: Delivery;
  /** ISO date (YYYY-MM-DD). */
  reportBy?: string;
  observersWanted: number;
  priority: Priority;
  targets: Target[];
  time: RequestTime;
  constraints: ObservingConstraints;
  location?: LocationConstraints;
  requirements: Requirement[];
}

/** A stored request (T-063 adds the rest). Only what matching needs is listed here. */
export interface ScienceRequest extends RequestInput {
  id?: string;
  status?: RequestStatus;
  /** ISO instant; the start of the asap period. */
  publishedAt?: string;
}

// ------------------------------------------------------------ evaluation results

export type Outcome = 'pass' | 'fail' | 'unknown';

/** What the observer should complete or add for a requirement to be decided (or met). */
export type Fix =
  | { kind: 'item'; itemId: string; field: string }
  | { kind: 'site'; siteId: string; field: string }
  | { kind: 'profile'; field: string }
  | { kind: 'train'; trainId: string; field: string }
  | { kind: 'add'; itemKind: ItemKind };

export interface RequirementResult {
  key: RequirementKey;
  strength: Strength;
  outcome: Outcome;
  /** A short user-facing sentence. */
  reason: string;
  fix?: Fix;
  /** visibility only: indices of the windows (windows mode) in which some target is observable. */
  windows?: number[];
}
