// SPDX-License-Identifier: Apache-2.0
// What each inventory kind's form shows (docs/design/equipment.md §3). The rules (bounds, required) are
// shared/equipment's: this file only says which fields exist, how they are labelled, and their units.
import {
  BAYER_PATTERNS, CAMERA_COLOURS, CAMERA_KINDS, CORRECTOR_TYPES, FILTER_KINDS, FILTER_SIZES, GUIDER_TYPES, MOUNT_TYPES,
  OPTICS_DESIGNS, SHUTTERS, SPECTROGRAPH_TYPES, TIMING_CLASSES, TIMING_DEVICE_TYPES, type FieldErrors, type ItemKind,
} from '../../../shared/equipment';
import type { GlossaryKey } from '../help/glossary';

export interface FieldDef {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'num' | 'enum' | 'bool';
  unit?: string;
  options?: readonly string[];
  required?: boolean;
  group: string;
  /** Only shown for some drafts (the Bayer pattern of colour sensors). */
  showIf?: (draft: Draft) => boolean;
  hint?: string;
  /** A glossary term shown as an ⓘ tip after the label. */
  tip?: GlossaryKey;
}

export type Draft = Record<string, string>;

export const KIND_LABELS: Record<ItemKind, string> = {
  optics: 'Optics (telescope or lens)',
  corrector: 'Corrector, reducer or Barlow',
  camera: 'Camera',
  filter: 'Filter',
  'filter-wheel': 'Filter wheel',
  mount: 'Mount',
  guider: 'Guider',
  focuser: 'Focuser',
  'timing-device': 'Timing device',
  spectrograph: 'Spectrograph',
};

const text = (key: string, label: string, group: string, required = false): FieldDef => ({ key, label, type: 'text', group, required });
const num = (key: string, label: string, group: string, unit?: string, required = false, hint?: string): FieldDef => ({ key, label, type: 'num', unit, group, required, hint });
const pick = (key: string, label: string, options: readonly string[], group: string, required = false): FieldDef => ({ key, label, type: 'enum', options, group, required });
const yesNo = (key: string, label: string, group: string, required = false, hint?: string): FieldDef => ({ key, label, type: 'bool', group, required, hint });

/** Which glossary term explains each field (by key), so a term reads the same everywhere. */
const TIPS: Record<string, GlossaryKey> = {
  hwRevision: 'brand-model', apertureMm: 'aperture', focalLengthMm: 'focal-length', peakQePct: 'qe', readNoiseE: 'read-noise',
  fullWellE: 'full-well', shutter: 'shutter', timing: 'timing-class', payloadKg: 'payload',
};
const withTip = (f: FieldDef): FieldDef => (TIPS[f.key] ? { ...f, tip: TIPS[f.key] } : f);

export const IDENTITY: FieldDef[] = [
  text('name', 'Name', 'Identity', true),
  text('brand', 'Brand', 'Identity'),
  text('model', 'Model', 'Identity'),
  text('hwRevision', 'Hardware revision', 'Identity'),
];

const TAIL = (weight = true): FieldDef[] => [
  ...(weight ? [num('weightKg', 'Weight', 'Notes', 'kg', false, 'Used for the payload check on a mount.')] : []),
  { key: 'notes', label: 'Notes', type: 'textarea', group: 'Notes' },
];

const isOsc = (d: Draft) => d.colour === 'osc';

