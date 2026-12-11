// SPDX-License-Identifier: Apache-2.0
// The request wizard's form state: every number is typed text until it is built into a RequestInput and checked
// with shared/requests' validateRequest (the same rules as the API). Errors are keyed by the validator's paths.
import { FILTER_KINDS, TIMING_CLASSES } from '../../../shared/equipment';
import {
  REQUIREMENT_KEYS, TEMPLATES, validateRequest,
  type Requirement, type RequirementKey, type RequestInput, type ScienceCase, type Strength, type TimeMode,
} from '../../../shared/requests';
import { degText, parseDec, parsePath, parseRa } from './coords';

export interface TargetForm {
  name: string; ra: string; dec: string; magMin: string; magMax: string; band: string; motion: string; notes: string;
  /** One "label | https://…" per line. */
  links: string;
}
export interface ReqForm { key: RequirementKey; strength: Strength; v: Record<string, string>; kinds: string[] }
export interface Form {
  scienceCase: ScienceCase;
  /** Custom requests only: measure a light curve (photometry.md decision 1). Ignored for every other case. */
  photometry: boolean;
  title: string; summary: string; programName: string; programUrl: string;
  creditKind: string; creditDetail: string; extKind: string; extUrl: string; formatNotes: string;
  reportBy: string; observersWanted: string; priority: string;
  targets: TargetForm[];
  timeMode: TimeMode;
  windows: { start: string; end: string }[];
  minContinuousMin: string;
  startDate: string; endDate: string; cadenceKind: string; everyMin: string; minNights: string; minMinutesPerNight: string;
  withinHours: string; untilUtc: string;
  minAltitudeDeg: string; maxAirmass: string; darkness: string; moonMinSepDeg: string; moonMaxIllumPct: string;
  pathText: string; halfWidthKm: string; uncertaintyKm: string;
  latMin: string; latMax: string; lonMin: string; lonMax: string;
  requirements: ReqForm[];
}

export const STEPS = [
  { id: 'case', label: 'Science case' },
  { id: 'basics', label: 'Basics' },
  { id: 'targets', label: 'Targets' },
  { id: 'time', label: 'Time' },
  { id: 'requirements', label: 'Requirements' },
  { id: 'review', label: 'Review' },
] as const;

// ------------------------------------------------------------ requirement descriptions

export interface ReqField { k: string; label: string; unit?: string; select?: readonly string[]; optional?: boolean }
export interface ReqInfo { label: string; help: string; fields: ReqField[] }

const flag = (label: string, help: string): ReqInfo => ({ label, help, fields: [] });

