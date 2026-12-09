// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Field, Tip } from '.';

vi.mock('../help/glossary', () => ({
  glossaryEntry: () => ({ term: 'Term', definition: 'What it means.' }),
}));

afterEach(cleanup);

const tip = () => screen.getByRole('tooltip', { hidden: true });
const button = () => screen.getByRole('button', { name: 'About Term' });

test('closed by default; the button is described by the tooltip', () => {
  render(<Tip term="mfa" />);
  expect(tip().hidden).toBe(true);
  expect(button().getAttribute('aria-describedby')).toBe(tip().id);
  expect(tip().textContent).toContain('What it means.');
});

test('keyboard focus opens it, Escape closes it, blur resets it', () => {
  render(<Tip term="mfa" />);
  fireEvent.focus(button());
  expect(tip().hidden).toBe(false);
  fireEvent.keyDown(button(), { key: 'Escape' });
  expect(tip().hidden).toBe(true);
  fireEvent.blur(button());
  fireEvent.focus(button());
  expect(tip().hidden).toBe(false);
  fireEvent.blur(button());
  expect(tip().hidden).toBe(true);
});

test('hover opens it and keeps it open over its own text; leaving closes it', () => {
  const { container } = render(<Tip term="mfa" />);
  const wrap = container.querySelector('.tip')!;
  fireEvent.mouseEnter(wrap);
  expect(tip().hidden).toBe(false);
  // Moving from the button onto the text stays inside the wrapper: still open.
  fireEvent.mouseOver(tip());
  expect(tip().hidden).toBe(false);
  fireEvent.mouseLeave(wrap);
  expect(tip().hidden).toBe(true);
});

test('a tap (click) opens it and Escape closes it', () => {
  render(<Tip term="mfa" />);
  fireEvent.click(button());
  expect(tip().hidden).toBe(false);
  fireEvent.keyDown(button(), { key: 'Escape' });
  expect(tip().hidden).toBe(true);
});

test('Field with a tip puts the tip beside, not inside, the label', () => {
  render(
    <Field id="f" label="Code" tip="mfa"><input /></Field>,
  );
  expect(screen.getByLabelText('Code').id).toBe('f');
  expect(document.querySelector('label')!.contains(button())).toBe(false);
});
