// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('../legal/researcherNotice', async (orig) => ({
  ...(await orig<typeof import('../legal/researcherNotice')>()),
  RESEARCHER_NOTICE: { version: '2027-01', effective: '2027-01-01' },
}));
let features = ['researchers'];
vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    status: 'signedIn', permissions: ['authenticated'], features, ready: true,
    call: async () => ({
      applicant: { name: 'A', email: 'a@example.org' }, noticeVersion: '2027-01', current: { status: 'pending' },
      next: { canSubmitNew: false, canEdit: false, canWithdraw: true, canSubmitAfter: null, banned: false, isResearcher: false },
    }),
  }),
}));
import ResearcherStatusLine from './ResearcherStatusLine';

afterEach(() => {
  cleanup();
  features = ['researchers'];
});

test('once the notice is in effect, the profile shows the status and links to /researcher', async () => {
  render(<MemoryRouter><ResearcherStatusLine /></MemoryRouter>);
  await waitFor(() => expect(screen.getByText(/Application pending review/)).toBeTruthy());
  expect(screen.getByRole('link', { name: 'View details' }).getAttribute('href')).toBe('/researcher');
});

test('with the researchers flag off the profile has no researcher status or link, even with the notice in effect', () => {
  features = ['usage-counting'];
  const { container } = render(<MemoryRouter><ResearcherStatusLine /></MemoryRouter>);
  expect(container.innerHTML).toBe('');
});
