// SPDX-License-Identifier: Apache-2.0
// A draft Researcher Privacy Notice is not in effect: the general policy and the footer must not
// point to it until it is approved (T-023).
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

// The footer's contact link reads the visitor's flags; none are on here.
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedOut', permissions: [], features: [], ready: true }) }));

async function renderWith(version: string) {
  vi.resetModules();
  vi.doMock('./researcherNotice', () => ({
    RESEARCHER_NOTICE: { version, effective: null },
    isDraftVersion: (v: string) => v.endsWith('-draft'),
  }));
  const { default: Privacy } = await import('./Privacy');
  const { default: Footer } = await import('../components/Footer');
  return render(
    <MemoryRouter>
      <Privacy />
      <Footer />
    </MemoryRouter>,
  );
}

describe('links to the Researcher Privacy Notice', () => {
  it('are hidden while the notice is a draft', async () => {
    await renderWith('2026-12-draft');
    expect(screen.queryByText(/Researcher application/)).toBeNull();
    expect(screen.queryByRole('link', { name: /Researcher/ })).toBeNull();
  });

  it('appear once the notice is approved', async () => {
    await renderWith('2026-12-01');
    expect(screen.getByText(/Researcher application/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Researcher privacy|Researcher Privacy Notice/ })).toHaveLength(2);
  });
});

describe('third-party notices (T-123)', () => {
  it('are linked from the footer as the static file the build emits', async () => {
    cleanup();
    await renderWith('2026-12-draft');
    const link = screen.getByRole('link', { name: 'Third-party notices' });
    expect(link.getAttribute('href')).toBe('/third-party-notices.txt');
  });
});