export const REQ_INFO: Record<RequirementKey, ReqInfo> = {
  visibility: flag('Visibility', 'Always checked: the target must be high enough, in the dark, with the Moon constraints met, for long enough. It cannot be removed.'),
  filters: { label: 'Filters', help: 'The filters the observer must have: any of them, or all of them.', fields: [{ k: 'match', label: 'Match', select: ['any-of', 'all-of'] }] },
  mono: flag('Monochrome camera', 'A colour (one-shot) camera mixes the filter bands; photometry wants mono.'),
  imageScale: { label: 'Image scale', help: 'Arcseconds per pixel of the observer’s train: give a minimum, a maximum, or both.', fields: [
    { k: 'minArcsecPerPx', label: 'At least', unit: '″/px', optional: true }, { k: 'maxArcsecPerPx', label: 'At most', unit: '″/px', optional: true }] },
  fovMin: { label: 'Field of view', help: 'The shorter side of the field, wide enough to hold comparison stars.', fields: [{ k: 'arcmin', label: 'At least', unit: '′' }] },
  apertureMin: { label: 'Aperture', help: 'The smallest telescope aperture that is useful.', fields: [{ k: 'mm', label: 'At least', unit: 'mm' }] },
  limitingMag: { label: 'Limiting magnitude', help: 'The faintest star (V) the train must reach; an estimate within 0.5 mag of this counts as borderline.', fields: [{ k: 'mag', label: 'Faintest', unit: 'mag' }] },
  timing: { label: 'Time accuracy', help: 'How well frames are timestamped: PC clock (NTP), GPS-disciplined PC, or GPS-stamped frames.', fields: [
    { k: 'minClass', label: 'At least', select: TIMING_CLASSES.filter((c) => c !== 'none') }, { k: 'maxMs', label: 'Accuracy of', unit: 'ms or better', optional: true }] },
  maxExposure: { label: 'Shortest exposure', help: 'The longest exposure the science allows: the camera must be able to expose this briefly.', fields: [{ k: 's', label: 'At most', unit: 's' }] },
  frameRate: { label: 'Frame rate', help: 'Frames per second the camera must reach (in a region of interest, if it has one).', fields: [{ k: 'fps', label: 'At least', unit: 'fps' }] },
  globalShutter: flag('Global shutter', 'A global shutter exposes every row at once, which matters for fast events.'),
  video: flag('Video mode', 'The camera can record video or high-rate frame sequences.'),
  spectroscopy: { label: 'Spectrograph', help: 'A spectrograph with this resolving power, covering this wavelength range.', fields: [
    { k: 'minResolvingPower', label: 'Resolving power R at least' }, { k: 'minNm', label: 'From', unit: 'nm', optional: true }, { k: 'maxNm', label: 'To', unit: 'nm', optional: true }] },
  nonSidereal: flag('Non-sidereal tracking', 'The mount can follow a moving object (asteroid, comet). Make it hard for fast movers.'),
  autoguiding: flag('Autoguiding', 'The train has a guider, for long exposures and slits.'),
  unattended: flag('Unattended operation', 'The observatory can run on its own, so a night can be covered without the observer present.'),
  skyQuality: { label: 'Sky quality', help: 'Dark enough skies: a Bortle class at most, an SQM reading at least, or both.', fields: [
    { k: 'bortleMax', label: 'Bortle class at most', optional: true }, { k: 'sqmMin', label: 'SQM at least', unit: 'mag/arcsec²', optional: true }] },
  mpcCode: flag('MPC observatory code', 'The site has a Minor Planet Center code, needed to report astrometry.'),
  aavsoCode: flag('AAVSO observer code', 'The observer has an AAVSO observer code, needed to submit to AAVSO.'),
  occultationPath: flag('Occultation path', 'The site is inside the path (give the centre line and half-width in the Time step), or within the observer’s travel distance of it.'),
  region: flag('Region', 'The site is inside a latitude/longitude box (give the box in the Time step).'),
  availability: flag('Availability', 'The observer’s usual nights and blackout dates fit. Ranking only: it cannot be hard.'),
};

// ------------------------------------------------------------ building a form

const s = (x: unknown): string => (x === undefined || x === null ? '' : String(x));

export function emptyTarget(): TargetForm {
  return { name: '', ra: '', dec: '', magMin: '', magMax: '', band: '', motion: '', notes: '', links: '' };
}

export function reqForm(r: Requirement): ReqForm {
  const value = r.value as unknown as Record<string, unknown> | true;
  const v: Record<string, string> = {};
  let kinds: string[] = [];
  if (typeof value === 'object') {
    for (const [k, x] of Object.entries(value)) {
      if (Array.isArray(x)) kinds = x.map(String);
      else v[k] = s(x);
    }
  }
  return { key: r.key, strength: r.strength, v, kinds };
}

/** A fresh form for a science case: the template's defaults (docs/design/science-requests.md §4). */
export function newForm(scienceCase: ScienceCase): Form {
  const t = TEMPLATES[scienceCase];
  const c = t.constraints;
  return {
    scienceCase,
    photometry: false,
    title: '', summary: '', programName: '', programUrl: '', creditKind: 'acknowledgement', creditDetail: '', extKind: '', extUrl: '',
    formatNotes: '', reportBy: '', observersWanted: s(t.observersWanted), priority: 'normal',
    targets: [emptyTarget()],
    timeMode: t.time.mode,
    windows: [{ start: '', end: '' }], minContinuousMin: '',
    startDate: '', endDate: '', cadenceKind: t.time.cadence ?? 'nightly', everyMin: '', minNights: '1', minMinutesPerNight: '',
    withinHours: s(t.time.withinHours ?? 24), untilUtc: '',
    minAltitudeDeg: s(c.minAltitudeDeg), maxAirmass: s(c.maxAirmass), darkness: c.darkness, moonMinSepDeg: s(c.moonMinSepDeg), moonMaxIllumPct: s(c.moonMaxIllumPct),
    pathText: '', halfWidthKm: '', uncertaintyKm: '', latMin: '', latMax: '', lonMin: '', lonMax: '',
    requirements: structuredClone(t.requirements).map(reqForm),
  };
}

