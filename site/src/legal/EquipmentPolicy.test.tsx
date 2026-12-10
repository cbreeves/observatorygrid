// SPDX-License-Identifier: Apache-2.0
// Approved equipment and request wording (docs/design/equipment.md §8, T-059) is on the policy pages.
import type { ReactElement } from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import Privacy from './Privacy';
import Terms from './Terms';
import { LEGAL, effectiveDate } from './details';

const wrap = (el: ReactElement) => render(<MemoryRouter>{el}</MemoryRouter>);

it('Privacy lists the equipment and request-commitment rows', () => {
  wrap(<Privacy />);
  expect(screen.getByText('Equipment and observing sites')).toBeTruthy();
  expect(screen.getByText(/site locations are stored encrypted/)).toBeTruthy();
  expect(screen.getByText('Request commitments')).toBeTruthy();
  expect(screen.getByText(/Your exact location and your equipment list are never shared/)).toBeTruthy();
});

it('Terms has the Science requests and your observations section', () => {
  wrap(<Terms />);
  expect(screen.getByRole('heading', { name: /Science requests and your observations/ })).toBeTruthy();
  expect(screen.getByText(/it doesn.t license any data/)).toBeTruthy();
});

it('both pages show the bumped effective date', () => {
  expect(LEGAL.effective).toBe('2026-12-10');
  const { container } = wrap(<><Privacy /><Terms /></>);
  const dates = [...container.querySelectorAll('p.muted')].map((p) => p.textContent).filter((t) => t?.startsWith('Effective'));
  expect(dates).toEqual([`Effective ${effectiveDate}`, `Effective ${effectiveDate}`]);
});
