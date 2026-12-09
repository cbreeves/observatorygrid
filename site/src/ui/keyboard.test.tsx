// SPDX-License-Identifier: Apache-2.0
import { useRef, useState } from 'react';
import { afterEach, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { RouteFocus, SkipLink } from '../components/RouteFocus';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import { Dialog, Main, Tabs, tabDomId } from '.';

afterEach(cleanup);

function DialogDemo() {
  const [open, setOpen] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      {open && (
        <Dialog
          title="Delete?"
          onClose={() => setOpen(false)}
          initialFocus={cancel}
          footer={<><button ref={cancel} type="button">Cancel</button><button type="button">Delete</button></>}
        >
          <input aria-label="Reason" />
        </Dialog>
      )}
    </div>
  );
}

test('dialog: starts on the safe button, traps Tab, closes on Escape and returns focus to the opener', async () => {
  const user = userEvent.setup();
  const { container } = render(<DialogDemo />);
  const opener = screen.getByRole('button', { name: 'Open' });
  await user.click(opener);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  await expectNoAxeViolations(container);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  await user.tab(); // wraps to the first focusable
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Reason' }));
  await user.tab({ shift: true }); // wraps back to the last
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test('dialog: without initialFocus the first field gets focus; a busy dialog ignores Escape', async () => {
  const user = userEvent.setup();
  render(
    <Dialog title="Busy" onClose={() => { throw new Error('closed'); }} dismissible={false}>
      <input aria-label="First" />
      <button type="button">Go</button>
    </Dialog>,
  );
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'First' }));
  await user.keyboard('{Escape}');
  expect(screen.getByRole('dialog')).toBeTruthy();
});

function TabsDemo() {
  const [sel, setSel] = useState('a');
  return (
    <div>
      <Tabs tabs={[{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }]} selected={sel} onSelect={setSel} label="Letters" idPrefix="t" panelId="p" />
      <div id="p" role="tabpanel" aria-labelledby={tabDomId('t', sel)}><button type="button">In panel</button></div>
    </div>
  );
}

test('tabs: one tab stop, arrows, Home and End move and select, then the panel follows', async () => {
  const user = userEvent.setup();
  const { container } = render(<TabsDemo />);
  await expectNoAxeViolations(container);
  expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  await expectTabOrder(container, ['Alpha', 'In panel']);
  screen.getByRole('tab', { name: 'Alpha' }).focus();
  await user.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Beta' }));
  expect(screen.getByRole('tab', { name: 'Beta' }).getAttribute('aria-selected')).toBe('true');
  await user.keyboard('{End}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Gamma' }));
  await user.keyboard('{ArrowRight}'); // wraps
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Alpha' }));
  await user.keyboard('{End}{Home}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Alpha' }));
  await user.keyboard('{ArrowLeft}'); // wraps back
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Gamma' }));
});

function Nav() {
  const go = useNavigate();
  return <button type="button" onClick={() => go('/two')}>Go</button>;
}

test('skip link is first and focuses main; route change moves focus to the h1', async () => {
  const user = userEvent.setup();
  const { container } = render(
    <MemoryRouter initialEntries={['/one']}>
      <SkipLink />
      <RouteFocus />
      <Nav />
      <Main>
        <Routes>
          <Route path="/one" element={<h1>One</h1>} />
          <Route path="/two" element={<h1>Two</h1>} />
        </Routes>
      </Main>
    </MemoryRouter>,
  );
  await expectTabOrder(container, ['Skip to main content', 'Go']);
  await user.click(screen.getByRole('link', { name: 'Skip to main content' }));
  expect(document.activeElement).toBe(container.querySelector('main'));
  await user.click(screen.getByRole('button', { name: 'Go' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Two' }));
  expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
});