/** A stored request (as the owner sees it) back into form text. */
export function toForm(r: RequestInput): Form {
  const f = newForm(r.scienceCase);
  const t = r.time;
  const path = r.location?.path;
  const region = r.location?.region;
  return {
    ...f,
    photometry: r.photometry === true,
    title: r.title, summary: r.summary, programName: r.program?.name ?? '', programUrl: r.program?.url ?? '',
    creditKind: r.credit.kind, creditDetail: r.credit.detail ?? '', extKind: r.delivery.externalReport?.kind ?? '', extUrl: r.delivery.externalReport?.url ?? '',
    formatNotes: r.delivery.formatNotes ?? '', reportBy: r.reportBy ?? '', observersWanted: s(r.observersWanted), priority: r.priority,
    targets: r.targets.map((x) => ({
      name: x.name, ra: degText(x.raDeg), dec: degText(x.decDeg), magMin: s(x.magMin), magMax: s(x.magMax), band: x.band ?? '', motion: s(x.motionArcsecPerMin),
      notes: x.notes ?? '', links: (x.links ?? []).map((l) => `${l.label} | ${l.url}`).join('\n'),
    })),
    timeMode: t.mode,
    windows: t.mode === 'windows' ? t.windows.map((w) => ({ start: w.startUtc.slice(0, 16), end: w.endUtc.slice(0, 16) })) : f.windows,
    minContinuousMin: t.mode === 'windows' ? s(t.minContinuousMin) : '',
    startDate: t.mode === 'campaign' ? t.startDate : '', endDate: t.mode === 'campaign' ? t.endDate : '',
    cadenceKind: t.mode === 'campaign' ? t.cadence.kind : f.cadenceKind, everyMin: t.mode === 'campaign' && t.cadence.kind === 'interval' ? s(t.cadence.everyMin) : '',
    minNights: t.mode === 'campaign' ? s(t.minNights) : '1', minMinutesPerNight: t.mode === 'campaign' ? s(t.minMinutesPerNight) : '',
    withinHours: t.mode === 'asap' ? s(t.withinHours) : f.withinHours, untilUtc: t.mode === 'asap' ? t.untilUtc.slice(0, 16) : '',
    minAltitudeDeg: s(r.constraints.minAltitudeDeg), maxAirmass: s(r.constraints.maxAirmass), darkness: r.constraints.darkness,
    moonMinSepDeg: s(r.constraints.moonMinSepDeg), moonMaxIllumPct: s(r.constraints.moonMaxIllumPct),
    pathText: (path?.centreLine ?? []).map((p) => `${p.lat}, ${p.lon}`).join('\n'), halfWidthKm: s(path?.halfWidthKm), uncertaintyKm: s(path?.uncertaintyKm),
    latMin: s(region?.latMin), latMax: s(region?.latMax), lonMin: s(region?.lonMin), lonMax: s(region?.lonMax),
    requirements: r.requirements.filter((q) => q.key !== 'visibility').map(reqForm),
  };
}

// ------------------------------------------------------------ building the request

/** Text → number: empty is "not given" (undefined); anything that isn't a plain number is NaN (invalid). */
const num = (x: string): number | undefined => {
  const t = x.trim();
  if (!t) return undefined;
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t) ? Number(t) : NaN;
};
const str = (x: string): string | undefined => x.trim() || undefined;
/** UTC text ("2027-03-04T21:30" or with a space) → ISO instant text; left as typed when it doesn't parse, for the validator to refuse. */
const instant = (x: string): string => {
  const t = x.trim().replace(' ', 'T');
  if (!t) return '';
  return /Z$/i.test(t) ? t : `${t}Z`;
};

function reqValue(q: ReqForm): unknown {
  const info = REQ_INFO[q.key];
  if (q.key === 'filters') return { match: q.v.match || 'any-of', kinds: q.kinds };
  if (info.fields.length === 0) return true;
  const out: Record<string, unknown> = {};
  for (const f of info.fields) {
    const raw = q.v[f.k] ?? (f.select ? f.select[0] : '');
    if (f.select) out[f.k] = raw;
    else if (raw.trim() !== '' || !f.optional) out[f.k] = num(raw);
  }
  return out;
}

export type FormErrors = Record<string, string>;

const MESSAGES: Record<string, string> = {
  required: 'This is required.', invalid: 'This is not valid.', too_long: 'This is too long.', too_low: 'This is too low.',
  too_high: 'This is too high.', too_many: 'There are too many.', duplicate: 'This is repeated.', not_allowed: 'This is not allowed here.',
};

