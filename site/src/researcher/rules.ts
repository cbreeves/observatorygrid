// SPDX-License-Identifier: Apache-2.0
// The application form's rules, copied from api/src/lib/researcher-application.ts so the form refuses what the
// API refuses (docs/design/researcher-applications.md §5: "the same rules in the API and the form").
// rules.test.tsx runs one table of cases against this copy and checks the lists and limits still match the API's.

// ------------------------------------------------------------ choices (§2)

export const INSTITUTION_KINDS = {
  university: 'University',
  research_institute: 'Research institute',
  observatory: 'Observatory',
  government_agency: 'Government or space agency',
  company: 'Company',
  school: 'School or college',
  independent: 'Independent researcher (no institution)',
  other: 'Other',
} as const;

export const POSITIONS = {
  faculty_pi: 'Faculty / principal investigator',
  postdoc: 'Postdoctoral researcher',
  phd_student: 'PhD student',
  masters_student: "Master's student",
  undergraduate: 'Undergraduate',
  research_staff: 'Research staff or engineer',
  educator: 'Educator',
  amateur: 'Amateur or citizen scientist',
  other: 'Other',
} as const;

export const RESEARCH_AREAS = {
  exoplanets: 'Exoplanets and transits',
  variable_stars: 'Variable stars',
  small_bodies: 'Asteroids, comets and NEOs',
  occultations: 'Occultations',
  transients: 'Transients and supernovae',
  galaxies_agn: 'Galaxies and AGN',
  clusters_nebulae: 'Star clusters and nebulae',
  solar_system: 'Solar system',
  astrometry: 'Astrometry',
  spectroscopy: 'Spectroscopy',
  education_outreach: 'Education and outreach',
  other: 'Other',
} as const;

export const OBSERVATION_KINDS = {
  imaging: 'Imaging',
  time_series_photometry: 'Time-series photometry',
  spectroscopy: 'Spectroscopy',
  astrometry: 'Astrometry',
  rapid_followup: 'Rapid follow-up of alerts',
  long_baseline_monitoring: 'Long-baseline monitoring',
  not_sure: 'Not sure yet',
} as const;

/** ISO 3166-1 alpha-2 codes (officially assigned). The site supplies the names. */
export const COUNTRY_CODES: ReadonlySet<string> = new Set(
  (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
    'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
    'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
    'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
    'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
    'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
    'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
  ).split(' '),
);

// ------------------------------------------------------------ limits (§2)

export const LIMITS = {
  institution: 150,
  department: 150,
  title: 100,
  supervisor: 100,
  url: 300,
  links: 3,
  nearTermGoalsMin: 100,
  nearTermGoals: 1500,
  longTermGoals: 1500,
  notesForReviewers: 1000,
} as const;

/** The form as stored and returned. Optional fields are absent when empty. */
export interface ApplicationForm {
  institution?: string;
  institutionKind: keyof typeof INSTITUTION_KINDS;
  country: string;
  department?: string;
  institutionWebsite?: string;
  position: keyof typeof POSITIONS;
  title?: string;
  orcid?: string;
  /** Reviewers only. */
  supervisor?: string;
  links: string[];
  researchAreas: (keyof typeof RESEARCH_AREAS)[];
  nearTermGoals: string;
  longTermGoals: string;
  observationKinds: (keyof typeof OBSERVATION_KINDS)[];
  /** Reviewers only. */
  notesForReviewers?: string;
}

export const FORM_FIELDS = [
  'institution', 'institutionKind', 'country', 'department', 'institutionWebsite', 'position', 'title', 'orcid',
  'supervisor', 'links', 'researchAreas', 'nearTermGoals', 'longTermGoals', 'observationKinds', 'notesForReviewers',
] as const satisfies readonly (keyof ApplicationForm)[];

/** Fields shown to observers once approved (👁, §2, §9.1). Everything else is reviewers only. */
export const OBSERVER_FIELDS = [
  'institution', 'institutionKind', 'country', 'department', 'institutionWebsite', 'position', 'title', 'orcid',
  'links', 'researchAreas', 'nearTermGoals', 'longTermGoals', 'observationKinds',
] as const satisfies readonly (keyof ApplicationForm)[];

/** Field name → error code (`required`, `too_long`, `too_short`, `invalid`, `too_many`, `duplicate`). */
export type FieldErrors = Partial<Record<(typeof FORM_FIELDS)[number], string>>;

export type ValidationResult = { ok: true; form: ApplicationForm } | { ok: false; errors: FieldErrors };

// ------------------------------------------------------------ single-value rules

/** True for a 16-character ORCID iD (`0000-0002-1825-0097`) whose check character is right (ISO 7064 11,2). */
export function isValidOrcid(value: string): boolean {
  if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(value)) return false;
  const digits = value.replaceAll('-', '');
  let total = 0;
  for (const ch of digits.slice(0, 15)) total = (total + Number(ch)) * 2;
  const result = (12 - (total % 11)) % 11;
  return digits[15] === (result === 10 ? 'X' : String(result));
}

