// SPDX-License-Identifier: Apache-2.0
// Science-case templates (docs/design/science-requests.md §4): per case, the requirements shown with their default
// values and strengths, the suggested time mode, default observing constraints, and help text. `visibility` is not
// listed: every request is checked for it, as a hard requirement. Researchers may toggle any shown requirement
// between hard and preferred, change its value, or add any other registry requirement.
import type { ObservingConstraints, Requirement, RequestInput, ScienceCase, TimeMode } from './types.ts';

export interface TemplateTime {
  mode: TimeMode;
  /** Other modes that fit this case. */
  alternatives: TimeMode[];
  /** windows: baseline (or margin) to add before and after the event, minutes. */
  beforeMin?: number;
  afterMin?: number;
  /** asap: start within this many hours. */
  withinHours?: number;
  /** campaign: the suggested cadence. */
  cadence?: 'nightly' | 'interval';
}

export interface Template {
  scienceCase: ScienceCase;
  label: string;
  /** Short guidance for the researcher, shown in the wizard. */
  help: string;
  time: TemplateTime;
  constraints: ObservingConstraints;
  observersWanted: number;
  requirements: Requirement[];
}

export const TEMPLATES: Readonly<Record<ScienceCase, Template>> = {
  'exoplanet-transit': {
    scienceCase: 'exoplanet-transit',
    label: 'Exoplanet transit',
    help: 'Give each transit as a window with at least 30 min of baseline before ingress and after egress, and set the continuous coverage you need (usually the whole window). Say the photometric precision you need in the summary.',
    time: { mode: 'windows', alternatives: [], beforeMin: 30, afterMin: 30 },
    constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
    observersWanted: 5,
    requirements: [
      { key: 'filters', value: { match: 'any-of', kinds: ['johnson-R', 'johnson-V', 'johnson-I', 'R', 'clear'] }, strength: 'preferred' },
      { key: 'maxExposure', value: { s: 120 }, strength: 'hard' },
      { key: 'timing', value: { minClass: 'pc-ntp', maxMs: 1000 }, strength: 'hard' },
      { key: 'fovMin', value: { arcmin: 20 }, strength: 'hard' },
      { key: 'mono', value: true, strength: 'preferred' },
    ],
  },
  'variable-stars': {
    scienceCase: 'variable-stars',
    label: 'Variable-star photometry',
    help: "Give each star's magnitude range on the target, and set the limiting magnitude to the faintest magnitude you need measured.",
    time: { mode: 'campaign', alternatives: [], cadence: 'nightly' },
    constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
    observersWanted: 10,
    requirements: [
      { key: 'filters', value: { match: 'any-of', kinds: ['johnson-V', 'johnson-B'] }, strength: 'hard' },
      { key: 'mono', value: true, strength: 'preferred' },
      { key: 'limitingMag', value: { mag: 13 }, strength: 'hard' },
      { key: 'aavsoCode', value: true, strength: 'preferred' },
      { key: 'skyQuality', value: { bortleMax: 6 }, strength: 'preferred' },
      { key: 'unattended', value: true, strength: 'preferred' },
    ],
  },
  occultation: {
    scienceCase: 'occultation',
    label: 'Occultation',
    help: "The target is the star. Give the event time ± 2 min as the window, and the path's centre line and half-width. Many chords help: ask for many observers. Set the limiting magnitude to the star's magnitude + 1. Short exposures matter most; a high frame rate does the same job.",
    time: { mode: 'windows', alternatives: [], beforeMin: 2, afterMin: 2 },
    constraints: { minAltitudeDeg: 15, darkness: 'nautical' },
    observersWanted: 20,
    requirements: [
      { key: 'timing', value: { minClass: 'pc-gps-pps', maxMs: 10 }, strength: 'hard' },
      { key: 'maxExposure', value: { s: 0.1 }, strength: 'hard' },
      { key: 'frameRate', value: { fps: 10 }, strength: 'preferred' },
      { key: 'video', value: true, strength: 'preferred' },
      { key: 'globalShutter', value: true, strength: 'preferred' },
      { key: 'occultationPath', value: true, strength: 'hard' },
      { key: 'limitingMag', value: { mag: 12 }, strength: 'hard' },
    ],
  },
  astrometry: {
    scienceCase: 'astrometry',
    label: 'Astrometry',
    help: "Give the object's position at the middle of the period and its motion, and link its ephemeris (MPC or JPL Horizons). For fast movers, make non-sidereal tracking hard.",
    time: { mode: 'asap', alternatives: ['windows'], withinHours: 48 },
    constraints: { minAltitudeDeg: 25, darkness: 'astronomical' },
    observersWanted: 5,
    requirements: [
      { key: 'mpcCode', value: true, strength: 'hard' },
      { key: 'imageScale', value: { minArcsecPerPx: 0.5, maxArcsecPerPx: 3 }, strength: 'preferred' },
      { key: 'timing', value: { minClass: 'pc-ntp', maxMs: 500 }, strength: 'hard' },
      { key: 'limitingMag', value: { mag: 18 }, strength: 'hard' },
      { key: 'nonSidereal', value: true, strength: 'preferred' },
    ],
  },
  transient: {
    scienceCase: 'transient',
    label: 'Transient follow-up',
    help: 'Say what the transient is and link its report. Observations should start as soon as possible.',
    time: { mode: 'asap', alternatives: [], withinHours: 24 },
    constraints: { minAltitudeDeg: 20, darkness: 'nautical' },
    observersWanted: 10,
    requirements: [
      { key: 'limitingMag', value: { mag: 17 }, strength: 'hard' },
      { key: 'filters', value: { match: 'any-of', kinds: ['clear', 'johnson-V', 'johnson-R', 'sloan-r', 'sloan-g'] }, strength: 'preferred' },
      { key: 'unattended', value: true, strength: 'preferred' },
    ],
  },
  spectroscopy: {
    scienceCase: 'spectroscopy',
    label: 'Spectroscopy',
    help: 'Give the resolving power and the wavelength range you need. Autoguiding is required for slit spectrographs; make it preferred for slitless work.',
    time: { mode: 'windows', alternatives: ['campaign'] },
    constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
    observersWanted: 3,
    requirements: [
      { key: 'spectroscopy', value: { minResolvingPower: 1000, minNm: 400, maxNm: 700 }, strength: 'hard' },
      { key: 'limitingMag', value: { mag: 10 }, strength: 'preferred' },
      { key: 'autoguiding', value: true, strength: 'hard' },
    ],
  },
  'high-speed': {
    scienceCase: 'high-speed',
    label: 'High-speed / lucky imaging',
    help: 'Fast frame rates and very short exposures freeze the seeing; a fine image scale and a large aperture resolve more.',
    time: { mode: 'windows', alternatives: [] },
    constraints: { minAltitudeDeg: 30, darkness: 'any' },
    observersWanted: 5,
    requirements: [
      { key: 'frameRate', value: { fps: 30 }, strength: 'hard' },
      { key: 'maxExposure', value: { s: 0.05 }, strength: 'hard' },
      { key: 'imageScale', value: { maxArcsecPerPx: 0.5 }, strength: 'preferred' },
      { key: 'apertureMin', value: { mm: 200 }, strength: 'preferred' },
    ],
  },
  'deep-imaging': {
    scienceCase: 'deep-imaging',
    label: 'Deep imaging',
    help: 'Say the total integration time you want in the summary. Dark skies and autoguiding matter most.',
    time: { mode: 'campaign', alternatives: [], cadence: 'nightly' },
    constraints: { minAltitudeDeg: 30, darkness: 'astronomical', moonMaxIllumPct: 50 },
    observersWanted: 5,
    requirements: [
      { key: 'skyQuality', value: { bortleMax: 4, sqmMin: 21 }, strength: 'hard' },
      { key: 'fovMin', value: { arcmin: 30 }, strength: 'preferred' },
      { key: 'filters', value: { match: 'any-of', kinds: ['L', 'R', 'G', 'B', 'Ha', 'OIII', 'SII'] }, strength: 'preferred' },
      { key: 'autoguiding', value: true, strength: 'hard' },
    ],
  },
  custom: {
    scienceCase: 'custom',
    label: 'Custom',
    help: 'Choose the time mode and add the requirements your project needs.',
    time: { mode: 'windows', alternatives: ['campaign', 'asap'] },
    constraints: { minAltitudeDeg: 20, darkness: 'astronomical' },
    observersWanted: 5,
    requirements: [],
  },
};

/** A fresh draft for a science case: its defaults, deep-copied so the wizard may edit them. */
export function templateDraft(scienceCase: ScienceCase): Pick<RequestInput, 'scienceCase' | 'observersWanted' | 'priority' | 'constraints' | 'requirements'> {
  const t = TEMPLATES[scienceCase];
  return structuredClone({
    scienceCase,
    observersWanted: t.observersWanted,
    priority: 'normal',
    constraints: t.constraints,
    requirements: t.requirements,
  });
}
