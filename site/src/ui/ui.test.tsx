// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CheckField, Cluster, Field, FieldGroup, Group, PageHeader, Stack, Toolbar } from '.';

afterEach(cleanup);

test('Field puts the marker inside the <label>, after the label text', () => {
  render(
    <Field id="f" label="Institution" marker={<span data-testid="marker">👁</span>}>
      <input type="text" />
    </Field>,
  );
  const label = document.querySelector('label')!;
  expect(label.getAttribute('for')).toBe('f');
  const marker = screen.getByTestId('marker');
  expect(label.contains(marker)).toBe(true);
  expect(label.textContent).toBe('Institution👁');
  // The text comes first: the marker follows the label's text node.
  expect(label.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  expect(screen.getByLabelText(/Institution/).id).toBe('f');
});

test('Field links its hint and error with aria-describedby, and renders them after the control', () => {
  render(
    <Field id="site" label="Website" hint="Starts with https://" error="Use a full https:// address.">
      <input type="url" />
    </Field>,
  );
  const input = screen.getByLabelText('Website');
  expect(input.getAttribute('aria-describedby')).toBe('site-hint site-error');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  const hint = document.getElementById('site-hint')!;
  const error = document.getElementById('site-error')!;
  expect(hint.textContent).toBe('Starts with https://');
  expect(error.textContent).toBe('Use a full https:// address.');
  expect(error.getAttribute('role')).toBe('alert');
  const follows = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  expect(follows(input, hint)).toBe(true);
  expect(follows(hint, error)).toBe(true);
});

test('Field without hint or error sets no aria-describedby and keeps the control’s own', () => {
  render(<Field id="a" label="A"><input /></Field>);
  expect(screen.getByLabelText('A').hasAttribute('aria-describedby')).toBe(false);
  expect(screen.getByLabelText('A').hasAttribute('aria-invalid')).toBe(false);
  cleanup();
  render(<Field id="b" label="B" hint="h"><input aria-describedby="other" /></Field>);
  expect(screen.getByLabelText('B').getAttribute('aria-describedby')).toBe('other b-hint');
});

test('Group renders its actions inside the group element, in its footer, never as a sibling', () => {
  const { container } = render(
    <Group title="Roles" actions={<button type="button">Review changes</button>}>
      <p>Body</p>
    </Group>,
  );
  const group = container.querySelector('.group')!;
  const button = screen.getByRole('button', { name: 'Review changes' });
  expect(group.contains(button)).toBe(true);
  const footer = button.closest('.group-footer')!;
  expect(footer).toBeTruthy();
  expect(footer.parentElement).toBe(group);
  expect(group.lastElementChild).toBe(footer);
  expect(container.children).toHaveLength(1);
  expect(screen.getByRole('region', { name: 'Roles' })).toBe(group);
});

test('Group without actions has no footer; the danger tone adds its class', () => {
  const { container } = render(<Group tone="danger"><p>x</p></Group>);
  expect(container.querySelector('.group-footer')).toBeNull();
  expect(container.querySelector('.group')!.classList.contains('group-danger')).toBe(true);
});

test('FieldGroup uses fieldset and legend, and links its hint and error', () => {
  render(
    <FieldGroup id="areas" legend="Research areas" hint="Choose at least one." error="Required">
      <label><input type="checkbox" /> Variable stars</label>
    </FieldGroup>,
  );
  const fieldset = screen.getByRole('group', { name: 'Research areas' });
  expect(fieldset.tagName).toBe('FIELDSET');
  expect(fieldset.querySelector(':scope > legend')?.textContent).toBe('Research areas');
  expect(fieldset.getAttribute('aria-describedby')).toBe('areas-hint areas-error');
  expect(fieldset.contains(screen.getByRole('checkbox'))).toBe(true);
});

test('CheckField puts the checkbox inside its label, before the text', () => {
  render(<CheckField label="I agree"><input type="checkbox" /></CheckField>);
  const box = screen.getByLabelText('I agree');
  expect(box.closest('label')!.lastElementChild!.textContent).toBe('I agree');
});

test('Stack and Cluster set their gap class and element', () => {
  const { container } = render(
    <>
      <Stack gap={5}><p>a</p></Stack>
      <Cluster as="nav" gap={4} aria-label="x"><a href="/a">a</a></Cluster>
    </>,
  );
  expect(container.querySelector('div.stack.gap-5')).toBeTruthy();
  const nav = container.querySelector('nav.cluster.gap-4')!;
  expect(nav.getAttribute('aria-label')).toBe('x');
});

test('Toolbar and PageHeader render their parts', () => {
  render(
    <>
      <PageHeader title="Roles" description="Who can do what." actions={<button type="button">New</button>} />
      <Toolbar end={<button type="button">Add</button>}><input aria-label="Search" /></Toolbar>
    </>,
  );
  expect(screen.getByRole('heading', { level: 1, name: 'Roles' })).toBeTruthy();
  expect(screen.getByText('Who can do what.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add' }).closest('.toolbar')).toBeTruthy();
});
