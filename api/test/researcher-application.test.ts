import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  type ApplicationState,
  canEdit,
  canSubmitAfter,
  canSubmitNew,
  COUNTRY_CODES,
  FORM_FIELDS,
  isBanned,
  isValidHttpsUrl,
  isValidOrcid,
  LIMITS,
  nextSteps,
  OBSERVER_FIELDS,
  validateApplication,
} from '../src/lib/researcher-application.ts';

const NEAR = 'Time-series photometry of short-period eclipsing binaries to refine their ephemerides, with a 0.4 m telescope.';

/** A complete, valid form with only the required fields. */
function minimalForm(): Record<string, unknown> {
  return {
    institution: 'University of Somewhere',
    institutionKind: 'university',
    country: 'GB',
    position: 'phd_student',
    researchAreas: ['variable_stars'],
    nearTermGoals: NEAR,
    longTermGoals: 'A thesis on binary star evolution.',
  };
}

function errorsOf(input: Record<string, unknown>) {
  const result = validateApplication(input);
  return result.ok ? {} : result.errors;
}

function with_(changes: Record<string, unknown>) {
  return { ...minimalForm(), ...changes };
}

// ------------------------------------------------------------ the whole form

test('a minimal form is valid; links and observation kinds default to empty lists', () => {
  const result = validateApplication(minimalForm());
  assert.ok(result.ok);
  assert.deepEqual(result.form, { ...minimalForm(), links: [], observationKinds: [] });
});

test('a complete form is valid and normalized (trimmed, empty optional fields dropped, ORCID upper-cased)', () => {
  const result = validateApplication({
    ...minimalForm(),
    institution: '  University of Somewhere  ',
    department: 'Astrophysics group',
    institutionWebsite: 'https://www.example.ac.uk/',
    title: '',
    orcid: '0000-0002-1694-233x',
    supervisor: '   ',
    links: ['https://arxiv.org/a/someone_1', ' https://www.aavso.org/observer/XYZ ', ''],
    observationKinds: ['time_series_photometry', 'imaging'],
    notesForReviewers: 'Line one.\nLine two.',
    unknownField: 'ignored',
  });
  assert.ok(result.ok);
  assert.equal(result.form.institution, 'University of Somewhere');
  assert.equal(result.form.orcid, '0000-0002-1694-233X');
  assert.ok(!('title' in result.form));
  assert.ok(!('supervisor' in result.form));
  assert.ok(!('unknownField' in result.form));
  assert.deepEqual(result.form.links, ['https://arxiv.org/a/someone_1', 'https://www.aavso.org/observer/XYZ']);
  assert.equal(result.form.notesForReviewers, 'Line one.\nLine two.');
});

test('every error is returned at once', () => {
  assert.deepEqual(errorsOf({}), {
    institutionKind: 'required',
    institution: 'required',
    country: 'required',
    position: 'required',
    researchAreas: 'required',
    nearTermGoals: 'required',
    longTermGoals: 'required',
  });
});

for (const field of ['institutionKind', 'institution', 'country', 'position', 'nearTermGoals', 'longTermGoals']) {
  test(`${field} is required`, () => {
    for (const empty of [undefined, null, '', '   ']) {
      if (empty === '   ' && ['institutionKind', 'country', 'position'].includes(field)) continue;
      assert.deepEqual(errorsOf(with_({ [field]: empty })), { [field]: 'required' }, String(empty));
    }
  });
}

test('at least one research area is required', () => {
  assert.deepEqual(errorsOf(with_({ researchAreas: [] })), { researchAreas: 'required' });
  assert.deepEqual(errorsOf(with_({ researchAreas: undefined })), { researchAreas: 'required' });
  assert.deepEqual(errorsOf(with_({ researchAreas: [''] })), { researchAreas: 'required' });
});

test('independent researchers may leave the institution (affiliation) empty; others may not', () => {
  assert.deepEqual(errorsOf(with_({ institutionKind: 'independent', institution: '' })), {});
  assert.deepEqual(errorsOf(with_({ institutionKind: 'independent', institution: 'Backyard Observatory' })), {});
  assert.deepEqual(errorsOf(with_({ institutionKind: 'other', institution: '' })), { institution: 'required' });
  // Still limited in length when given.
  assert.deepEqual(errorsOf(with_({ institutionKind: 'independent', institution: 'x'.repeat(151) })), { institution: 'too_long' });
});

