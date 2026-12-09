// SPDX-License-Identifier: Apache-2.0
// Validation of equipment items, trains, sites and the observer profile (docs/design/equipment.md §3–§5.1).
// Every function returns all field errors at once. Text is trimmed and empty optional values are dropped;
// unknown keys are ignored. Numbers must be real numbers (not strings).
import {
  BAYER_PATTERNS, CAMERA_COLOURS, CAMERA_KINDS, CORRECTOR_TYPES, FILTER_KINDS, FILTER_SIZES, GUIDER_TYPES, ITEM_KINDS,
  MOUNT_TYPES, OPTICS_DESIGNS, PROGRAMS, SHUTTERS, SPECTROGRAPH_TYPES, TIMING_CLASSES, TIMING_DEVICE_TYPES,
  type FieldErrors, type Item, type ItemKind, type Profile, type Site, type Train, type Validation,
} from './types.ts';

// ------------------------------------------------------------ field specs

interface Spec {
  key: string;
  type: 'text' | 'enum' | 'num' | 'int' | 'bool';
  required?: boolean;
  min?: number;
  max?: number;
  values?: readonly string[];
}

export const EQUIPMENT_LIMITS = {
  name: 80, brand: 60, model: 80, hwRevision: 40, notes: 500, id: 64, weightKgMax: 500,
  items: 200, trains: 50, sites: 10, programsOther: 80, blackouts: 50, notificationsJson: 2000,
} as const;

const text = (key: string, max: number, required = false): Spec => ({ key, type: 'text', max, required });
const num = (key: string, min: number, max: number, required = false): Spec => ({ key, type: 'num', min, max, required });
const int = (key: string, min: number, max: number, required = false): Spec => ({ key, type: 'int', min, max, required });
const choice = (key: string, values: readonly string[], required = false): Spec => ({ key, type: 'enum', values, required });
const bool = (key: string, required = false): Spec => ({ key, type: 'bool', required });

const COMMON: Spec[] = [
  text('name', EQUIPMENT_LIMITS.name, true), text('brand', EQUIPMENT_LIMITS.brand), text('model', EQUIPMENT_LIMITS.model),
  text('hwRevision', EQUIPMENT_LIMITS.hwRevision), text('notes', EQUIPMENT_LIMITS.notes), num('weightKg', 0, EQUIPMENT_LIMITS.weightKgMax),
];

/** Bounds are "plausible" ranges (§3): positive, finite, and physically sensible. */
const KIND_SPECS: Record<ItemKind, Spec[]> = {
  optics: [
    choice('design', OPTICS_DESIGNS, true), num('apertureMm', 10, 2000, true), num('focalLengthMm', 10, 20000, true),
    num('obstructionPct', 0, 60),
  ],
  corrector: [choice('type', CORRECTOR_TYPES, true), num('factor', 0.3, 5, true), num('backFocusMm', 0, 500)],
  camera: [
    choice('cameraKind', CAMERA_KINDS, true), choice('colour', CAMERA_COLOURS, true), choice('bayer', BAYER_PATTERNS),
    num('pixelUm', 1, 30, true), int('widthPx', 100, 20000, true), int('heightPx', 100, 20000, true),
    num('cooled', 0, 70), int('bitDepth', 8, 32), num('readNoiseE', 0, 100), num('fullWellE', 100, 5_000_000),
    num('peakQePct', 1, 100),
    choice('shutter', SHUTTERS), num('minExposureS', 0.000001, 3600), num('maxFps', 0.1, 10000),
    num('maxFpsRoi', 0.1, 100000), bool('video'), choice('timing', TIMING_CLASSES), num('timingAccuracyMs', 0.001, 60000),
  ],
  filter: [choice('filterKind', FILTER_KINDS, true), num('centreNm', 100, 3000), num('bandwidthNm', 0.5, 1000), choice('size', FILTER_SIZES, true)],
  'filter-wheel': [int('slots', 1, 12, true), choice('size', FILTER_SIZES, true)],
  mount: [
    choice('mountType', MOUNT_TYPES, true), num('payloadKg', 0.1, 500, true), bool('goto'), num('guidedRmsArcsec', 0.01, 20),
    bool('nonSidereal'), bool('portable'),
  ],
  guider: [choice('guiderType', GUIDER_TYPES, true), num('apertureMm', 10, 2000), num('focalLengthMm', 10, 20000)],
  focuser: [bool('motorised', true), bool('rotator')],
  'timing-device': [choice('deviceType', TIMING_DEVICE_TYPES, true), num('accuracyMs', 0.001, 60000, true)],
  spectrograph: [
    choice('specType', SPECTROGRAPH_TYPES, true), num('resolvingPower', 10, 1_000_000, true), num('minNm', 100, 3000, true),
    num('maxNm', 100, 3000, true), num('linesPerMm', 10, 5000),
  ],
};

