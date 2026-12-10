// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { build } from 'vite';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import UiGallery, { GALLERY_MARKER } from './UiGallery';

afterEach(cleanup);

test('the gallery shows the primitives and opens its dialog', () => {
  render(<UiGallery />);
  expect(screen.getByRole('heading', { level: 1, name: 'UI gallery' })).toBeTruthy();
  expect(screen.getByRole('group', { name: /Research areas/ })).toBeTruthy();
  expect(screen.getByRole('table')).toBeTruthy();
  expect(screen.getAllByRole('tab')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: 'Open dialog' }));
  expect(screen.getByRole('dialog', { name: /Delete the role/ })).toBeTruthy();
});

test('the gallery has no axe violations and a sensible tab order', async () => {
  const { container } = render(<UiGallery />);
  await expectNoAxeViolations(container);
  // No positive tabIndex anywhere, and the order is the reading order of the page.
  expect([...container.querySelectorAll<HTMLElement>('[tabindex]')].filter((e) => e.tabIndex > 0)).toEqual([]);
  await expectTabOrder(container, [
    "Page action",
    "Primary",
    "Secondary",
    "Quiet",
    "Danger",
    "Small",
    "Small secondary",
    "Link button",
    "ⓘAbout Feature flag",
    "ⓘAbout Audit log",
    "Institution",
    "ⓘAbout Two-factor authentication (MFA)",
    "Authenticator code",
    "Department👁 (shown to observers)",
    "Website",
    "Kind of institution👁 (shown to observers)",
    "Near-term goals",
    "Variable stars",
    "Exoplanet transits",
    "Monthly",
    "I confirm the information is accurate.",
    "Save",
    "Cancel",
    "Delete account",
    "Search",
    "Filter",
    "New role",
    "Edit",
    "Delete",
    "Edit",
    "Delete",
    "Edit",
    "Delete",
    "Tab one",
    "Open dialog"
  ]);
});

test('the production build contains no gallery code', { timeout: 120_000 }, async () => {
  // Vitest sets NODE_ENV=test, which makes `vite build` a development build (import.meta.env.DEV
  // true, jsxDEV); build as `npm run build` does, with NODE_ENV=production.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  let result: { output: { type: string; code?: string; moduleIds?: string[]; fileName: string }[] };
  try {
    result = (await build({ mode: 'production', logLevel: 'silent', build: { write: false } })) as unknown as typeof result;
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
  const chunks = result.output.filter((o) => o.type === 'chunk');
  expect(chunks.length).toBeGreaterThan(0);
  // It really is the production build: no development JSX runtime.
  expect(chunks.some((c) => c.code?.includes('jsxDEV'))).toBe(false);
  const isGallery = (id: string) => /[\\/]src[\\/]dev[\\/]/.test(id);
  for (const c of chunks) {
    expect(c.moduleIds?.some(isGallery), c.fileName).toBe(false);
    expect(c.code?.includes(GALLERY_MARKER), c.fileName).toBe(false);
    expect(c.code?.includes('/dev/ui'), c.fileName).toBe(false);
  }
});
