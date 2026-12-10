// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter } from 'react-router';
import { ARTICLES, accessibleArticles } from '.';
import { GLOSSARY, type GlossaryKey } from './glossary';
import { expectNoAxeViolations } from '../test/helpers';

afterEach(cleanup);

const CORE = ['getting-started', 'securing-your-account', 'your-data-and-privacy', 'becoming-a-researcher'];
const everything = accessibleArticles({ signedIn: true, permissions: ['authenticated'], features: ['help', 'researchers'], ready: true });

test('every route the core pages need has an article, and each article is reachable', () => {
  for (const route of ['/register', '/signin', '/profile', '/researcher']) {
    expect(everything.some((a) => a.routes.includes(route)), route).toBe(true);
  }
  for (const id of CORE) expect(everything.map((a) => a.id)).toContain(id);
});

test('the researcher article is hidden while the researchers feature is off', () => {
  const off = accessibleArticles({ signedIn: true, permissions: ['authenticated'], features: ['help'], ready: true });
  expect(off.map((a) => a.id)).not.toContain('becoming-a-researcher');
  expect(off.map((a) => a.id)).toContain('getting-started');
});

test('glossary entries are short, and their articles and anchors exist', () => {
  for (const [key, e] of Object.entries(GLOSSARY) as [GlossaryKey, (typeof GLOSSARY)[GlossaryKey]][]) {
    expect(e.definition.length, key).toBeLessThanOrEqual(200);
    if ('article' in e) {
      const a = ARTICLES.find((x) => x.id === e.article);
      expect(a, `${key}: article ${e.article}`).toBeTruthy();
      if ('anchor' in e) expect(a!.html, `${key}: anchor`).toContain(`id="${e.anchor}"`);
    }
  }
});

test('every tip key used in the source exists in the glossary', () => {
  const dirs = ['responses', 'requests', 'pages', 'components', 'researcher', 'admin', 'ui', 'equipment'];
  const root = join(__dirname, '..');
  const used: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.tsx$/.test(f.name) && !/\.test\./.test(f.name)) {
        const src = readFileSync(p, 'utf8');
        for (const m of src.matchAll(/\b(?:tip|term)="([^"]+)"/g)) used.push(m[1]);
        // Field definitions name their tip as a string (equipment/fields.ts).
        if (f.name === 'fields.ts') for (const m of src.matchAll(/:\s*'([a-z-]+)'/g)) if (m[1] in GLOSSARY) used.push(m[1]);
      }
    }
  };
  for (const d of dirs) walk(join(root, d));
  expect(used.length).toBeGreaterThan(10);
  for (const k of used) expect(Object.keys(GLOSSARY), k).toContain(k);
});

test('article links point at articles that exist, and ids are unique', () => {
  const ids = ARTICLES.map((a) => a.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const a of ARTICLES) {
    for (const m of a.html.matchAll(/data-help="([^"]+)"/g)) expect(ids, `${a.id} → ${m[1]}`).toContain(m[1]);
    const anchors = [...a.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(anchors).size, `${a.id} anchors`).toBe(anchors.length);
  }
});

test.each(ARTICLES.map((a) => [a.id, a] as const))('article %s renders without axe violations', async (_id, a) => {
  const { container } = render(
    <MemoryRouter>
      <main>
        <h1>{a.title}</h1>
        <div dangerouslySetInnerHTML={{ __html: a.html }} />
      </main>
    </MemoryRouter>,
  );
  expect(container.querySelector('h2')).toBeTruthy();
  await expectNoAxeViolations(container);
});

test('each core page has a Help link that opens its article', async () => {
  const { articlesForRoute } = await import('.');
  const expected: Record<string, string> = {
    '/register': 'getting-started', '/signin': 'getting-started', '/profile': 'securing-your-account', '/researcher': 'becoming-a-researcher',
  };
  for (const [route, id] of Object.entries(expected)) expect(articlesForRoute(route, everything)[0]?.id, route).toBe(id);
  expect(articlesForRoute('/profile', everything).map((a) => a.id)).toContain('your-data-and-privacy');
});

