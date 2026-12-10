// SPDX-License-Identifier: Apache-2.0
// Approved contact-message wording (docs/design/contact-inbox.md §7, T-108) is on the Privacy Policy.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import Privacy from './Privacy';

it('Privacy lists the contact-message row', () => {
  render(<MemoryRouter><Privacy /></MemoryRouter>);
  expect(screen.getByText('Messages you send us')).toBeTruthy();
  expect(screen.getByText(/as a public GitHub issue, without your name, email or account/)).toBeTruthy();
  expect(screen.getByText(/Closed messages are deleted after one year/)).toBeTruthy();
  expect(screen.getByText(/one-way code derived from your IP address \(deleted within 48 hours\), never the address itself/)).toBeTruthy();
});
