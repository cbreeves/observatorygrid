// SPDX-License-Identifier: Apache-2.0
// Help for photometry and light curves (T-107): access, routes, tips and glossary.
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTICLES, accessibleArticles, articlesForRoute, searchArticles } from '.';
import { GLOSSARY } from './glossary';

const ID = 'reading-a-light-curve';
const ids = (permissions: string[], features: string[], signedIn = true) =>
  accessibleArticles({ signedIn, permissions, features, ready: true }).map((a) => a.id);

test('the article is hidden without the help flag, the responses flag or a signed-in user', () => {
  expect(ids(['authenticated', 'observer'], ['help', 'responses'])).toContain(ID);
  expect(ids(['authenticated', 'requests:create'], ['help', 'responses'])).toContain(ID);
  expect(ids(['authenticated', 'observer'], ['help'])).not.toContain(ID);
  expect(ids(['authenticated', 'observer'], ['responses'])).not.toContain(ID);
  expect(ids([], ['help', 'responses'], false)).not.toContain(ID);
});

test('it is in the Reading the analysis area and helps with the response page only', () => {
  const a = ARTICLES.find((x) => x.id === ID)!;
  expect(a.area).toBe('Reading the analysis');
  expect(a.routes).toEqual(['/responses/:id']);
  const on = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'responses'], ready: true });
  expect(articlesForRoute('/responses/abc.def', on).map((x) => x.id)).toContain(ID);
  expect(articlesForRoute('/responses', on).map((x) => x.id)).not.toContain(ID);
});

test('hidden articles are not searchable', () => {
  const off = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help'], ready: true });
  expect(searchArticles('bjd_tdb', off)).toEqual([]);
  const on = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'responses'], ready: true });
  expect(searchArticles('annulus', on).map((x) => x.id)).toContain(ID);
});

test('the article covers what the ticket asks', () => {
  const html = ARTICLES.find((a) => a.id === ID)!.html;
  for (const anchor of ['differential', 'ensemble', 'apertures', 'time', 'airmass', 'calibration', 'exports', 'aavso']) expect(html, anchor).toContain(`id="${anchor}"`);
  const plain = html.replace(/<[^>]*>/g, '');
  for (const text of ['comparison stars', 'check star', 'annulus', 'BJD_TDB', 'relative flux', 'in memory', 'yourself']) expect(plain, text).toContain(text);
});

test('the tips the light-curve view names exist, link to real anchors, and every listed term is shown', () => {
  const src = readFileSync(join(__dirname, '../responses/PhotometryResults.tsx'), 'utf8');
  const used = [...src.matchAll(/\b(?:term|tip)="([^"]+)"/g)].map((m) => m[1]);
  const html = ARTICLES.find((a) => a.id === ID)!.html;
  for (const k of ['light-curve', 'differential-photometry', 'comparison-star', 'check-star', 'photometry-aperture', 'annulus', 'bjd-tdb', 'relative-flux', 'frame-airmass']) {
    expect(Object.keys(GLOSSARY), k).toContain(k);
    expect(used, `${k} is shown on the view`).toContain(k);
  }
  for (const k of used) {
    const e = (GLOSSARY as Record<string, { article?: string; anchor?: string; definition: string }>)[k];
    expect(e, k).toBeTruthy();
    expect(e.definition.length, k).toBeLessThanOrEqual(200);
    if (e.article === ID) expect(html, `${k} anchor`).toContain(`id="${e.anchor}"`);
  }
});