function messageFor(path: string, code: string): string {
  if (/\.raDeg$/.test(path) && code !== 'required') return 'Use degrees (150.25) or hours (10h 01m 00s), from 0 up to 360°.';
  if (/\.decDeg$/.test(path) && code !== 'required') return 'Use degrees (−12.5) or degrees-minutes-seconds (−12 30 00), from −90 to 90.';
  if (/magMax$/.test(path) && code === 'too_low') return 'The faint limit must not be brighter than the bright limit.';
  if (/^time\.windows\.\d+\.endUtc$/.test(path) && code === 'too_low') return 'The end must be after the start.';
  if (path === 'time.minNights' && code === 'too_high') return 'More nights than the date range holds.';
  if (/\.(startUtc|endUtc|untilUtc)$/.test(path) && code === 'invalid') return 'Use UTC, like 2027-03-04T21:30.';
  return MESSAGES[code] ?? 'This is not valid.';
}

export interface Built {
  input: unknown;
  /** Problems the form itself found (a path line that is not a pair, a link without a label). */
  own: FormErrors;
}

/** The request the form describes, as the plain object the API takes. Not yet validated. */
export function buildInput(f: Form): Built {
  const own: FormErrors = {};
  const listed = (k: RequirementKey) => f.requirements.some((q) => q.key === k);
  const targets = f.targets.map((t, i) => {
    const links = t.links.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, j) => {
      const [label, ...rest] = l.split('|');
      const url = rest.join('|').trim();
      if (!rest.length) own[`targets.${i}.links.${j}.url`] = 'Write each link as: label | https://…';
      return { label: label.trim(), url: rest.length ? url : l };
    });
    return {
      name: t.name, raDeg: t.ra.trim() ? parseRa(t.ra) : undefined, decDeg: t.dec.trim() ? parseDec(t.dec) : undefined,
      magMin: num(t.magMin), magMax: num(t.magMax), band: str(t.band), motionArcsecPerMin: num(t.motion), notes: str(t.notes),
      links: links.length ? links : undefined,
    };
  });

  let time: unknown;
  if (f.timeMode === 'windows') {
    time = { mode: 'windows', windows: f.windows.map((w) => ({ startUtc: instant(w.start), endUtc: instant(w.end) })), minContinuousMin: num(f.minContinuousMin) };
  } else if (f.timeMode === 'campaign') {
    time = {
      mode: 'campaign', startDate: f.startDate.trim(), endDate: f.endDate.trim(),
      cadence: f.cadenceKind === 'interval' ? { kind: 'interval', everyMin: num(f.everyMin) } : { kind: 'nightly' },
      minNights: num(f.minNights), minMinutesPerNight: num(f.minMinutesPerNight),
    };
  } else {
    time = { mode: 'asap', withinHours: num(f.withinHours), untilUtc: instant(f.untilUtc) };
  }

  let path: unknown;
  if (listed('occultationPath')) {
    const p = parsePath(f.pathText);
    if (p.badLines.length) own['location.path.centreLine'] = `Line ${p.badLines.join(', ')}: write latitude, longitude (degrees), one pair per line.`;
    else if (!p.points.length) own['location.path.centreLine'] = 'Paste the centre line: one “latitude, longitude” pair per line.';
    path = { centreLine: p.points, halfWidthKm: num(f.halfWidthKm), uncertaintyKm: num(f.uncertaintyKm) };
  }
  let region: unknown;
  if (listed('region')) region = { latMin: num(f.latMin), latMax: num(f.latMax), lonMin: num(f.lonMin), lonMax: num(f.lonMax) };

  const input = {
    title: f.title, scienceCase: f.scienceCase, summary: f.summary,
    photometry: f.scienceCase === 'custom' && f.photometry ? true : undefined,
    program: f.programName.trim() || f.programUrl.trim() ? { name: f.programName, url: str(f.programUrl) } : undefined,
    credit: { kind: f.creditKind, detail: str(f.creditDetail) },
    delivery: { externalReport: f.extKind ? { kind: f.extKind, url: str(f.extUrl) } : undefined, formatNotes: str(f.formatNotes) },
    reportBy: str(f.reportBy), observersWanted: num(f.observersWanted), priority: f.priority,
    targets, time,
    constraints: {
      minAltitudeDeg: num(f.minAltitudeDeg), maxAirmass: num(f.maxAirmass), darkness: f.darkness,
      moonMinSepDeg: num(f.moonMinSepDeg), moonMaxIllumPct: num(f.moonMaxIllumPct),
    },
    location: path || region ? { path, region } : undefined,
    requirements: f.requirements.map((q) => ({ key: q.key, value: reqValue(q), strength: q.strength })),
  };
  return { input, own };
}