// ------------------------------------------------------------ helpers

type Raw = Record<string, unknown>;

const CONTROL = /[\u0000-\u001f\u007f]/; // single-line text
const CONTROL_LONG = /[\u0000-\u0008\u000b-\u001f\u007f]/; // notes: tab and newline allowed
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const isMissing = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates one field per its spec into `out`, recording an error in `errors` (keyed by `path`). */
function applySpec(input: Raw, spec: Spec, out: Raw, errors: FieldErrors, path = spec.key): void {
  const raw = input[spec.key];
  if (isMissing(raw)) {
    if (spec.required) errors[path] = 'required';
    return;
  }
  switch (spec.type) {
    case 'text': {
      if (typeof raw !== 'string') return void (errors[path] = 'invalid');
      const v = raw.trim();
      if ((spec.key === 'notes' ? CONTROL_LONG : CONTROL).test(v)) return void (errors[path] = 'invalid');
      if (v.length > (spec.max ?? 0)) return void (errors[path] = 'too_long');
      out[spec.key] = v;
      return;
    }
    case 'enum':
      if (typeof raw !== 'string' || !(spec.values ?? []).includes(raw)) return void (errors[path] = 'invalid');
      out[spec.key] = raw;
      return;
    case 'bool':
      if (typeof raw !== 'boolean') return void (errors[path] = 'invalid');
      out[spec.key] = raw;
      return;
    case 'num':
    case 'int': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return void (errors[path] = 'invalid');
      if (spec.type === 'int' && !Number.isInteger(raw)) return void (errors[path] = 'invalid');
      if (raw < (spec.min ?? -Infinity)) return void (errors[path] = 'too_low');
      if (raw > (spec.max ?? Infinity)) return void (errors[path] = 'too_high');
      out[spec.key] = raw;
    }
  }
}

function validateId(input: Raw, out: Raw, errors: FieldErrors): void {
  const id = input.id;
  if (isMissing(id)) return void (errors.id = 'required');
  if (typeof id !== 'string' || !ID.test(id)) return void (errors.id = 'invalid');
  out.id = id;
}

const fail = (errors: FieldErrors): Validation<never> => ({ ok: false, errors });

// ------------------------------------------------------------ items

/** Validates an inventory item (§3) of any kind; the kind decides which fields apply. */
export function validateItem(input: unknown): Validation<Item> {
  if (!isRecord(input)) return fail({ kind: 'required' });
  const kind = input.kind;
  if (isMissing(kind)) return fail({ kind: 'required' });
  if (typeof kind !== 'string' || !(ITEM_KINDS as readonly string[]).includes(kind)) return fail({ kind: 'invalid' });
  const errors: FieldErrors = {};
  const out: Raw = { kind };
  validateId(input, out, errors);
  for (const spec of [...COMMON, ...KIND_SPECS[kind as ItemKind]]) applySpec(input, spec, out, errors);

  if (kind === 'camera') {
    if (out.colour === 'osc' && out.bayer === undefined && !errors.bayer) errors.bayer = 'required';
    if (out.colour === 'mono') delete out.bayer; // a mono sensor has no Bayer pattern
  }
  if (kind === 'spectrograph' && typeof out.minNm === 'number' && typeof out.maxNm === 'number' && out.maxNm <= out.minNm) {
    errors.maxNm = 'too_low';
  }
  if (Object.keys(errors).length) return fail(errors);
  // The cast is safe: `out` holds exactly the validated fields of the chosen kind.
  return { ok: true, value: out as unknown as Item };
}

// ------------------------------------------------------------ trains

/**
 * Validates a train (§4) and its references: every slot must name an existing item of the right kind,
 * a filter in a wheel must match the wheel's size, and slot numbers must exist on the wheel.
 */
