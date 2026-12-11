// SPDX-License-Identifier: Apache-2.0
// Help for creating requests (T-095): access, routes, tips and glossary.
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTICLES, accessibleArticles, articlesForRoute, searchArticles } from '.';
import { GLOSSARY } from './glossary';

const MINE = ['creating-a-request', 'credit-policies', 'reviewing-commitments'];
const ADMIN = 'admin-moderating-requests';
const ids = (permissions: string[], features: string[]) => accessibleArticles({ signedIn: true, permissions, features, ready: true }).map((a) => a.id);

test('the researcher articles need the help and requests flags and requests:create', () => {
  for (const id of MINE) {
    expect(ids(['authenticated', 'requests:create'], ['help', 'requests'])).toContain(id);
    expect(ids(['authenticated', 'requests:create'], ['help']), `${id} without the requests flag`).not.toContain(id);
    expect(ids(['authenticated', 'observer'], ['help', 'requests']), `${id} without the permission`).not.toContain(id);
    expect(ids(['authenticated', 'requests:create'], ['requests']), `${id} without the help flag`).not.toContain(id);
  }
});

test('the moderation article is for moderators only, and only while requests is on', () => {
  expect(ids(['authenticated', 'requests:moderate'], ['help', 'requests'])).toContain(ADMIN);
  expect(ids(['authenticated', 'requests:moderate'], ['help'])).not.toContain(ADMIN);
  expect(ids(['authenticated', 'requests:create', 'observer'], ['help', 'requests'])).not.toContain(ADMIN);
  expect(ids(['authenticated', 'admin'], ['help', 'requests'])).not.toContain(ADMIN);
  expect(ARTICLES.find((a) => a.id === ADMIN)!.area).toBe('Administration');
});

test('hidden articles are not searchable either', () => {
  const plain = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'requests'], ready: true });
  // Observers legitimately see the Find requests articles, which share words with these (e.g. co-authorship),
  // so check that no hidden article is found rather than that nothing is.
  const hidden = [...MINE, ADMIN];
  for (const q of ['wizard', 'unpublish', 'co-authorship', 'needs re-check']) {
    const found = searchArticles(q, plain).map((a) => a.id);
    expect(found.filter((id) => hidden.includes(id)), q).toEqual([]);
  }
});

test('each screen has its article, including the pages with an id in the path', () => {
  const all = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'requests:create', 'requests:moderate'], features: ['help', 'requests'], ready: true });
  const first = (route: string) => articlesForRoute(route, all).map((a) => a.id);
  expect(first('/requests/mine')[0]).toBe('creating-a-request');
  expect(first('/requests/new')).toEqual(['creating-a-request', 'credit-policies']);
  expect(first('/requests/4f1c/edit')).toEqual(['creating-a-request', 'credit-policies']);
  expect(first('/requests/4f1c/commitments')).toEqual(['reviewing-commitments']);
  expect(first('/admin')).toContain(ADMIN);
  // A pattern never matches another shape of path.
  expect(first('/requests/4f1c')).toEqual([]);
  expect(first('/requests//edit')).toEqual([]);
  expect(first('/requests/a/b/edit')).toEqual([]);
});

test('the articles cover what the ticket asks', () => {
  const text = (id: string) => ARTICLES.find((a) => a.id === id)!.html;
  for (const anchor of ['steps', 'templates', 'strength', 'time', 'constraints', 'occultation', 'photometry', 'lifecycle', 'editing']) {
    expect(text('creating-a-request'), anchor).toContain(`id="${anchor}"`);
  }
});

test('the wizard and the admin tab use only glossary tips that exist, and each field they name is defined', () => {
  const src = [join(__dirname, '../requests/RequestWizard.tsx'), join(__dirname, '../admin/RequestsTab.tsx')].map((f) => readFileSync(f, 'utf8')).join('\n');
  const used = [...src.matchAll(/\b(?:tip|term)="([^"]+)"/g)].map((m) => m[1]);
  expect(used.length).toBeGreaterThan(15);
  for (const k of used) expect(Object.keys(GLOSSARY), k).toContain(k);
});