// ------------------------------------------------------------ lengths

const MAX_LENGTHS: [string, number][] = [
  ['institution', LIMITS.institution],
  ['department', LIMITS.department],
  ['title', LIMITS.title],
  ['supervisor', LIMITS.supervisor],
  ['nearTermGoals', LIMITS.nearTermGoals],
  ['longTermGoals', LIMITS.longTermGoals],
  ['notesForReviewers', LIMITS.notesForReviewers],
];

test('the limits are those of the design', () => {
  assert.deepEqual(Object.fromEntries(MAX_LENGTHS), {
    institution: 150, department: 150, title: 100, supervisor: 100, nearTermGoals: 1500, longTermGoals: 1500, notesForReviewers: 1000,
  });
  assert.equal(LIMITS.nearTermGoalsMin, 100);
  assert.equal(LIMITS.links, 3);
});

for (const [field, max] of MAX_LENGTHS) {
  test(`${field} is at most ${max} characters`, () => {
    assert.deepEqual(errorsOf(with_({ [field]: 'a'.repeat(max) })), {});
    assert.deepEqual(errorsOf(with_({ [field]: 'a'.repeat(max + 1) })), { [field]: 'too_long' });
    // Surrounding white space does not count.
    assert.deepEqual(errorsOf(with_({ [field]: `  ${'a'.repeat(max)}  ` })), {});
  });
}

test('near-term goals are at least 100 characters', () => {
  assert.deepEqual(errorsOf(with_({ nearTermGoals: 'a'.repeat(100) })), {});
  assert.deepEqual(errorsOf(with_({ nearTermGoals: 'a'.repeat(99) })), { nearTermGoals: 'too_short' });
  assert.deepEqual(errorsOf(with_({ nearTermGoals: ` ${'a'.repeat(99)}  ` })), { nearTermGoals: 'too_short' });
});

test('text fields must be strings without control characters; long fields may hold new lines', () => {
  assert.deepEqual(errorsOf(with_({ institution: 42 })), { institution: 'invalid' });
  assert.deepEqual(errorsOf(with_({ title: ['a'] })), { title: 'invalid' });
  assert.deepEqual(errorsOf(with_({ institution: 'A\nB' })), { institution: 'invalid' });
  assert.deepEqual(errorsOf(with_({ supervisor: 'A\u0000B' })), { supervisor: 'invalid' });
  assert.deepEqual(errorsOf(with_({ longTermGoals: 'First.\n\nSecond.\tTabbed.' })), {});
  assert.deepEqual(errorsOf(with_({ longTermGoals: 'Bell\u0007' })), { longTermGoals: 'invalid' });
});

// ------------------------------------------------------------ choices

test('kind, position and country must be one of the listed values', () => {
  assert.deepEqual(errorsOf(with_({ institutionKind: 'castle' })), { institutionKind: 'invalid' });
  assert.deepEqual(errorsOf(with_({ institutionKind: 'toString' })), { institutionKind: 'invalid' });
  assert.deepEqual(errorsOf(with_({ position: 'wizard' })), { position: 'invalid' });
  assert.deepEqual(errorsOf(with_({ position: 3 })), { position: 'invalid' });
  assert.deepEqual(errorsOf(with_({ country: 'XX' })), { country: 'invalid' });
  assert.deepEqual(errorsOf(with_({ country: 'gb' })), { country: 'invalid' });
  assert.deepEqual(errorsOf(with_({ country: 'GBR' })), { country: 'invalid' });
  for (const kind of ['university', 'research_institute', 'observatory', 'government_agency', 'company', 'school', 'independent', 'other']) {
    assert.deepEqual(errorsOf(with_({ institutionKind: kind, institution: 'X' })), {}, kind);
  }
  for (const position of ['faculty_pi', 'postdoc', 'phd_student', 'masters_student', 'undergraduate', 'research_staff', 'educator', 'amateur', 'other']) {
    assert.deepEqual(errorsOf(with_({ position })), {}, position);
  }
});

