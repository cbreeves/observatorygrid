// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';

let status: 'signedIn' | 'signedOut' = 'signedOut';
const call = vi.fn();
const apiFetch = vi.fn();

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    status, profile: status === 'signedIn' ? { email: 'ada@example.test' } : null, call,
    features: ['contact'], permissions: [], ready: true,
  }),
}));
vi.mock('../auth/api', async (orig) => ({
  ...(await orig<typeof import('../auth/api')>()),
  apiFetch: (...a: unknown[]) => apiFetch(...a),
}));

import { ApiError } from '../auth/api';
import Contact from './Contact';

const renderPage = (from?: string) =>
  render(<MemoryRouter initialEntries={[{ pathname: '/contact', state: from ? { from } : undefined }]}><Contact /></MemoryRouter>);

async function fill(user: ReturnType<typeof userEvent.setup>, email?: string) {
  await user.selectOptions(screen.getByLabelText('Topic'), 'bug');
  await user.type(screen.getByLabelText('Subject'), 'Broken page');
  await user.type(screen.getByLabelText('Message'), 'It does not load.');
  if (email) await user.type(screen.getByLabelText('Email'), email);
}

beforeEach(() => {
  status = 'signedOut';
  call.mockReset().mockResolvedValue({ ref: 'C-7K2QX0' });
  apiFetch.mockReset().mockResolvedValue({ ref: 'C-7K2QX0' });
});
afterEach(cleanup);

describe('contact form', () => {
  test('signed out: posts to the public route, with the honeypot empty and no details', async () => {
    const user = userEvent.setup();
    renderPage();
    await fill(user, 'grace@example.test');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText('C-7K2QX0')).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
    const [path, init] = apiFetch.mock.calls[0];
    expect(path).toBe('/contact');
    expect(init.body).toMatchObject({ topic: 'bug', subject: 'Broken page', email: 'grace@example.test', website: '' });
    expect(init.body.details).toBeUndefined();
  });

  test('signed in: uses the signed-in route, with the account email read-only until changed', async () => {
    status = 'signedIn';
    const user = userEvent.setup();
    renderPage();
    const email = screen.getByLabelText('Email') as HTMLInputElement;
    expect(email.value).toBe('ada@example.test');
    expect(email.readOnly).toBe(true);
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('C-7K2QX0');
    expect(apiFetch).not.toHaveBeenCalled();
    expect(call.mock.calls[0][0]).toBe('/contact/me');
    expect(call.mock.calls[0][1].body.email).toBe('ada@example.test');
  });

  test('signed in: "Use a different address" unlocks the email', async () => {
    status = 'signedIn';
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Use a different address' }));
    const email = screen.getByLabelText('Email') as HTMLInputElement;
    expect(email.readOnly).toBe(false);
    await user.type(email, 'other@example.test');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('C-7K2QX0');
    expect(call.mock.calls[0][1].body.email).toBe('other@example.test');
  });

  test('validation: nothing is sent, each problem is listed and shown beside its field', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText('Email'), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(apiFetch).not.toHaveBeenCalled();
    expect(screen.getByText('Choose a topic.', { selector: '.field-error' })).toBeTruthy();
    expect(screen.getByText('Subject is required.', { selector: '.field-error' })).toBeTruthy();
    expect(screen.getByText('Enter a valid email address.', { selector: '.field-error' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Subject/ })).toBeTruthy();
  });

  test('technical details are off by default and shown in full when chosen, and sent exactly as shown', async () => {
    const user = userEvent.setup();
    renderPage('/equipment');
    expect(screen.queryByText('Exactly what will be sent')).toBeNull();
    await fill(user, 'grace@example.test');
    await user.click(screen.getByLabelText('Include technical details'));
    expect(screen.getByText('Exactly what will be sent')).toBeTruthy();
    for (const label of ['Page you came from', 'App version', 'Browser', 'Screen size']) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('/equipment')).toBeTruthy();
    const shownBrowser = screen.getByText('Browser').nextElementSibling!.textContent;
    expect(shownBrowser).toBe(navigator.userAgent);
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('C-7K2QX0');
    const sent = apiFetch.mock.calls[0][1].body.details;
    expect(sent.page).toBe('/equipment');
    expect(Object.keys(sent).sort()).toEqual(['appVersion', 'browser', 'page', 'screen']);
    expect(sent.browser).toBe(shownBrowser);
  });

  test('the honeypot is hidden from assistive technology and not focusable', () => {
    renderPage();
    const trap = document.querySelector<HTMLInputElement>('input[name="website"]')!;
    expect(trap.tabIndex).toBe(-1);
    expect(trap.autocomplete).toBe('off');
    expect(trap.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: /website/i })).toBeNull();
  });

  test('success shows the reference and what happens next', async () => {
    const user = userEvent.setup();
    renderPage();
    await fill(user, 'grace@example.test');
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText(/What happens next/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('C-7K2QX0');
  });

  test('rate limit and other errors are explained', async () => {
    const user = userEvent.setup();
    renderPage();
    await fill(user, 'grace@example.test');
    apiFetch.mockRejectedValueOnce(new ApiError(429, 'rate_limited', 'x'));
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/several messages recently/);
    apiFetch.mockRejectedValueOnce(new ApiError(400, 'invalid_message', 'Some fields need attention.', false, { fields: { subject: 'Subject is required.' } }));
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(screen.getAllByText('Subject is required.').length).toBeGreaterThan(0));
    apiFetch.mockRejectedValueOnce(new ApiError(0, 'network', 'Could not reach ObservatoryGrid.'));
    fireEvent.submit(screen.getByRole('button', { name: 'Send message' }).closest('form')!);
    expect(await screen.findByText('Could not reach ObservatoryGrid.')).toBeTruthy();
  });

  test('tab order and accessibility', async () => {
    const { container } = renderPage();
    await expectTabOrder(container, [/About Topic/, 'Topic', 'Subject', 'Message', /About Email address/, 'Email', 'Name (optional)', 'Include technical details', 'Send message']);
    await expectNoAxeViolations(container);
  });
});
