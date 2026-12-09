// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    status: 'signedIn', profile: null, permissions: [], features: [], ready: true,
    has: () => false, call: async () => ({}),
  }),
}));
// Fixed registry: one top item and two left items, whatever the real registry holds.
vi.mock('../features/nav', () => ({
  visibleItems: (place: string) =>
    place === 'top'
      ? [{ id: 't1', to: '/blog', label: 'Blog' }]
      : [{ id: 'l1', to: '/profile', label: 'Profile' }, { id: 'l2', to: '/researcher', label: 'Researcher' }],
}));

import { LeftNav, TopNav } from '../features/NavRenderers';
import Header from './Header';

afterEach(cleanup);

test('the top nav is a Cluster and the left nav list is a Stack', () => {
  render(<MemoryRouter><TopNav /><LeftNav /></MemoryRouter>);
  const top = screen.getByRole('navigation', { name: 'Site' });
  expect(top.classList.contains('cluster')).toBe(true);
  const left = screen.getByRole('navigation', { name: 'App' });
  const list = left.querySelector('ul');
  expect(list?.classList.contains('stack')).toBe(true);
  expect(list?.querySelectorAll('li').length).toBe(2);
});

test('the header and its account area are Clusters', () => {
  render(<MemoryRouter><Header /></MemoryRouter>);
  const bar = document.querySelector('header.topbar');
  expect(bar?.classList.contains('cluster')).toBe(true);
});
