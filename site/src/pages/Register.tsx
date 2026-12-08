import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import { ApiError, apiFetch } from '../auth/api';
import CommsNotice from '../components/CommsNotice';
import LegalNotice from '../components/LegalNotice';
import SocialButtons from '../components/SocialButtons';

type Step = 'details' | 'confirm';

export default function Register() {
  usePageTitle('Create your account');
  const { status, signIn } = useAuth();
  const navigate = useNavigate();
  // Arriving from sign-in with an unconfirmed account: go straight to the code step.
  const confirmEmail = (useLocation().state as { confirmEmail?: string } | null)?.confirmEmail;
  const [step, setStep] = useState<Step>(confirmEmail ? 'confirm' : 'details');
  const [form, setForm] = useState({ givenName: '', familyName: '', email: confirmEmail ?? '', password: '' });
  const [code, setCode] = useState('');
  const [destination, setDestination] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === 'signedIn') return <Navigate to="/profile" replace />;

  const update = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const submitDetails = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await apiFetch<{ destination?: string }>('/auth/register', { body: form });
      setDestination(r.destination);
      setStep('confirm');
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await apiFetch('/auth/confirm', { body: { email: form.email, code: code.trim() } });
      if (!form.password) {
        navigate('/signin?confirmed=1', { replace: true });
        return;
      }
      // The password is still in memory from the previous step; sign straight in.
      // (A brand-new account has no MFA, so signIn completes here.)
      await signIn(form.email, form.password);
      setForm((f) => ({ ...f, password: '' }));
      navigate('/profile', { replace: true });
    });
  };

  const resend = () =>
    void run(async () => {
      await apiFetch('/auth/resend', { body: { email: form.email } });
      setInfo('A new code is on its way.');
    });

  return (
    <div className="page auth-page">
      <h1>Create your account</h1>

      {step === 'details' ? (
        <>
          <SocialButtons />
          <form className="form" onSubmit={submitDetails} noValidate={false}>
            <div className="row">
              <label>
                First name
                <input required maxLength={100} autoComplete="given-name" value={form.givenName} onChange={update('givenName')} />
              </label>
              <label>
                Last name
                <input required maxLength={100} autoComplete="family-name" value={form.familyName} onChange={update('familyName')} />
              </label>
            </div>
            <label>
              Email
              <input required type="email" maxLength={254} autoComplete="email" value={form.email} onChange={update('email')} />
            </label>
            <label>
              Password
              <input
                required
                type="password"
                minLength={12}
                maxLength={256}
                autoComplete="new-password"
                value={form.password}
                onChange={update('password')}
                aria-describedby="password-hint"
              />
              <span id="password-hint" className="hint">At least 12 characters, with upper- and lowercase letters and a number.</span>
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="button" type="submit" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
          </form>
        </>
      ) : (
        <form className="form" onSubmit={submitCode}>
          <p>
            We sent a verification code to {destination ?? form.email}. Enter it below to finish registering.
          </p>
          <label>
            Verification code
            <input required inputMode="numeric" autoComplete="one-time-code" maxLength={16} value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          {info && <p className="info" role="status">{info}</p>}
          <button className="button" type="submit" disabled={busy}>{busy ? 'Confirming…' : 'Confirm and sign in'}</button>
          <button className="link-button" type="button" onClick={resend} disabled={busy}>Send a new code</button>
        </form>
      )}

      <CommsNotice />
      <LegalNotice />

      <p className="switch">
        Already registered? <Link to="/signin">Sign in</Link>
      </p>
    </div>
  );
}
