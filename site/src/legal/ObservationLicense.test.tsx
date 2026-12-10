// SPDX-License-Identifier: Apache-2.0
// The approved Observation License text (T-069, T-077) on the Terms, Privacy Policy and license pages.
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense';
import ObservationLicensePage from './ObservationLicensePage';
import Privacy from './Privacy';
import Terms from './Terms';

const wrap = (el: React.ReactElement) => render(<MemoryRouter>{el}</MemoryRouter>);

it('the license is approved, not a draft', () => {
  expect(OBSERVATION_LICENSE.draft).toBe(false);
});

it('the license page shows every paragraph of the module text and its version', () => {
  const { container } = wrap(<ObservationLicensePage />);
  expect(screen.getByRole('heading', { level: 1, name: 'Observation License' })).toBeTruthy();
  expect(screen.getByText(new RegExp(`Version ${OBSERVATION_LICENSE.version}`))).toBeTruthy();
  const shown = [...container.querySelectorAll('p')].map((p) => p.textContent);
  for (const para of OBSERVATION_LICENSE.text.split(/\n{2,}/).slice(1)) expect(shown).toContain(para);
});

it('the Terms section 11 has the approved wording and links to the license page', () => {
  wrap(<Terms />);
  expect(screen.getByRole('heading', { name: /11\. Science requests and your observations/ })).toBeTruthy();
  expect(screen.getByText(/hosts submitted files for one/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Observation License' }).getAttribute('href')).toBe('/legal/observation-license');
});

it('the Privacy Policy has the responses row and the sharing line', () => {
  wrap(<Privacy />);
  expect(screen.getByText('Responses to science requests')).toBeTruthy();
  expect(screen.getByText(/file headers may contain your exact site location and name/)).toBeTruthy();
  expect(screen.getByText(/researcher who published a request/)).toBeTruthy();
});
