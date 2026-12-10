// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import { BEACON_ROUTES, resetBeaconForTests, useUsageBeacon } from './beacon';

let auth: { status: string; permissions: string[]; features: string[]; has: (p: string) => boolean };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));

const setAuth = (status: string, permissions: string[], features: string[] = ['usage-counting']) => {
  auth = { status, permissions, features, has: (p) => permissions.includes(p) };
};

let fetchMock: ReturnType<typeof vi.fn>;
let go: (to: string) => void;

function Harness() {
  useUsageBeacon();
  const navigate = useNavigate();
  go = (to) => navigate(to);
  return null;
}
const mount = (path: string) => render(<MemoryRouter initialEntries={[path]}><Harness /></MemoryRouter>);
const bodies = () => fetchMock.mock.calls.map((c) => JSON.parse(c[1].body));

function setReferrer(value: string) {
  Object.defineProperty(document, 'referrer', { value, configurable: true });
}

beforeEach(() => {
  resetBeaconForTests();
  setAuth('signedOut', []);
  setReferrer('');
  fetchMock = vi.fn(async () => ({ ok: true, status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as unknown as Record<string, unknown>).globalPrivacyControl;
  Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
});

test('one beacon per route change, with the pattern and not the path', () => {
  mount('/profile?x=secret');
  act(() => go('/blog/some-post?utm=1'));
  act(() => go('/nowhere/12345'));
  expect(bodies()).toEqual([
    { page: '/profile', signedIn: false, entry: true },
    { page: '/blog/:slug', slug: 'some-post', signedIn: false },
    { page: 'other', signedIn: false },
  ]);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/usage/view');
  expect(init).toMatchObject({ method: 'POST', keepalive: true, headers: { 'x-og-request': '1', 'content-type': 'application/json' } });
  expect(JSON.stringify(bodies())).not.toMatch(/secret|12345|utm/);
});

test('entry and referrer only on the first view', () => {
  setReferrer('https://www.google.com/search?q=private');
  mount('/');
  act(() => go('/terms'));
  expect(bodies()).toEqual([
    { page: '/', signedIn: false, entry: true, referrerHost: 'www.google.com' },
    { page: '/terms', signedIn: false },
  ]);
});

test('a same-site referrer is omitted', () => {
  setReferrer(`${window.location.origin}/blog/x`);
  mount('/');
  expect(bodies()).toEqual([{ page: '/', signedIn: false, entry: true }]);
});

test('redirect routes are not counted and keep the entry for the page they lead to', () => {
  mount('/blog');
  expect(fetchMock).not.toHaveBeenCalled();
  act(() => go('/blog/first'));
  expect(bodies()).toEqual([{ page: '/blog/:slug', slug: 'first', signedIn: false, entry: true }]);
});

test('signedIn is reported, and nothing is sent until who is browsing is known', () => {
  setAuth('loading', []);
  const view = mount('/profile');
  expect(fetchMock).not.toHaveBeenCalled();
  setAuth('signedIn', ['authenticated']);
  view.rerender(<MemoryRouter initialEntries={['/profile']}><Harness /></MemoryRouter>);
  expect(bodies()).toEqual([{ page: '/profile', signedIn: true, entry: true }]);
});

test('none for admins', () => {
  setAuth('signedIn', ['authenticated', 'admin']);
  mount('/');
  act(() => go('/terms'));
  expect(fetchMock).not.toHaveBeenCalled();
});

test('none with Global Privacy Control', () => {
  Object.defineProperty(navigator, 'globalPrivacyControl', { value: true, configurable: true });
  mount('/');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('none with Do Not Track', () => {
  Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
  mount('/');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('no cookies, localStorage, sessionStorage or IndexedDB are touched', () => {
  const store = vi.spyOn(Storage.prototype, 'getItem');
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  const cookieGet = vi.spyOn(document, 'cookie', 'get');
  const cookieSet = vi.spyOn(document, 'cookie', 'set');
  const idb = vi.fn();
  vi.stubGlobal('indexedDB', new Proxy({}, { get: idb }));
  setReferrer('https://example.org/');
  mount('/');
  act(() => go('/blog/a'));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  for (const spy of [store, setItem, cookieGet, cookieSet, idb]) expect(spy).not.toHaveBeenCalled();
});

test('a failed fetch does not throw', async () => {
  fetchMock.mockRejectedValue(new Error('offline'));
  expect(() => mount('/')).not.toThrow();
  fetchMock.mockImplementation(() => { throw new Error('sync failure'); });
  expect(() => act(() => go('/terms'))).not.toThrow();
  await Promise.resolve();
});

// /admin is the private admin area: deliberately not a counted page (like the not-found route), and not in the API's allow-list (T-008 log).
// /dev/ui is the UI gallery, registered in development builds only (T-036): never a counted page.
// /help and /help/:id are behind the `help` flag and not counted yet (T-086 follow-up: add them to the API allow-list when help is released).
// /contact is behind the `contact` flag and not counted yet (T-110 follow-up: add it to the API allow-list when the form is released).
// /requests/mine, /requests/new, /requests/:id/edit and /requests/:id/commitments are behind the `requests` flag and not counted yet (T-065 follow-up: decide with T-068 whether to count them; the ids make the :id ones unfit as they are).
// /requests/:id/responses and /responses/:id are behind the `responses` flag, and carry ids: not counted either (T-076).
const NOT_COUNTED = ['/requests/:id/responses', '/responses/:id', '/admin', '/dev/ui', '/help', '/help/:id', '/contact', '/requests/mine', '/requests/new', '/requests/:id/edit', '/requests/:id/commitments'];

test('/researcher views are counted by pattern', () => {
  mount('/researcher?x=secret');
  expect(bodies()).toEqual([{ page: '/researcher', signedIn: false, entry: true }]);
});

test('every route in App.tsx maps to a page the API allow-list accepts', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const paths = [...source.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== '*' && !NOT_COUNTED.includes(p));
  expect(paths.length).toBeGreaterThanOrEqual(9);
  // The API's allow-list, read as text (the site build must not depend on api/ sources).
  const allow = readFileSync(resolve(process.cwd(), '../api/src/lib/usage-pages.ts'), 'utf8');
  const accepted = [...allow.matchAll(/pattern: '([^']+)'/g)].map((m) => m[1]);
  for (const path of paths) {
    expect(BEACON_ROUTES).toContain(path);
    expect(accepted).toContain(path);
  }
  expect(allow).toMatch(/pattern: '\/blog\/:slug', publicContent: true/);
  for (const route of BEACON_ROUTES) expect(paths).toContain(route);
});

test('usage-counting off: nothing is sent, signed in or out, and nothing is sent late either', () => {
  setAuth('signedOut', [], []);
  mount('/profile');
  act(() => go('/blog/some-post'));
  cleanup();
  setAuth('signedIn', ['authenticated'], ['researchers']);
  mount('/profile');
  expect(fetchMock).not.toHaveBeenCalled();
});

test('usage-counting on for everyone (signed out) or for a role (signed in): the view is sent', () => {
  setAuth('signedOut', [], ['usage-counting']);
  mount('/profile');
  expect(bodies()).toEqual([{ page: '/profile', signedIn: false, entry: true }]);
  cleanup();
  fetchMock.mockClear();
  resetBeaconForTests();
  setAuth('signedIn', ['authenticated'], ['usage-counting']);
  mount('/profile');
  expect(bodies()).toEqual([{ page: '/profile', signedIn: true, entry: true }]);
});
