// SPDX-License-Identifier: Apache-2.0
// T-044: a 404 from a flagged route right after a flag change is retried before /api/me is re-read.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './AuthContext';

let hits: Record<string, number>;
let answers: Record<string, (n: number) => number>;
let meFeatures: string[];
let meCalls: number;

beforeEach(() => {
  hits = {};
  meCalls = 0;
  meFeatures = ['researchers'];
  answers = {};
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace(/^\/api/, '').split('?')[0];
    let status = 200;
    let body: unknown = { ok: true };
    if (path === '/auth/refresh') body = { token: 't1', expiresAt: Math.floor(Date.now() / 1000) + 900 };
    else if (path === '/profile') body = { email: 'a@example.test' };
    else if (path === '/me') {
      meCalls++;
      body = { sub: 's', permissions: ['authenticated'], features: meFeatures };
    } else {
      hits[path] = (hits[path] ?? 0) + 1;
      status = answers[path]?.(hits[path]) ?? 200;
      if (status === 404) body = { error: 'not_found', message: 'Not found.' };
    }
    return { ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;

async function signedIn() {
  const hook = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(hook.result.current.features).toEqual(['researchers']));
  vi.useFakeTimers();
  return hook;
}

test('a 404 then a 200 on a flagged route succeeds and keeps the feature', async () => {
  answers['/researcher/application'] = (n) => (n === 1 ? 404 : 200);
  const { result } = await signedIn();
  const before = meCalls;
  const p = result.current.call('/researcher/application');
  await vi.advanceTimersByTimeAsync(5_000);
  await expect(p).resolves.toEqual({ ok: true });
  expect(hits['/researcher/application']).toBe(2);
  expect(meCalls).toBe(before);
  expect(result.current.features).toEqual(['researchers']);
});

test('404s for the whole retry window end in the error, then /api/me is re-read and the item goes', async () => {
  answers['/researcher-applications'] = () => 404;
  const { result } = await signedIn();
  const before = meCalls;
  meFeatures = [];
  const p = result.current.call('/researcher-applications?limit=1').catch((e: unknown) => e);
  await vi.advanceTimersByTimeAsync(14_000);
  expect(meCalls, 'no re-read while still retrying').toBe(before);
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(p).resolves.toMatchObject({ status: 404, code: 'not_found' });
  expect(hits['/researcher-applications']).toBe(5);
  expect(meCalls).toBe(before + 1);
  await vi.waitFor(() => expect(result.current.features).toEqual([]));
});

test('a 404 for a route with no flag is thrown at once, unchanged', async () => {
  answers['/thing'] = () => 404;
  const { result } = await signedIn();
  const before = meCalls;
  await expect(result.current.call('/thing')).rejects.toMatchObject({ status: 404, code: 'not_found' });
  expect(hits['/thing']).toBe(1);
  expect(meCalls).toBe(before);
});

test('a 404 for a flagged route whose flag is not on is not retried', async () => {
  answers['/researcher/application'] = () => 404;
  meFeatures = [];
  const hook = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  await expect(hook.result.current.call('/researcher/application')).rejects.toMatchObject({ status: 404 });
  expect(hits['/researcher/application']).toBe(1);
});