export interface Checked { ok: boolean; errors: FormErrors; value?: RequestInput }

/** Builds and validates the form with the shared rules; errors are messages keyed by path. */
export function checkForm(f: Form, now: number = Date.now()): Checked {
  const { input, own } = buildInput(f);
  // JSON drops undefined ("not given"); a NaN (text that is not a number) becomes a string, which the validator refuses as invalid.
  const plain: unknown = JSON.parse(JSON.stringify(input, (_k, x) => (typeof x === 'number' && !Number.isFinite(x) ? 'not a number' : x)));
  const v = validateRequest(plain, now);
  const errors: FormErrors = {};
  if (!v.ok) {
    for (const [path, code] of Object.entries(v.errors)) {
      // The path and box have their own messages here (the requirement is in a later step than its data).
      if (/^requirements\.\d+\.key$/.test(path) && code === 'not_allowed') continue;
      errors[path] = messageFor(path, code);
    }
  }
  for (const [path, msg] of Object.entries(own)) errors[path] = msg;
  if (Object.keys(errors).length === 0 && v.ok) return { ok: true, errors, value: v.value };
  return { ok: false, errors };
}

/** The wizard step (index into STEPS) that holds a field. */
export function stepOf(path: string): number {
  if (path === 'scienceCase' || path === 'photometry') return 0;
  if (path.startsWith('targets')) return 2;
  if (path.startsWith('time') || path.startsWith('constraints') || path.startsWith('location')) return 3;
  if (path.startsWith('requirements')) return 4;
  return 1;
}

export const fieldId = (path: string): string => `f-${path.replace(/\./g, '-')}`;

const SEGMENTS: Record<string, string> = {
  title: 'Title', summary: 'Summary', photometry: 'Photometry', name: 'Name', url: 'Link', detail: 'Detail', kind: 'Kind',
  formatNotes: 'Format notes', reportBy: 'Report by', observersWanted: 'Observers wanted', priority: 'Priority',
  raDeg: 'Right ascension', decDeg: 'Declination', magMin: 'Brightest magnitude', magMax: 'Faintest magnitude', band: 'Band', motionArcsecPerMin: 'Motion',
  notes: 'Notes', startUtc: 'Start', endUtc: 'End', untilUtc: 'Until', withinHours: 'Start within', minContinuousMin: 'Continuous coverage',
  startDate: 'First night', endDate: 'Last night', everyMin: 'Interval', minNights: 'Nights needed', minMinutesPerNight: 'Minutes per night',
  minAltitudeDeg: 'Minimum altitude', maxAirmass: 'Maximum airmass', darkness: 'Darkness', moonMinSepDeg: 'Moon separation', moonMaxIllumPct: 'Moon illumination',
  centreLine: 'Path centre line', halfWidthKm: 'Path half-width', uncertaintyKm: 'Path uncertainty', latMin: 'South edge', latMax: 'North edge', lonMin: 'West edge', lonMax: 'East edge',
  match: 'Match', kinds: 'Filters', targets: 'Targets', windows: 'Windows', requirements: 'Requirements', strength: 'Strength',
};

/** A short label for a path, for the review's error list: "Target 2: Declination". */
export function labelOf(path: string, f?: Form): string {
  const parts = path.split('.');
  let prefix = '';
  const out: string[] = [];
  parts.forEach((p, i) => {
    if (/^\d+$/.test(p)) return;
    const n = /^\d+$/.test(parts[i + 1] ?? '') ? Number(parts[i + 1]) + 1 : undefined;
    if (p === 'targets' && n) prefix = `Target ${n}: `;
    else if (p === 'windows' && n) prefix = `Window ${n}: `;
    else if (p === 'requirements' && n) {
      const q = f?.requirements[n - 1];
      prefix = `${q ? REQ_INFO[q.key].label : `Requirement ${n}`}: `;
    } else if (p === 'links' && n) prefix += `link ${n} `;
    else if (!['time', 'location', 'path', 'region', 'constraints', 'value'].includes(p)) out.push(SEGMENTS[p] ?? p);
  });
  return prefix + (out.join(' ') || 'Value');
}

export const ADDABLE_REQUIREMENTS = REQUIREMENT_KEYS.filter((k) => k !== 'visibility');
export { FILTER_KINDS };
