// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './AuthContext';
import { ApiError } from './api';

type Handler = (req: { token: string | null; method: string }) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;

let handlers: Record<string, Handler>;
let calls: { path: string; token: string | null }[];
let issued: number;

const PROFILE = { email: 'a@example.test', initials: 'A' };
const reply = (status: number, body: unknown) => ({ status, body });
const gateway = (status: number) => reply(status, { message: status === 403 ? 'Forbidden' : 'Unauthorized' });

beforeEach(() => {
  issued = 0;
  calls = [];
  handlers = {
    '/auth/refresh': () => reply(200, { token: `t${++issued}`, expiresAt: Math.floor(Date.now() / 1000) + 900 }),
    '/profile': () => reply(200, PROFILE),
    '/me': () => reply(200, { sub: 's', permissions: ['authenticated', 'admin'] }),
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace(/^\/api/, '');
    const auth = (init.headers as Record<string, string>).authorization;
    const token = auth ? auth.replace('Bearer ', '') : null;
    calls.push({ path, token });
    const handler = handlers[path];
    if (!handler) throw new Error(`unexpected ${path}`);
    const res = await handler({ token, method: init.method ?? 'GET' });
    return { ok: res.status < 400, status: res.status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => res.body };
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;

async function signedIn() {
  const hook = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(hook.result.current.status).toBe('signedIn'));
  await waitFor(() => expect(hook.result.current.permissions).toEqual(['authenticated', 'admin']));
  return hook;
}

test('loads /api/me after sign-in and exposes permissions and has()', async () => {
  const { result } = await signedIn();
  expect(result.current.has('admin')).toBe(true);
  expect(result.current.has('other')).toBe(false);
  expect(result.current.profile).toEqual(PROFILE);
});

test('a stale token causes one refresh and a repeated call, invisibly', async () => {
  handlers['/thing'] = ({ token }) => (token === 't1' ? gateway(403) : reply(200, { ok: true }));
  const { result } = await signedIn();
  const statuses: string[] = [];
  const out = await act(async () => result.current.call<{ ok: boolean }>('/thing'));
  statuses.push(result.current.status);
  expect(out).toEqual({ ok: true });
  expect(statuses).toEqual(['signedIn']);
  expect(calls.filter((c) => c.path === '/thing').map((c) => c.token)).toEqual(['t1', 't2']);
  // initial refresh + one for the stale token
  expect(calls.filter((c) => c.path === '/auth/refresh')).toHaveLength(2);
  await waitFor(() => expect(calls.filter((c) => c.path === '/me')).toHaveLength(2)); // reloaded after the refresh
});

test('a handler 403 is thrown as it is and never repeated', async () => {
  handlers['/thing'] = () => reply(403, { error: 'csrf', message: 'Blocked.' });
  const { result } = await signedIn();
  await expect(result.current.call('/thing')).rejects.toMatchObject({ status: 403, code: 'csrf' });
  expect(calls.filter((c) => c.path === '/thing')).toHaveLength(1);
  expect(calls.filter((c) => c.path === '/auth/refresh')).toHaveLength(1);
});

test('a repeated rejection gives no_access and does not sign out', async () => {
  handlers['/thing'] = () => gateway(403);
  const { result } = await signedIn();
  const err = await result.current.call('/thing').catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  expect(err).toMatchObject({ code: 'no_access', message: "You don't have access to this" });
  expect(calls.filter((c) => c.path === '/thing')).toHaveLength(2);
  expect(result.current.status).toBe('signedIn');
});

test('signs out only when the refresh itself fails with 401/404', async () => {
  handlers['/thing'] = () => gateway(403);
  const { result } = await signedIn();
  handlers['/auth/refresh'] = () => reply(401, { error: 'no_session', message: 'Gone.' });
  await expect(result.current.call('/thing')).rejects.toBeInstanceOf(ApiError);
  await waitFor(() => expect(result.current.status).toBe('signedOut'));
  expect(result.current.permissions).toEqual([]);
});

test('concurrent calls share one refresh', async () => {
  handlers['/a'] = ({ token }) => (token === 't1' ? gateway(403) : reply(200, { n: 1 }));
  handlers['/b'] = ({ token }) => (token === 't1' ? gateway(403) : reply(200, { n: 2 }));
  const { result } = await signedIn();
  const [a, b] = await Promise.all([result.current.call('/a'), result.current.call('/b')]);
  expect([a, b]).toEqual([{ n: 1 }, { n: 2 }]);
  expect(calls.filter((c) => c.path === '/auth/refresh')).toHaveLength(2); // initial + one shared
});

test('the profile reload does not delay the repeated call', async () => {
  handlers['/thing'] = ({ token }) => (token === 't1' ? gateway(403) : reply(200, { ok: true }));
  const { result } = await signedIn();
  // From now on the profile and /me never answer in time.
  handlers['/profile'] = () => new Promise(() => {});
  handlers['/me'] = () => new Promise(() => {});
  await expect(result.current.call('/thing')).resolves.toEqual({ ok: true });
  expect(calls.filter((c) => c.path === '/thing').map((c) => c.token)).toEqual(['t1', 't2']);
});
