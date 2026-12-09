// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './AuthContext';

let paths: string[];
let signedIn: boolean;

beforeEach(() => {
  paths = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace(/^\/api/, '');
    paths.push(path);
    const json = (status: number, body: unknown) => ({
      ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body,
    });
    if (path === '/auth/refresh') return signedIn ? json(200, { token: 't', expiresAt: Math.floor(Date.now() / 1000) + 900 }) : json(401, { error: 'no_session' });
    if (path === '/features') return json(200, { features: ['usage-counting'] });
    if (path === '/me') return json(200, { sub: 's', permissions: ['authenticated'], features: ['researchers'] });
    if (path === '/profile') return json(200, { email: 'a@example.test', initials: 'A' });
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;

test('signed-out visitors use GET /api/features, once', async () => {
  signedIn = false;
  const { result, rerender } = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.features).toEqual(['usage-counting']);
  rerender();
  expect(paths.filter((p) => p === '/features')).toHaveLength(1);
  expect(paths).not.toContain('/me');
});

test('signed-in users take features from /api/me, and do not fetch the public list', async () => {
  signedIn = true;
  const { result } = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.features).toEqual(['researchers']);
  expect(paths).not.toContain('/features');
});
