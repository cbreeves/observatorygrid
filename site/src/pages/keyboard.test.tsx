// SPDX-License-Identifier: Apache-2.0
// Keyboard order and axe checks for the public pages and the account screens (ui.md "Keyboard and focus").
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { Profile as ProfileData } from '../auth/api';
import { ApiError } from '../auth/api';

let profile: ProfileData;
let status = 'signedOut';
let apiFail: ApiError | null = null;

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    status, profile: status === 'signedIn' ? profile : null, profileError: null, ready: true, permissions: [], features: [],
    has: () => false, signIn: async () => null, completeMfa: async () => undefined,
    call: async () => profile, setProfile: () => undefined, signOut: async () => undefined,
  }),
}));
vi.mock('../auth/api', async (orig) => ({
  ...(await orig<typeof import('../auth/api')>()),
  apiFetch: async (path: string) => {
    if (apiFail && path !== '/auth/providers' && path !== '/auth/mfa/setup') throw apiFail;
    return { providers: ['google'], secret: 'ABCDEFGH', otpauthUri: 'otpauth://totp/x' };
  },
}));
vi.mock('qrcode', () => ({ default: { toString: async () => '<svg/>' } }));
vi.mock('../features/nav', () => ({
  visibleItems: (place: string) => (place === 'top' ? [{ id: 't1', to: '/blog', label: 'Blog' }] : []),
  // The contact flag is off here, so the contact links (T-110) are absent.
  isItemVisible: () => false,
  navItem: () => ({ to: '/contact', label: 'Contact us' }),
}));
vi.mock('../features/NavRenderers', async () => {
  const { Link } = await import('react-router');
  return {
    TopNav: () => <nav aria-label="Site"><Link to="/blog">Blog</Link></nav>,
    LeftNav: () => null,
    useNavItems: () => [],
  };
});

import Landing from './Landing';
import SignIn from './SignIn';
import Register from './Register';
import Profile from './Profile';
import Header from '../components/Header';
import Footer from '../components/Footer';
import BlogNav from '../components/BlogNav';
import PostPage from '../components/PostPage';
import NotFound from '../components/NotFound';
import MfaPanel from '../components/MfaPanel';
import DeleteAccountPanel from '../components/DeleteAccountPanel';
import { SkipLink } from '../components/RouteFocus';
import { Main } from '../ui';
import { posts } from '../posts';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';

beforeEach(() => {
  status = 'signedOut';
  apiFail = null;
  profile = {
    email: 'ada@example.test', initials: 'A', givenName: 'Ada', familyName: 'L', provider: 'Cognito',
    emailVerified: true, commsOptIn: false, mfaEnabled: false,
  } as ProfileData;
});
afterEach(cleanup);

/** Renders `ui` inside a `<main>` (as App does) and returns the container. */
const page = (ui: React.ReactNode, entry: string | { pathname: string; state?: unknown } = '/') =>
  render(<MemoryRouter initialEntries={[entry]}><Main>{ui}</Main></MemoryRouter>).container;