const KIND_FIELDS: Record<ItemKind, FieldDef[]> = {
  optics: [
    pick('design', 'Design', OPTICS_DESIGNS, 'Optics', true),
    num('apertureMm', 'Aperture', 'Optics', 'mm', true),
    num('focalLengthMm', 'Focal length', 'Optics', 'mm', true),
    num('obstructionPct', 'Central obstruction', 'Optics', '%'),
  ],
  corrector: [
    pick('type', 'Type', CORRECTOR_TYPES, 'Corrector', true),
    num('factor', 'Factor', 'Corrector', '×', true, 'For example 0.8 for a reducer, 2.0 for a Barlow.'),
    num('backFocusMm', 'Back focus', 'Corrector', 'mm'),
  ],
  camera: [
    pick('cameraKind', 'Camera kind', CAMERA_KINDS, 'Sensor', true),
    pick('colour', 'Colour', CAMERA_COLOURS, 'Sensor', true),
    { ...pick('bayer', 'Bayer pattern', BAYER_PATTERNS, 'Sensor', true), showIf: isOsc },
    num('pixelUm', 'Pixel size', 'Sensor', 'µm', true),
    num('widthPx', 'Width', 'Sensor', 'px', true),
    num('heightPx', 'Height', 'Sensor', 'px', true),
    num('cooled', 'Cooling', 'Sensor', '°C below ambient'),
    num('bitDepth', 'Bit depth', 'Sensor', 'bits'),
    pick('shutter', 'Shutter', SHUTTERS, 'Speed and timing'),
    num('minExposureS', 'Shortest exposure', 'Speed and timing', 's'),
    num('maxFps', 'Frame rate, full frame', 'Speed and timing', 'frames/s'),
    num('maxFpsRoi', 'Frame rate, cropped', 'Speed and timing', 'frames/s'),
    yesNo('video', 'Records video (SER/AVI)', 'Speed and timing'),
    pick('timing', 'Frame timestamps', TIMING_CLASSES, 'Speed and timing'),
    num('timingAccuracyMs', 'Timestamp accuracy', 'Speed and timing', 'ms'),
    num('readNoiseE', 'Read noise', 'Noise and QE', 'e⁻'),
    num('fullWellE', 'Full well', 'Noise and QE', 'e⁻'),
    num('peakQePct', 'Peak quantum efficiency', 'Noise and QE', '%'),
  ],
  filter: [
    pick('filterKind', 'Filter kind', FILTER_KINDS, 'Filter', true),
    pick('size', 'Size', FILTER_SIZES, 'Filter', true),
    num('centreNm', 'Centre wavelength', 'Filter', 'nm'),
    num('bandwidthNm', 'Bandwidth', 'Filter', 'nm'),
  ],
  'filter-wheel': [num('slots', 'Slots', 'Filter wheel', undefined, true), pick('size', 'Filter size', FILTER_SIZES, 'Filter wheel', true)],
  mount: [
    pick('mountType', 'Mount type', MOUNT_TYPES, 'Mount', true),
    num('payloadKg', 'Payload capacity', 'Mount', 'kg', true),
    yesNo('goto', 'Go-to', 'Mount'),
    yesNo('nonSidereal', 'Tracks comets and asteroids', 'Mount', false, 'Can follow them at their own rate.'),
    yesNo('portable', 'Portable', 'Mount'),
    num('guidedRmsArcsec', 'Guiding error (RMS)', 'Mount', '″'),
  ],
  guider: [
    pick('guiderType', 'Guider type', GUIDER_TYPES, 'Guider', true),
    num('apertureMm', 'Aperture', 'Guider', 'mm'),
    num('focalLengthMm', 'Focal length', 'Guider', 'mm'),
  ],
  focuser: [yesNo('motorised', 'Motorised', 'Focuser', true), yesNo('rotator', 'Includes a rotator', 'Focuser')],
  'timing-device': [
    pick('deviceType', 'Device type', TIMING_DEVICE_TYPES, 'Timing device', true),
    num('accuracyMs', 'Accuracy', 'Timing device', 'ms', true),
  ],
  spectrograph: [
    pick('specType', 'Spectrograph type', SPECTROGRAPH_TYPES, 'Spectrograph', true),
    num('resolvingPower', 'Resolving power (R)', 'Spectrograph', undefined, true),
    num('minNm', 'Shortest wavelength', 'Spectrograph', 'nm', true),
    num('maxNm', 'Longest wavelength', 'Spectrograph', 'nm', true),
    num('linesPerMm', 'Grating', 'Spectrograph', 'lines/mm'),
  ],
};

/** Every field of a kind's form, in order: Identity first. */
export const fieldsFor = (kind: ItemKind): FieldDef[] => [...IDENTITY, ...KIND_FIELDS[kind], ...TAIL(true)].map(withTip);

/** The draft (strings, as typed) as the object the shared validation takes: empty values are left out. */
export function draftToInput(kind: ItemKind, id: string, draft: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = { id, kind };
  for (const f of fieldsFor(kind)) {
    if (f.showIf && !f.showIf(draft)) continue;
    const v = draft[f.key];
    if (v === undefined || v.trim() === '') continue;
    if (f.type === 'num') out[f.key] = Number(v);
    else if (f.type === 'bool') out[f.key] = v === 'yes';
    else out[f.key] = v;
  }
  return out;
}

/** The stored item as a draft of strings. */
export function itemToDraft(item: Record<string, unknown>, kind: ItemKind): Draft {
  const d: Draft = {};
  for (const f of fieldsFor(kind)) {
    const v = item[f.key];
    if (v === undefined || v === null) continue;
    d[f.key] = typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v);
  }
  return d;
}

const MESSAGES: Record<string, string> = {
  required: 'Required.',
  invalid: 'Not a valid value.',
  too_long: 'Too long.',
  too_low: 'Too low.',
  too_high: 'Too high.',
  too_many: 'Too many.',
  duplicate: 'Chosen twice.',
  missing_item: 'That item no longer exists.',
  wrong_kind: 'Wrong kind of item.',
  size_mismatch: "The filter's size doesn't match the wheel's.",
};
export const errorText = (code: string | undefined): string | undefined => (code ? (MESSAGES[code] ?? 'Not valid.') : undefined);
export const errorsOf = (e: FieldErrors | undefined, key: string) => errorText(e?.[key]);

export const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `id-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