export function validateTrain(input: unknown, items: readonly Item[], sites: readonly Site[]): Validation<Train> {
  if (!isRecord(input)) return fail({ name: 'required' });
  const errors: FieldErrors = {};
  const out: Raw = {};
  validateId(input, out, errors);
  applySpec(input, text('name', EQUIPMENT_LIMITS.name, true), out, errors);
  applySpec(input, bool('unattended'), out, errors);

  const byId = new Map(items.map((i) => [i.id, i]));
  const ref = (key: keyof Train, kind: ItemKind, required: boolean, path: string = key): Item | undefined => {
    const raw = input[key];
    if (isMissing(raw)) {
      if (required) errors[path] = 'required';
      return undefined;
    }
    if (typeof raw !== 'string') return void (errors[path] = 'invalid');
    const item = byId.get(raw);
    if (!item) return void (errors[path] = 'missing_item');
    if (item.kind !== kind) return void (errors[path] = 'wrong_kind');
    out[key] = raw;
    return item;
  };

  ref('mountId', 'mount', true);
  ref('opticsId', 'optics', true);
  ref('correctorId', 'corrector', false);
  ref('cameraId', 'camera', true);
  ref('focuserId', 'focuser', false);
  ref('timingId', 'timing-device', false);
  ref('spectrographId', 'spectrograph', false);

  // Guiding: a guider plus a guide camera (a different camera from the imaging camera).
  const guider = ref('guiderId', 'guider', false);
  const guideCam = ref('guideCameraId', 'camera', false);
  if (guider && !guideCam && !errors.guideCameraId) errors.guideCameraId = 'required';
  if (guideCam && !guider && !errors.guiderId) errors.guiderId = 'required';
  if (guideCam && input.guideCameraId === input.cameraId) errors.guideCameraId = 'duplicate';

  // Filters: a wheel with slot assignments, or one fixed filter, or none.
  const wheel = ref('wheelId', 'filter-wheel', false);
  const fixed = ref('filterId', 'filter', false);
  const slotsRaw = input.wheelSlots;
  if (wheel && fixed) errors.filterId = 'invalid';
  if (!wheel && !isMissing(slotsRaw) && !errors.wheelId) errors.wheelId = 'required';
  if (wheel && !isMissing(slotsRaw)) {
    if (!isRecord(slotsRaw)) errors.wheelSlots = 'invalid';
    else {
      const slots: Record<string, string> = {};
      const entries = Object.entries(slotsRaw);
      if (wheel.kind === 'filter-wheel' && entries.length > wheel.slots) errors.wheelSlots = 'too_many';
      for (const [slot, id] of entries) {
        const path = `wheelSlots.${slot}`;
        const n = Number(slot);
        if (!/^\d+$/.test(slot) || n < 1 || (wheel.kind === 'filter-wheel' && n > wheel.slots)) {
          errors[path] = 'invalid';
          continue;
        }
        const f = typeof id === 'string' ? byId.get(id) : undefined;
        if (typeof id !== 'string' || !f) errors[path] = typeof id === 'string' ? 'missing_item' : 'invalid';
        else if (f.kind !== 'filter') errors[path] = 'wrong_kind';
        else if (wheel.kind === 'filter-wheel' && f.size !== wheel.size) errors[path] = 'size_mismatch';
        else slots[String(n)] = id;
      }
      out.wheelSlots = slots;
    }
  }

  // Site
  const siteId = input.siteId;
  if (!isMissing(siteId)) {
    if (typeof siteId !== 'string') errors.siteId = 'invalid';
    else if (!sites.some((s) => s.id === siteId)) errors.siteId = 'missing_item';
    else out.siteId = siteId;
  }

  if (Object.keys(errors).length) return fail(errors);
  return { ok: true, value: out as unknown as Train };
}

// ------------------------------------------------------------ sites

