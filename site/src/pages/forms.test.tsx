// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { Profile as ProfileData } from '../auth/api';

let profile: ProfileData;
let status = 'signedOut';

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    status, profile, profileError: null, signIn: async () => null, completeMfa: async () => undefined,
    call: async () => profile, setProfile: () => undefined, signOut: async () => undefined,
  }),
}));
vi.mock('../auth/api', async (orig) => ({
  ...(await orig<typeof import('../auth/api')>()),
  apiFetch: async () => ({ providers: ['google'], secret: 'ABCDEFGH', otpauthUri: 'otpauth://totp/x' }),
}));
vi.mock('qrcode', () => ({ default: { toString: async () => '<svg/>' } }));

import SignIn from './SignIn';
import Register from './Register';
import Profile from './Profile';
import MfaPanel from '../components/MfaPanel';
import DeleteAccountPanel from '../components/DeleteAccountPanel';

beforeEach(() => {
  profile = {
    email: 'ada@example.test', initials: 'A', givenName: 'Ada', familyName: 'L', provider: 'Cognito',
    emailVerified: true, commsOptIn: false, mfaEnabled: false,
  } as ProfileData;
});
afterEach(cleanup);

const inFooter = (name: RegExp | string) => {
  const b = screen.getByRole('button', { name });
  expect(b.closest('form')).toBeTruthy();
  expect(b.closest('.group-footer')).toBeTruthy();
  expect(b.closest('.group')!.contains(b.closest('form'))).toBe(false);
  return b;
};

describe('every form keeps its buttons in its own group footer', () => {
  test('sign in, and its forgot and reset steps', async () => {
    render(<MemoryRouter><SignIn /></MemoryRouter>);
    inFooter('Sign in');
    fireEvent.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    inFooter('Send reset code');
    expect(screen.getByRole('button', { name: 'Back to sign in' }).closest('.group-footer')).toBeTruthy();
  });

  test('social buttons are in a cluster', async () => {
    render(<MemoryRouter><SignIn /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'Continue with Google' });
    expect(link.closest('.cluster')).toBeTruthy();
  });

  test('register', () => {
    render(<MemoryRouter><Register /></MemoryRouter>);
    inFooter('Create account');
  });

  test('register: confirm code', () => {
    render(<MemoryRouter initialEntries={[{ pathname: '/register', state: { confirmEmail: 'a@example.test' } }]}><Register /></MemoryRouter>);
    inFooter('Confirm and sign in');
  });

  test('profile: the name form saves from its footer; opt-in and delete are groups', () => {
    status = 'signedIn';
    render(<MemoryRouter><Profile /></MemoryRouter>);
    inFooter('Save name');
    expect(screen.getByLabelText(/Email me ObservatoryGrid updates/).closest('.group')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete my account…' }).closest('.group-danger')).toBeTruthy();
    status = 'signedOut';
  });

  test('MFA enrol and disable', async () => {
    render(<MemoryRouter><MfaPanel profile={profile} onChange={() => undefined} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Set up authenticator app' }));
    await waitFor(() => inFooter('Turn on'));
    cleanup();
    render(<MemoryRouter><MfaPanel profile={{ ...profile, mfaEnabled: true }} onChange={() => undefined} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    inFooter('Turn off');
  });

  test('delete account is a danger group with its buttons in the footer', () => {
    render(<MemoryRouter><DeleteAccountPanel profile={profile} /></MemoryRouter>);
    const open = screen.getByRole('button', { name: 'Delete my account…' });
    expect(open.closest('.group-danger')).toBeTruthy();
    expect(open.closest('.group-footer')).toBeTruthy();
    fireEvent.click(open);
    inFooter('Delete my account');
    expect(screen.getByRole('button', { name: 'Cancel' }).closest('.group-footer')).toBeTruthy();
  });
});