/** An absolute `https://` URL with a host and no credentials, at most LIMITS.url characters. */
export function isValidHttpsUrl(value: string): boolean {
  if (value.length > LIMITS.url || !/^https:\/\//i.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.length > 0 && url.hostname.includes('.') && !url.username && !url.password;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------ the whole form

// No control characters other than tab and newline (in the long fields).
const CONTROL_SHORT = /[\u0000-\u001f\u007f]/;
const CONTROL_LONG = /[\u0000-\u0008\u000b-\u001f\u007f]/;

/**
 * Validates and normalizes the form (trimmed text, empty optional fields
 * dropped, an ORCID's `x` upper-cased). Unknown keys in `input` are ignored.
 * Returns every field's error at once, for the form.
 */
export function validateApplication(input: Record<string, unknown>): ValidationResult {
  const errors: FieldErrors = {};
  const form: Partial<ApplicationForm> = {};

  const text = (key: (typeof FORM_FIELDS)[number], opts: { required: boolean; max: number; min?: number; long?: boolean }) => {
    const raw = input[key];
    if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) {
      if (opts.required) errors[key] = 'required';
      return undefined;
    }
    if (typeof raw !== 'string') return void (errors[key] = 'invalid');
    const value = raw.trim();
    if ((opts.long ? CONTROL_LONG : CONTROL_SHORT).test(value)) return void (errors[key] = 'invalid');
    if (value.length > opts.max) return void (errors[key] = 'too_long');
    if (opts.min !== undefined && value.length < opts.min) return void (errors[key] = 'too_short');
    return value;
  };

  const choice = <T extends string>(key: (typeof FORM_FIELDS)[number], options: Record<T, string>): T | undefined => {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === '') return void (errors[key] = 'required');
    if (typeof raw !== 'string' || !Object.hasOwn(options, raw)) return void (errors[key] = 'invalid');
    return raw as T;
  };

  const list = (key: (typeof FORM_FIELDS)[number], max: number, ok: (v: string) => boolean): string[] | undefined => {
    const raw = input[key];
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) return void (errors[key] = 'invalid');
    if (raw.length > max) return void (errors[key] = 'too_many');
    const values: string[] = [];
    for (const v of raw) {
      if (typeof v !== 'string') return void (errors[key] = 'invalid');
      const value = v.trim();
      if (!value) continue;
      if (!ok(value)) return void (errors[key] = 'invalid');
      if (values.includes(value)) return void (errors[key] = 'duplicate');
      values.push(value);
    }
    return values;
  };

  // About your institution
  form.institutionKind = choice('institutionKind', INSTITUTION_KINDS);
  // Independent researchers: the name becomes "Affiliation, if any" and is optional.
  form.institution = text('institution', { required: form.institutionKind !== 'independent', max: LIMITS.institution });
  const country = input.country;
  if (country === undefined || country === null || country === '') errors.country = 'required';
  else if (typeof country !== 'string' || !COUNTRY_CODES.has(country)) errors.country = 'invalid';
  else form.country = country;
  form.department = text('department', { required: false, max: LIMITS.department });
  const website = text('institutionWebsite', { required: false, max: LIMITS.url });
  if (website !== undefined && !isValidHttpsUrl(website)) errors.institutionWebsite = 'invalid';
  else form.institutionWebsite = website;

  // About you
  form.position = choice('position', POSITIONS);
  form.title = text('title', { required: false, max: LIMITS.title });
  const orcid = text('orcid', { required: false, max: 19 });
  if (orcid !== undefined) {
    const normalized = orcid.toUpperCase();
    if (isValidOrcid(normalized)) form.orcid = normalized;
    else errors.orcid = 'invalid';
  }
  form.supervisor = text('supervisor', { required: false, max: LIMITS.supervisor });
  form.links = list('links', LIMITS.links, isValidHttpsUrl);

  // Your research
  const areas = list('researchAreas', Object.keys(RESEARCH_AREAS).length, (v) => Object.hasOwn(RESEARCH_AREAS, v));
  if (areas !== undefined && areas.length === 0) errors.researchAreas = 'required';
  form.researchAreas = areas as ApplicationForm['researchAreas'] | undefined;
  form.nearTermGoals = text('nearTermGoals', { required: true, max: LIMITS.nearTermGoals, min: LIMITS.nearTermGoalsMin, long: true });
  form.longTermGoals = text('longTermGoals', { required: true, max: LIMITS.longTermGoals, long: true });
  form.observationKinds = list('observationKinds', Object.keys(OBSERVATION_KINDS).length, (v) =>
    Object.hasOwn(OBSERVATION_KINDS, v),
  ) as ApplicationForm['observationKinds'] | undefined;
  form.notesForReviewers = text('notesForReviewers', { required: false, max: LIMITS.notesForReviewers, long: true });

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  // Drop absent optional fields, so stored items carry no undefined attributes.
  const clean = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== undefined));
  return { ok: true, form: clean as unknown as ApplicationForm };
}
