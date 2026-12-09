// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  COUNTRY_CODES, INSTITUTION_KINDS, LIMITS, OBSERVATION_KINDS, POSITIONS, RESEARCH_AREAS, isValidHttpsUrl, isValidOrcid,
  validateApplication,
} from './rules';

const base = {
  institutionKind: 'university', institution: 'Example University', country: 'GB', position: 'phd_student',
  links: [], researchAreas: ['exoplanets'], nearTermGoals: 'x'.repeat(100), longTermGoals: 'Long-term work.',
};

// One table of cases, with the answer the API's validateApplication (api/test) gives for each.
// Expected: the field with an error and its code, or null when the form is valid.
const cases: [string, Record<string, unknown>, [string, string] | null][] = [
  ['valid minimal form', {}, null],
  ['missing kind', { institutionKind: '' }, ['institutionKind', 'required']],
  ['unknown kind', { institutionKind: 'club' }, ['institutionKind', 'invalid']],
  ['missing institution', { institution: '' }, ['institution', 'required']],
  ['independent: institution optional', { institutionKind: 'independent', institution: '' }, null],
  ['institution too long', { institution: 'x'.repeat(151) }, ['institution', 'too_long']],
  ['missing country', { country: '' }, ['country', 'required']],
  ['unknown country', { country: 'XX' }, ['country', 'invalid']],
  ['website not https', { institutionWebsite: 'http://example.org' }, ['institutionWebsite', 'invalid']],
  ['website https', { institutionWebsite: 'https://example.org' }, null],
  ['unknown position', { position: 'king' }, ['position', 'invalid']],
  ['title too long', { title: 'x'.repeat(101) }, ['title', 'too_long']],
  ['orcid good', { orcid: '0000-0002-1825-0097' }, null],
  ['orcid lower-case x allowed when checksum fits', { orcid: '0000-0002-1694-233x' }, null],
  ['orcid bad checksum', { orcid: '0000-0002-1825-0098' }, ['orcid', 'invalid']],
  ['orcid bad shape', { orcid: '123' }, ['orcid', 'invalid']],
  ['supervisor too long', { supervisor: 'x'.repeat(101) }, ['supervisor', 'too_long']],
  ['four links', { links: ['https://a.org', 'https://b.org', 'https://c.org', 'https://d.org'] }, ['links', 'too_many']],
  ['duplicate links', { links: ['https://a.org', 'https://a.org'] }, ['links', 'duplicate']],
  ['link not https', { links: ['ftp://a.org'] }, ['links', 'invalid']],
  ['no research area', { researchAreas: [] }, ['researchAreas', 'required']],
  ['unknown research area', { researchAreas: ['magic'] }, ['researchAreas', 'invalid']],
  ['near-term too short', { nearTermGoals: 'x'.repeat(99) }, ['nearTermGoals', 'too_short']],
  ['near-term too long', { nearTermGoals: 'x'.repeat(1501) }, ['nearTermGoals', 'too_long']],
  ['long-term missing', { longTermGoals: '  ' }, ['longTermGoals', 'required']],
  ['unknown observation kind', { observationKinds: ['x'] }, ['observationKinds', 'invalid']],
  ['notes too long', { notesForReviewers: 'x'.repeat(1001) }, ['notesForReviewers', 'too_long']],
  ['control character', { department: 'a\u0000b' }, ['department', 'invalid']],
];

describe('validation parity with api/src/lib/researcher-application.ts', () => {
  test.each(cases)('%s', (_name, patch, expected) => {
    const result = validateApplication({ ...base, ...patch });
    if (expected === null) expect(result.ok).toBe(true);
    else {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors).toEqual({ [expected[0]]: expected[1] });
    }
  });

  test('ORCID and URL helpers', () => {
    expect(isValidOrcid('0000-0002-1825-0097')).toBe(true);
    expect(isValidOrcid('0000-0002-1825-009X')).toBe(false);
    expect(isValidHttpsUrl('https://user:pw@example.org')).toBe(false);
    expect(isValidHttpsUrl('https://localhost')).toBe(false);
  });

  // The copy must not drift: lists and limits are compared with the API's source text.
  const api = readFileSync(resolve(process.cwd(), '../api/src/lib/researcher-application.ts'), 'utf8');
  const keysOf = (name: string) => {
    const block = api.match(new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\} as const;`))![1];
    return [...block.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
  };
  test.each([
    ['INSTITUTION_KINDS', INSTITUTION_KINDS], ['POSITIONS', POSITIONS], ['RESEARCH_AREAS', RESEARCH_AREAS],
    ['OBSERVATION_KINDS', OBSERVATION_KINDS],
  ])('%s matches the API', (name, mine) => {
    expect(Object.keys(mine)).toEqual(keysOf(name));
  });
  test('limits and countries match the API', () => {
    const block = api.match(/export const LIMITS = \{([\s\S]*?)\} as const;/)![1];
    const theirs = Object.fromEntries([...block.matchAll(/(\w+): ([\d_]+)/g)].map((m) => [m[1], Number(m[2].replaceAll('_', ''))]));
    expect(LIMITS).toEqual(theirs);
    const codes = api.match(/'([A-Z ]+)'\s*\+|'([A-Z ]+)'\n/g)!.join(' ').match(/\b[A-Z]{2}\b/g)!;
    expect([...COUNTRY_CODES].sort()).toEqual([...new Set(codes)].sort());
  });
});