/** True for a time-zone name the runtime's Intl database knows (e.g. `Europe/London`, `UTC`). */
export function isValidTimeZone(name: string): boolean {
  if (!/^[A-Za-z0-9_+\-/]{1,64}$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Validates a site (§5). Errors for the exact location are keyed `location.latitude` and `location.longitude`. */
export function validateSite(input: unknown): Validation<Site> {
  if (!isRecord(input)) return fail({ name: 'required' });
  const errors: FieldErrors = {};
  const out: Raw = {};
  validateId(input, out, errors);
  applySpec(input, text('name', EQUIPMENT_LIMITS.name, true), out, errors);
  for (const spec of [
    bool('permanent'), num('elevationM', -500, 9000), int('bortle', 1, 9), num('sqm', 16, 22.5),
    num('seeingArcsec', 0.3, 10), num('horizonMinAltDeg', 0, 60),
  ]) applySpec(input, spec, out, errors);

  const loc = input.location;
  if (isMissing(loc)) errors.location = 'required';
  else if (!isRecord(loc)) errors.location = 'invalid';
  else {
    const o: Raw = {};
    applySpec(loc, num('latitude', -90, 90, true), o, errors, 'location.latitude');
    applySpec(loc, num('longitude', -180, 180, true), o, errors, 'location.longitude');
    if (typeof o.latitude === 'number' && typeof o.longitude === 'number') out.location = o;
  }

  const mpc = input.mpcCode;
  if (!isMissing(mpc)) {
    if (typeof mpc !== 'string' || !/^[A-Za-z0-9]{3}$/.test(mpc.trim())) errors.mpcCode = 'invalid';
    else out.mpcCode = mpc.trim().toUpperCase();
  }

  const tz = input.timeZone;
  if (isMissing(tz)) errors.timeZone = 'required';
  else if (typeof tz !== 'string' || !isValidTimeZone(tz.trim())) errors.timeZone = 'invalid';
  else out.timeZone = tz.trim();

  const horizon = input.horizon;
  if (!isMissing(horizon)) {
    const alts = isRecord(horizon) ? horizon.altitudesDeg : undefined;
    if (!Array.isArray(alts) || (alts.length !== 8 && alts.length !== 16)) errors.horizon = 'invalid';
    else if (alts.some((a) => typeof a !== 'number' || !Number.isFinite(a))) errors.horizon = 'invalid';
    else if ((alts as number[]).some((a) => a < 0)) errors.horizon = 'too_low';
    else if ((alts as number[]).some((a) => a > 90)) errors.horizon = 'too_high';
    else out.horizon = { altitudesDeg: [...(alts as number[])] };
  }

  if (Object.keys(errors).length) return fail(errors);
  return { ok: true, value: out as unknown as Site };
}

// ------------------------------------------------------------ profile

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function isIsoDate(s: unknown): s is string {
  if (typeof s !== 'string' || !ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Validates the observer profile (§5.1). Every field is optional. */
export function validateProfile(input: unknown): Validation<Profile> {
  if (!isRecord(input)) return fail({ profile: 'invalid' });
  const errors: FieldErrors = {};
  const out: Raw = {};
  applySpec(input, num('travelKm', 0, 20000), out, errors);
  applySpec(input, text('programsOther', EQUIPMENT_LIMITS.programsOther), out, errors);

  const aavso = input.aavsoCode;
  if (!isMissing(aavso)) {
    if (typeof aavso !== 'string' || !/^[A-Za-z0-9]{2,10}$/.test(aavso.trim())) errors.aavsoCode = 'invalid';
    else out.aavsoCode = aavso.trim().toUpperCase();
  }

  const programs = input.programs;
  if (!isMissing(programs)) {
    if (!Array.isArray(programs)) errors.programs = 'invalid';
    else if (programs.some((p) => typeof p !== 'string' || !(PROGRAMS as readonly string[]).includes(p))) errors.programs = 'invalid';
    else if (new Set(programs).size !== programs.length) errors.programs = 'duplicate';
    else out.programs = [...programs];
  }

  const av = input.availability;
  if (!isMissing(av)) {
    if (!isRecord(av)) errors.availability = 'invalid';
    else {
      const days = av.weekdays ?? [];
      const blackouts = av.blackouts ?? [];
      if (!Array.isArray(days) || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) errors['availability.weekdays'] = 'invalid';
      else if (new Set(days).size !== days.length) errors['availability.weekdays'] = 'duplicate';
      if (!Array.isArray(blackouts)) errors['availability.blackouts'] = 'invalid';
      else if (blackouts.length > EQUIPMENT_LIMITS.blackouts) errors['availability.blackouts'] = 'too_many';
      else if (blackouts.some((b) => !isRecord(b) || !isIsoDate(b.start) || !isIsoDate(b.end) || b.start > b.end)) {
        errors['availability.blackouts'] = 'invalid';
      }
      if (!errors['availability.weekdays'] && !errors['availability.blackouts']) {
        out.availability = {
          weekdays: [...(days as number[])].sort((a, b) => a - b),
          blackouts: (blackouts as { start: string; end: string }[]).map((b) => ({ start: b.start, end: b.end })),
        };
      }
    }
  }

  const notif = input.notifications;
  if (!isMissing(notif)) {
    if (!isRecord(notif)) errors.notifications = 'invalid';
    else if (JSON.stringify(notif).length > EQUIPMENT_LIMITS.notificationsJson) errors.notifications = 'too_long';
    else out.notifications = notif;
  }

  if (Object.keys(errors).length) return fail(errors);
  return { ok: true, value: out as unknown as Profile };
}

// ------------------------------------------------------------ display

/** "name, Brand Model (rev X)", leaving out whatever is absent. For lists and pickers. */
export function displayName(item: { name: string; brand?: string; model?: string; hwRevision?: string }): string {
  const bm = [item.brand, item.model].filter((s) => s && s.trim()).join(' ');
  return item.name + (bm ? `, ${bm}` : '') + (item.hwRevision?.trim() ? ` (rev ${item.hwRevision.trim()})` : '');
}
