// SPDX-License-Identifier: Apache-2.0
// Help for responding and uploading (T-096): access, routes, tips and glossary.
import { expect, test } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARTICLES, accessibleArticles, articlesForRoute, searchArticles } from '.';
import { GLOSSARY } from './glossary';

const OBSERVER = ['responding-to-a-request', 'observation-license', 'file-headers-and-location', 'uploading-files', 'submitting-and-comments', 'what-researchers-see', 'response-retention'];
const RESEARCHER = 'reviewing-responses';
const ids = (permissions: string[], features: string[]) => accessibleArticles({ signedIn: true, permissions, features, ready: true }).map((a) => a.id);

test('the observer articles need the help and responses flags and the observer permission', () => {
  for (const id of OBSERVER) {
    expect(ids(['authenticated', 'observer'], ['help', 'responses']), id).toContain(id);
    expect(ids(['authenticated', 'observer'], ['help']), `${id} without the responses flag`).not.toContain(id);
    expect(ids(['authenticated', 'observer'], ['help', 'requests']), `${id} with only the requests flag`).not.toContain(id);
    expect(ids(['authenticated', 'requests:create'], ['help', 'responses']), `${id} without the permission`).not.toContain(id);
    expect(ids(['authenticated', 'observer'], ['responses']), `${id} without the help flag`).not.toContain(id);
  }
});

test('the researcher article needs the responses flag and requests:create', () => {
  expect(ids(['authenticated', 'requests:create'], ['help', 'responses'])).toContain(RESEARCHER);
  expect(ids(['authenticated', 'requests:create'], ['help'])).not.toContain(RESEARCHER);
  expect(ids(['authenticated', 'observer'], ['help', 'responses'])).not.toContain(RESEARCHER);
  expect(ids(['authenticated', 'requests:create'], ['responses'])).not.toContain(RESEARCHER);
});

test('every article is in the Responding and uploading area', () => {
  for (const id of [...OBSERVER, RESEARCHER]) expect(ARTICLES.find((a) => a.id === id)!.area).toBe('Responding and uploading');
});

test('hidden articles are not searchable either', () => {
  const plain = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'requests'], ready: true });
  for (const q of ['observation license', 'multipart', 'dark-flat', 'retention']) {
    expect(searchArticles(q, plain).filter((a) => [...OBSERVER, RESEARCHER].includes(a.id)), q).toEqual([]);
  }
  const seen = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'responses'], ready: true });
  expect(searchArticles('sitelat', seen).map((a) => a.id)).toContain('file-headers-and-location');
});

test('each response screen has its articles', () => {
  const observer = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'responses'], ready: true });
  const researcher = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'requests:create'], features: ['help', 'responses'], ready: true });
  const at = (p: string, list = observer) => articlesForRoute(p, list).map((a) => a.id);
  expect(at('/requests/committed')).toEqual(['responding-to-a-request']);
  expect(at('/responses')).toEqual(['responding-to-a-request', 'response-retention']);
  expect(at('/responses/abc.def')).toEqual([...OBSERVER, 'reading-the-analysis', 'plate-solving', 'archiving', 'reading-a-light-curve']);
  expect(at('/responses/abc.def')[0]).toBe('responding-to-a-request');
  expect(at('/requests/r1/responses', researcher)).toEqual([RESEARCHER]);
  expect(at('/responses/abc.def', researcher)).toEqual([RESEARCHER, 'reading-the-analysis', 'plate-solving', 'archiving', 'reading-a-light-curve']);
  expect(at('/requests/r1/responses')).toEqual([]);
});

test('the articles cover what the ticket asks', () => {
  const text = (id: string) => ARTICLES.find((a) => a.id === id)!.html;
  for (const anchor of ['modes', 'categories', 'formats', 'large', 'quotas']) expect(text('uploading-files'), anchor).toContain(`id="${anchor}"`);
  expect(text('observation-license')).toContain('not a substitute');
  expect(text('observation-license')).toContain('href="/legal/observation-license"');
  for (const word of ['SITELAT', 'OBSGEO', 'OBSERVER']) expect(text('file-headers-and-location'), word).toContain(word);
});

test('the tips the response screens name exist, and every term the ticket lists is defined', () => {
  const dir = join(__dirname, '../responses');
  const src = readdirSync(dir).filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f)).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  const used = [...src.matchAll(/\b(?:tip|term)="([^"]+)"/g)].map((m) => m[1]);
  const mapped = [...(src.match(/SECTION_TIP[^\n]*\{([^}]*)\}/)?.[1] ?? '').matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  expect(used.length).toBeGreaterThan(8);
  for (const k of [...used, ...mapped]) expect(Object.keys(GLOSSARY), k).toContain(k);
  for (const k of ['bias', 'dark', 'flat', 'dark-flat', 'light-frame', 'fits', 'xisf', 'ser', 'multipart', 'quota']) expect(Object.keys(GLOSSARY), k).toContain(k);
});