test('the country list is ISO 3166-1 alpha-2', () => {
  assert.equal(COUNTRY_CODES.size, 249);
  for (const code of COUNTRY_CODES) assert.match(code, /^[A-Z]{2}$/);
  for (const code of ['US', 'GB', 'DE', 'JP', 'ZA', 'CL', 'AU']) assert.ok(COUNTRY_CODES.has(code), code);
});

test('research areas and observation kinds are lists of listed values, without repeats', () => {
  assert.deepEqual(errorsOf(with_({ researchAreas: ['exoplanets', 'astrology'] })), { researchAreas: 'invalid' });
  assert.deepEqual(errorsOf(with_({ researchAreas: 'exoplanets' })), { researchAreas: 'invalid' });
  assert.deepEqual(errorsOf(with_({ researchAreas: ['exoplanets', 'exoplanets'] })), { researchAreas: 'duplicate' });
  assert.deepEqual(errorsOf(with_({ observationKinds: ['imaging', 'radio'] })), { observationKinds: 'invalid' });
  assert.deepEqual(errorsOf(with_({ observationKinds: [1] })), { observationKinds: 'invalid' });
  const all = ['exoplanets', 'variable_stars', 'small_bodies', 'occultations', 'transients', 'galaxies_agn', 'clusters_nebulae',
    'solar_system', 'astrometry', 'spectroscopy', 'education_outreach', 'other'];
  assert.deepEqual(errorsOf(with_({ researchAreas: all })), {});
  assert.deepEqual(errorsOf(with_({ researchAreas: [...all, 'other'] })), { researchAreas: 'too_many' });
  const kinds = ['imaging', 'time_series_photometry', 'spectroscopy', 'astrometry', 'rapid_followup', 'long_baseline_monitoring', 'not_sure'];
  assert.deepEqual(errorsOf(with_({ observationKinds: kinds })), {});
});

// ------------------------------------------------------------ URLs

test('URLs must be https:// with a host and no credentials', () => {
  for (const ok of ['https://example.org', 'https://www.example.ac.uk/group/page?x=1#y', 'HTTPS://ui.adsabs.harvard.edu/abs/2020']) {
    assert.ok(isValidHttpsUrl(ok), ok);
  }
  for (const bad of [
    'http://example.org', 'javascript:alert(1)', 'ftp://example.org', 'example.org', '//example.org', 'https://', 'https://localhost',
    'https://user:pass@example.org', 'https://user@example.org', 'https://exa mple.org', ' https://example.org', 'data:text/html,x',
    `https://example.org/${'a'.repeat(300)}`,
  ]) {
    assert.ok(!isValidHttpsUrl(bad), bad);
  }
  assert.deepEqual(errorsOf(with_({ institutionWebsite: 'http://example.org' })), { institutionWebsite: 'invalid' });
  assert.deepEqual(errorsOf(with_({ institutionWebsite: 'https://example.org' })), {});
});

test('at most 3 links, each https://, without repeats', () => {
  const links = ['https://a.example', 'https://b.example', 'https://c.example'];
  assert.deepEqual(errorsOf(with_({ links })), {});
  assert.deepEqual(errorsOf(with_({ links: [...links, 'https://d.example'] })), { links: 'too_many' });
  assert.deepEqual(errorsOf(with_({ links: ['http://a.example'] })), { links: 'invalid' });
  assert.deepEqual(errorsOf(with_({ links: ['https://a.example', 'https://a.example'] })), { links: 'duplicate' });
  assert.deepEqual(errorsOf(with_({ links: 'https://a.example' })), { links: 'invalid' });
  assert.deepEqual(errorsOf(with_({ links: [{ url: 'https://a.example' }] })), { links: 'invalid' });
});

// ------------------------------------------------------------ ORCID

test('ORCID iDs are checked with ISO 7064 11,2', () => {
  // Examples from ORCID's documentation, including an X check character.
  for (const ok of ['0000-0002-1825-0097', '0000-0001-5109-3700', '0000-0002-1694-233X']) assert.ok(isValidOrcid(ok), ok);
  for (const bad of ['0000-0002-1825-0098', '0000-0002-1694-2330', '0000-0002-1825-009', '0000000218250097', '0000-0002-1825-0097 ', 'https://orcid.org/0000-0002-1825-0097', '0000-0002-1694-233x']) {
    assert.ok(!isValidOrcid(bad), bad);
  }
  assert.deepEqual(errorsOf(with_({ orcid: '0000-0002-1825-0098' })), { orcid: 'invalid' });
  assert.deepEqual(errorsOf(with_({ orcid: ' 0000-0002-1825-0097 ' })), {});
});

