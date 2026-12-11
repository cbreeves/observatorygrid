// SPDX-License-Identifier: Apache-2.0
// Help for reading the analysis (T-097): access, routes, tips and glossary.
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTICLES, accessibleArticles, articlesForRoute, searchArticles } from '.';
import { GLOSSARY } from './glossary';
import { FLAG_TEXT } from '../responses/analysisTable';

const IDS = ['reading-the-analysis', 'plate-solving', 'archiving'];
const ids = (permissions: string[], features: string[], signedIn = true) =>
  accessibleArticles({ signedIn, permissions, features, ready: true }).map((a) => a.id);

test('the analysis articles need the help and responses flags and an observer or a researcher', () => {
  for (const id of IDS) {
    expect(ids(['authenticated', 'observer'], ['help', 'responses']), id).toContain(id);
    expect(ids(['authenticated', 'requests:create'], ['help', 'responses']), `${id} for a researcher`).toContain(id);
    expect(ids(['authenticated', 'observer'], ['help']), `${id} without the responses flag`).not.toContain(id);
    expect(ids(['authenticated', 'observer'], ['responses']), `${id} without the help flag`).not.toContain(id);
    expect(ids([], ['help', 'responses'], false), `${id} signed out`).not.toContain(id);
    expect(ids(['authenticated'], ['help', 'responses']), `${id} for someone who is neither`).not.toContain(id);
    expect(ids(['observer', 'requests:create'], ['help', 'responses'], false), `${id} signed out with permissions`).not.toContain(id);
  }
});

test('every article is in the Reading the analysis area and lists the results page', () => {
  for (const id of IDS) {
    const a = ARTICLES.find((x) => x.id === id)!;
    expect(a.area).toBe('Reading the analysis');
    expect(a.routes).toContain('/responses/:id');
  }
});

test('the results page offers them to both parties, after the earlier response articles', () => {
  const at = (permissions: string[]) => articlesForRoute('/responses/abc.def', accessibleArticles({ signedIn: true, permissions, features: ['help', 'responses'], ready: true })).map((a) => a.id).filter((id) => id !== 'reading-a-light-curve');
  expect(at(['authenticated', 'observer']).slice(-3)).toEqual(IDS);
  expect(at(['authenticated', 'requests:create']).slice(-3)).toEqual(IDS);
  expect(articlesForRoute('/responses', accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'responses'], ready: true })).map((a) => a.id)).not.toContain('plate-solving');
});

test('hidden articles are not searchable', () => {
  const off = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help'], ready: true });
  expect(searchArticles('astap', off)).toEqual([]);
  const on = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'responses'], ready: true });
  expect(searchArticles('astap', on).map((a) => a.id)).toContain('plate-solving');
  expect(searchArticles('manifest', on).map((a) => a.id)).toContain('archiving');
});

test('the articles cover what the ticket asks', () => {
  const html = (id: string) => ARTICLES.find((a) => a.id === id)!.html;
  const reading = html('reading-the-analysis');
  for (const anchor of ['tabs', 'science', 'calibration', 'not-solved', 'mismatches', 'checks']) expect(reading, anchor).toContain(`id="${anchor}"`);
  for (const col of ['FWHM', 'HFR', 'Ecc.', 'SNR', 'Saturated', 'Target in field', 'read-noise', 'hot pixels', 'corner ÷ center', 'clipped', 'median']) expect(reading, col).toContain(col);
  const plain = reading.replace(/<[^>]*>/g, '');
  for (const text of ['Header image type disagrees', 'Header WCS disagrees', 'Clouds', 'trail', 'Elongated', 'drifted', 'Out of focus', 'Duplicate']) expect(plain, text).toContain(text);
  expect(Object.keys(FLAG_TEXT)).toHaveLength(8);
  expect(html('plate-solving')).toContain('ASTAP');
  expect(html('plate-solving')).toContain('ESA/Gaia/DPAC');
  expect(html('archiving')).toContain('manifest');
});

test('the tips the results screens name exist, and every term the ticket lists is defined', () => {
  const dir = join(__dirname, '../responses');
  const src = ['AnalysisResults.tsx', 'QualityPanels.tsx'].map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  const used = [...src.matchAll(/\bterm="([^"]+)"/g)].map((m) => m[1]);
  const terms = src.slice(src.indexOf('const TAB_TERMS'), src.indexOf('export function downloadCsv'));
  const listed = [...terms.matchAll(/, '([a-z-]+)'\]/g)].map((m) => m[1]);
  expect(used.length).toBeGreaterThanOrEqual(3);
  expect(listed.length).toBeGreaterThanOrEqual(8);
  for (const k of [...used, ...listed]) expect(Object.keys(GLOSSARY), k).toContain(k);
  for (const k of ['fwhm', 'hfr', 'eccentricity', 'snr', 'background', 'plate-solution', 'field-center', 'rotation', 'hot-pixel', 'vignetting']) {
    expect(Object.keys(GLOSSARY), k).toContain(k);
    expect(listed.concat(used), `${k} is shown on a screen`).toContain(k);
  }
});