describe('public pages', () => {
  test('landing, signed out', async () => {
    const c = page(<Landing />);
    await expectTabOrder(c, ['Create an account', 'Sign in', ...posts.slice(0, 3).map((p) => p.title)]);
    await expectNoAxeViolations(c);
  });

  test('landing, signed in, and after deleting an account', async () => {
    status = 'signedIn';
    const c = page(<Landing />, '/?deleted=1');
    expect(screen.getByRole('status').textContent).toMatch(/has been deleted/);
    await expectTabOrder(c, ['Go to your profile', ...posts.slice(0, 3).map((p) => p.title)]);
    await expectNoAxeViolations(c);
  });

  test('shell: skip link, header, footer', async () => {
    const c = render(
      <MemoryRouter><SkipLink /><Header /><Main>x</Main><Footer /></MemoryRouter>,
    ).container;
    await expectTabOrder(c, ['Skip to main content', 'ObservatoryGrid', 'Blog', 'Sign in', 'Register', 'Terms', 'Privacy']);
    await expectNoAxeViolations(c);
  });

  test('shell, signed in: the profile link has a name', async () => {
    status = 'signedIn';
    const c = render(<MemoryRouter><SkipLink /><Header /><Main>x</Main><Footer /></MemoryRouter>).container;
    await expectTabOrder(c, ['Skip to main content', 'ObservatoryGrid', 'Blog', 'AYour profile', 'Terms', 'Privacy']);
    await expectNoAxeViolations(c);
  });

  test.each(posts.map((p) => [p.slug]))('blog: sidebar before the article, and no axe violations: %s', async (slug) => {
    const c = render(
      <MemoryRouter initialEntries={[`/blog/${slug}`]}>
        <BlogNav />
        <Main>
          <Routes><Route path="/blog/:slug" element={<PostPage />} /></Routes>
        </Main>
      </MemoryRouter>,
    ).container;
    const first = c.querySelector('.sidebar a');
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(first);
    expect(c.querySelector('nav')!.compareDocumentPosition(c.querySelector('main')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // That post's article (a written work, not ours to edit in this ticket) has a table with an empty header cell.
    await expectNoAxeViolations(c, slug === 'federating-cognito-with-social-providers' ? ['empty-table-header'] : []);
  });

  test('not found', async () => {
    const c = page(<NotFound />);
    await expectTabOrder(c, ['Return home']);
    await expectNoAxeViolations(c);
  });
});

describe('sign in', () => {
  const social = 'Continue with Google';

  test('sign-in form', async () => {
    const c = page(<SignIn />);
    await screen.findByRole('link', { name: social });
    await expectTabOrder(c, [social, 'Email', 'Password', 'Sign in', 'Forgot your password?', 'Terms of Service', 'Privacy Policy', 'Create an account']);
    await expectNoAxeViolations(c);
  });

  test('sign-in with an error moves focus to the message, and stays accessible', async () => {
    apiFail = new ApiError(401, 'bad', 'Incorrect email or password.');
    // sign-in goes through useAuth().signIn, so use the forgot step, which calls apiFetch
    const user = userEvent.setup();
    const c = page(<SignIn />);
    await user.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await user.type(screen.getByLabelText('Email'), 'a@example.test');
    await user.click(screen.getByRole('button', { name: 'Send reset code' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Incorrect email or password.');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    await expectNoAxeViolations(c);
  });

  test('forgot-password step', async () => {
    const user = userEvent.setup();
    const c = page(<SignIn />);
    await user.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await expectTabOrder(c, ['Email', 'Send reset code', 'Back to sign in', 'Terms of Service', 'Privacy Policy', 'Create an account']);
    await expectNoAxeViolations(c);
  });

  test('reset step', async () => {
    const user = userEvent.setup();
    const c = page(<SignIn />);
    await user.click(screen.getByRole('button', { name: 'Forgot your password?' }));
    await user.type(screen.getByLabelText('Email'), 'a@example.test');
    await user.click(screen.getByRole('button', { name: 'Send reset code' }));
    await screen.findByLabelText('Reset code');
    await expectTabOrder(c, ['ⓘAbout Reset code', 'Reset code', 'ⓘAbout Password', 'New password', 'Reset password and sign in', 'Terms of Service', 'Privacy Policy', 'Create an account']);
    await expectNoAxeViolations(c);
  });

  test('error from a social sign-in is announced', async () => {
    const c = page(<SignIn />, '/signin?error=cancelled');
    expect(screen.getByRole('alert').textContent).toBe('Sign-in was cancelled.');
    await expectNoAxeViolations(c);
  });
});

describe('register', () => {
  test('details form', async () => {
    const c = page(<Register />);
    await screen.findByRole('link', { name: 'Continue with Google' });
    await expectTabOrder(c, [
      'Continue with Google', 'ⓘAbout Your name', 'First name', 'Last name', 'ⓘAbout Email address', 'Email', 'ⓘAbout Password', 'Password', 'Create account', 'Terms of Service', 'Privacy Policy', 'Sign in',
    ].map((n) => n));
    await expectNoAxeViolations(c);
  });

  test('confirm-code step, with an error', async () => {
    apiFail = new ApiError(400, 'bad_code', 'That code is not right.');
    const user = userEvent.setup();
    const c = page(<Register />, { pathname: '/register', state: { confirmEmail: 'a@example.test' } });
    await expectTabOrder(c, ['ⓘAbout Verification code', 'Verification code', 'Confirm and sign in', 'Send a new code', 'Terms of Service', 'Privacy Policy', 'Sign in']);
    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm and sign in' }));
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    await expectNoAxeViolations(c);
  });
});

describe('profile', () => {
  test('profile with its panels', async () => {
    status = 'signedIn';
    const c = page(<Profile />);
    await expectTabOrder(c, [
      'ⓘAbout Your name', 'First name', 'Last name', 'Save name', 'Set up authenticator app', /Email me ObservatoryGrid updates/,
      'Delete my account…', 'Sign out',
    ]);
    await expectNoAxeViolations(c);
  });

  test('MFA: idle, enrolling, disabling', async () => {
    const user = userEvent.setup();
    const c = page(<MfaPanel profile={profile} onChange={() => undefined} />);
    await expectTabOrder(c, ['Set up authenticator app']);
    await expectNoAxeViolations(c);
    await user.click(screen.getByRole('button', { name: 'Set up authenticator app' }));
    const code = await screen.findByLabelText(/Enter the 6-digit code/);
    await waitFor(() => expect(document.activeElement).toBe(code));
    await expectTabOrder(c, ['ⓘAbout Authenticator app', '2. Enter the 6-digit code the app shows', 'Turn on', 'Cancel']);
    await expectNoAxeViolations(c);
    cleanup();
    const c2 = page(<MfaPanel profile={{ ...profile, mfaEnabled: true }} onChange={() => undefined} />);
    await expectTabOrder(c2, ['Turn off']);
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    await expectTabOrder(c2, ['ⓘAbout Two-factor authentication (MFA)', 'Password', 'ⓘAbout Authenticator app', 'Authentication code', 'Turn off', 'Cancel']);
    await expectNoAxeViolations(c2);
  });

  test('MFA for a social account, and an error in the disable step', async () => {
    const c = page(<MfaPanel profile={{ ...profile, provider: 'Google' }} onChange={() => undefined} />);
    await expectNoAxeViolations(c);
    cleanup();
    apiFail = new ApiError(400, 'bad', 'Wrong code.');
    const user = userEvent.setup();
    const c2 = page(<MfaPanel profile={{ ...profile, mfaEnabled: true }} onChange={() => undefined} />);
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    await user.type(screen.getByLabelText('Password'), 'x');
    await user.type(screen.getByLabelText('Authentication code'), '123456');
    await user.click(screen.getAllByRole('button', { name: 'Turn off' })[0]);
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(document.activeElement).toBe(alert));
    await expectNoAxeViolations(c2);
  });
});

describe('account deletion', () => {
  test('closed, then open (password account), then open with MFA', async () => {
    const user = userEvent.setup();
    const c = page(<DeleteAccountPanel profile={profile} />);
    await expectTabOrder(c, ['Delete my account…']);
    await expectNoAxeViolations(c);
    await user.click(screen.getByRole('button', { name: 'Delete my account…' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/Type .* to confirm/)));
    await user.type(screen.getByLabelText(/Type .* to confirm/), profile.email);
    await expectTabOrder(c, ['ⓘAbout Confirming deletion', /^Type .* to confirm$/, 'Password', 'Delete my account', 'Cancel']);
    await expectNoAxeViolations(c);
    cleanup();
    const c2 = page(<DeleteAccountPanel profile={{ ...profile, mfaEnabled: true }} />);
    await user.click(screen.getByRole('button', { name: 'Delete my account…' }));
    await user.type(screen.getByLabelText(/Type .* to confirm/), profile.email);
    await expectTabOrder(c2, ['ⓘAbout Confirming deletion', /^Type .* to confirm$/, 'Password', 'ⓘAbout Authenticator app', 'Authentication code', 'Delete my account', 'Cancel']);
    await expectNoAxeViolations(c2);
  });

  test('Cancel returns focus to the Delete button; a server error takes focus', async () => {
    const user = userEvent.setup();
    page(<DeleteAccountPanel profile={profile} />);
    await user.click(screen.getByRole('button', { name: 'Delete my account…' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete my account…' })));
    apiFail = new ApiError(403, 'bad_password', 'Incorrect password.');
    await user.click(screen.getByRole('button', { name: 'Delete my account…' }));
    await user.type(screen.getByLabelText(/Type .* to confirm/), profile.email);
    await user.type(screen.getByLabelText('Password'), 'x');
    await user.click(screen.getByRole('button', { name: 'Delete my account' }));
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
});