test('the 👁 fields are the design\'s; supervisor and notes for reviewers are reviewers only', () => {
  const reviewersOnly = FORM_FIELDS.filter((f) => !(OBSERVER_FIELDS as readonly string[]).includes(f));
  assert.deepEqual(reviewersOnly, ['supervisor', 'notesForReviewers']);
});

// ------------------------------------------------------------ lifecycle

const NOW = new Date('2026-12-09T12:00:00Z');

function app(createdAt: string, status: ApplicationState['status'], resubmission?: ApplicationState['resubmission']): ApplicationState {
  return { id: createdAt, status, createdAt, resubmission };
}

test('with no application, a user may submit', () => {
  assert.deepEqual(nextSteps([], false, NOW), {
    canSubmitNew: true, canEdit: false, canWithdraw: false, canSubmitAfter: null, banned: false, isResearcher: false,
  });
});

test('one pending application at most', () => {
  const apps = [app('2026-12-01T00:00:00Z', 'pending')];
  assert.equal(canSubmitNew(apps, false, NOW), false);
  assert.equal(nextSteps(apps, false, NOW).canWithdraw, true);
});

test('after a withdrawal or an approval-then-removal, a user may submit again', () => {
  assert.equal(canSubmitNew([app('2026-12-01T00:00:00Z', 'withdrawn')], false, NOW), true);
  assert.equal(canSubmitNew([app('2026-12-01T00:00:00Z', 'approved')], false, NOW), true);
});

test('already a researcher: no new application and no edit', () => {
  assert.equal(canSubmitNew([], true, NOW), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'edit' })], true), false);
});

test('a ban is taken from the latest rejection, so a later withdrawal does not lift it', () => {
  const apps = [
    app('2026-10-01T00:00:00Z', 'rejected', { option: 'banned' }),
    app('2026-11-01T00:00:00Z', 'withdrawn'),
  ];
  assert.equal(isBanned(apps), true);
  assert.equal(canSubmitNew(apps, false, NOW), false);
  assert.equal(canSubmitAfter(apps, false, NOW), null);
  // A lifted ban (terms changed later) no longer applies.
  apps[0].resubmission = { option: 'after', after: '2026-11-01T00:00:00Z' };
  assert.equal(canSubmitNew(apps, false, NOW), true);
});

test('a waiting period blocks new applications until its date, and withdrawing does not skip it', () => {
  const rejected = app('2026-11-01T00:00:00Z', 'rejected', { option: 'after', after: '2026-12-31T00:00:00Z' });
  assert.equal(canSubmitNew([rejected], false, NOW), false);
  assert.equal(canSubmitAfter([rejected], false, NOW), '2026-12-31T00:00:00Z');
  assert.equal(canSubmitNew([rejected, app('2026-11-15T00:00:00Z', 'withdrawn')], false, NOW), false);
  assert.equal(canSubmitNew([rejected], false, new Date('2026-12-31T00:00:00Z')), true);
  assert.equal(canSubmitAfter([rejected], false, new Date('2026-12-31T00:00:01Z')), null);
});

test('editing is allowed only when the current application\'s rejection allows it', () => {
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'edit' })], false), true);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'after', after: '2026-12-02T00:00:00Z' })], false), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'rejected', { option: 'banned' })], false), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'pending')], false), false);
  assert.equal(canEdit([app('2026-12-01T00:00:00Z', 'withdrawn')], false), false);
  assert.equal(canEdit([], false), false);
  // An older editable rejection does not make a newer application editable.
  assert.equal(canEdit([app('2026-10-01T00:00:00Z', 'rejected', { option: 'edit' }), app('2026-11-01T00:00:00Z', 'withdrawn')], false), false);
  // While editing is the way forward, a new application is not.
  assert.equal(canSubmitNew([app('2026-12-01T00:00:00Z', 'rejected', { option: 'edit' })], false, NOW), false);
});