const EQUIPMENT = ['your-equipment', 'imaging-trains', 'observing-sites', 'observer-profile'];

test('equipment articles are hidden without the observers flag, the observer permission or the help flag', () => {
  const ids = (permissions: string[], features: string[]) => accessibleArticles({ signedIn: true, permissions, features, ready: true }).map((a) => a.id);
  for (const id of EQUIPMENT) {
    expect(ids(['authenticated', 'observer'], ['help', 'observers'])).toContain(id);
    expect(ids(['authenticated', 'observer'], ['help']), `${id} without flag`).not.toContain(id);
    expect(ids(['authenticated'], ['help', 'observers']), `${id} without permission`).not.toContain(id);
    expect(ids(['authenticated', 'observer'], ['observers']), `${id} without help`).not.toContain(id);
  }
});

test('the equipment page has its four articles, and each tip key its fields use exists', async () => {
  const { articlesForRoute } = await import('.');
  const all = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'observers'], ready: true });
  expect(articlesForRoute('/equipment', all).map((a) => a.id)).toEqual(EQUIPMENT);
  for (const term of ['focal-length', 'aperture', 'f-ratio', 'image-scale', 'fov', 'sampling', 'qe', 'read-noise', 'full-well', 'shutter', 'timing-class', 'bortle', 'sqm', 'seeing', 'mpc-code', 'aavso-code']) {
    expect(Object.keys(GLOSSARY), term).toContain(term);
  }
});

const REQUESTS = ['finding-requests', 'committing-to-requests', 'science-cases', 'request-requirements'];

test('request articles are hidden without the requests flag, the observer permission or the help flag', () => {
  const ids = (permissions: string[], features: string[]) => accessibleArticles({ signedIn: true, permissions, features, ready: true }).map((a) => a.id);
  for (const id of REQUESTS) {
    expect(ids(['authenticated', 'observer'], ['help', 'requests'])).toContain(id);
    expect(ids(['authenticated', 'observer'], ['help']), `${id} without flag`).not.toContain(id);
    expect(ids(['authenticated'], ['help', 'requests']), `${id} without permission`).not.toContain(id);
    expect(ids(['authenticated', 'observer'], ['requests']), `${id} without help`).not.toContain(id);
  }
});

test('the request pages have their articles, including the dynamic request route', async () => {
  const { articlesForRoute } = await import('.');
  const all = accessibleArticles({ signedIn: true, permissions: ['authenticated', 'observer'], features: ['help', 'requests'], ready: true });
  const at = (p: string) => articlesForRoute(p, all).map((a) => a.id);
  expect(at('/requests')).toEqual(['finding-requests', 'science-cases']);
  expect(at('/requests/r1')).toEqual(['finding-requests', 'committing-to-requests', 'request-requirements']);
  expect(at('/requests/committed')).toEqual(['committing-to-requests']);
  expect(at('/requests/a/b')).toEqual([]);
});

test('every requirement key and time mode has a tip', async () => {
  const { REGISTRY } = await import('../../../shared/requests/registry');
  for (const key of Object.keys(REGISTRY)) expect(Object.keys(GLOSSARY), key).toContain(`req-${key}`);
  for (const mode of ['windows', 'campaign', 'asap']) expect(Object.keys(GLOSSARY), mode).toContain(`time-${mode}`);
  for (const k of ['hard-preferred', 'outcome-match', 'outcome-match-if', 'outcome-no', 'pair', 'commitment', 'commit-shared', 'rounded-location', 'needs-recheck']) {
    expect(Object.keys(GLOSSARY), k).toContain(k);
  }
});

test('each science case has a paragraph in the Science cases article', async () => {
  const { SCIENCE_CASES } = await import('../../../shared/requests');
  const article = ARTICLES.find((a) => a.id === 'science-cases')!;
  expect((article.html.match(/<h2 /g) ?? []).length).toBe(SCIENCE_CASES.length);
});
