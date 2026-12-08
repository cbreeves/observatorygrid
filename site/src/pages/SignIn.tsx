import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import { ApiError, apiFetch } from '../auth/api';
import LegalNotice from '../components/LegalNotice';
import SocialButtons from '../components/SocialButtons';

type Mode = 'signin' | 'forgot' | 'reset' | 'mfa';

const SOCIAL_ERRORS: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  state: 'That sign-in link expired or was already used. Please try again.',
  social: 'We could not complete sign-in with that provider. Please try again.',
  provider: 'That sign-in option is not available.',
};

export default function SignIn() {
  usePageTitle('Sign in');
  const { status, signIn, completeMfa } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(SOCIAL_ERRORS[params.get('error') ?? ''] ?? null);
  const [info, setInfo] = useState<string | null>(
    params.get('confirmed') ? 'Your email is confirmed. Sign in to continue.' : null,
  );
  const [busy, setBusy] = useState(false);

  if (status === 'signedIn') return <Navigate to="/profile" replace />;

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await action();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'mfa_expired') {
        setChallenge(null);
        setCode('');
        setMode('signin');
        setError(err.message);
      } else if (err instanceof ApiError && err.code === 'unconfirmed') {
        // Send a fresh code and finish confirmation on the registration page.
        await apiFetch('/auth/resend', { body: { email } }).catch(() => undefined);
        navigate('/register', { state: { confirmEmail: email } });
      } else {
        setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  /** Signs in, or moves to the code step when the account has MFA on. */
  async function signInOrChallenge() {
    const mfa = await signIn(email, password);
    setPassword('');
    if (mfa) {
      setChallenge(mfa.challenge);
      setCode('');
      setMode('mfa');
      return;
    }
    navigate('/profile', { replace: true });
  }

  const submitSignIn = (e: FormEvent) => {
    e.preventDefault();
    void run(signInOrChallenge);
  };

  const submitMfa = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await completeMfa(challenge!, code.replace(/\s/g, ''));
      navigate('/profile', { replace: true });
    });
  };

  const submitForgot = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await apiFetch('/auth/forgot', { body: { email } });
      setPassword('');
      setMode('reset');
      setInfo('If an account exists for that email, a reset code is on its way.');
    });
  };

  const submitReset = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await apiFetch('/auth/reset', { body: { email, code: code.trim(), password } });
      await signInOrChallenge();
    });
  };

  return (
    <div className="page auth-page">
      <h1>{mode === 'signin' ? 'Sign in' : mode === 'mfa' ? 'Enter your code' : 'Reset your password'}</h1>

      {mode === 'mfa' && (
        <form className="form" onSubmit={submitMfa}>
          <p>Open your authenticator app and enter the 6-digit code for ObservatoryGrid.</p>
          <label>
            Authentication code
            <input
              required
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="button" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify and sign in'}</button>
          <button className="link-button" type="button" onClick={() => { setChallenge(null); setError(null); setMode('signin'); }}>
            Start over
          </button>
        </form>
      )}

      {mode === 'signin' && (
        <>
          <SocialButtons />
          <form className="form" onSubmit={submitSignIn}>
            {info && <p className="info" role="status">{info}</p>}
            <label>
              Email
              <input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label>
              Password
              <input required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="button" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
            <button className="link-button" type="button" onClick={() => { setError(null); setMode('forgot'); }}>
              Forgot your password?
            </button>
          </form>
        </>
      )}

      {mode === 'forgot' && (
        <form className="form" onSubmit={submitForgot}>
          <label>
            Email
            <input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="button" type="submit" disabled={busy}>Send reset code</button>
          <button className="link-button" type="button" onClick={() => setMode('signin')}>Back to sign in</button>
        </form>
      )}

      {mode === 'reset' && (
        <form className="form" onSubmit={submitReset}>
          {info && <p className="info" role="status">{info}</p>}
          <label>
            Reset code
            <input required inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <label>
            New password
            <input required type="password" minLength={12} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <span className="hint">At least 12 characters, with upper- and lowercase letters and a number.</span>
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="button" type="submit" disabled={busy}>Reset password and sign in</button>
        </form>
      )}

      <LegalNotice />

      <p className="switch">
        New to ObservatoryGrid? <Link to="/register">Create an account</Link>
      </p>
    </div>
  );
}
