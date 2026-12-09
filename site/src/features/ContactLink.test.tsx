// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

let features: string[] = [];
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({ status: 'signedOut', permissions: [], features, ready: true }),
}));

import Footer from '../components/Footer';
import NotFound from '../components/NotFound';
import { HelpCenter } from '../help/HelpCenter';

afterEach(cleanup);
const links = () => screen.queryAllByRole('link', { name: /contact us|tell us/i });

describe('contact links appear only while the contact flag is on', () => {
  test('flag off: none', () => {
    features = [];
    render(<MemoryRouter><Footer /><NotFound /><HelpCenter /></MemoryRouter>);
    expect(links()).toHaveLength(0);
  });

  test('flag on: footer, error page and help center link to /contact', () => {
    features = ['contact'];
    render(<MemoryRouter><Footer /><NotFound /><HelpCenter /></MemoryRouter>);
    const found = links();
    expect(found).toHaveLength(3);
    for (const a of found) expect(a.getAttribute('href')).toBe('/contact');
  });
});
