import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import { ApiError, apiFetch } from '../auth/api';
import CommsNotice from '../components/CommsNotice';
import LegalNotice from '../components/LegalNotice';
import SocialButtons from '../components/SocialButtons';
import { ErrorNote, Field, Group, PageHeader, Stack } from '../ui';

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
      <PageHeader title="Create your account" />

      {step === 'details' ? (
        <Stack gap={4}>
          <SocialButtons />
          <form onSubmit={submitDetails} noValidate={false}>
            <Group actions={<button className="button" type="submit" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>}>
              <Field id="register-given-name" label="First name" tip="your-name">
                <input required maxLength={100} autoComplete="given-name" value={form.givenName} onChange={update('givenName')} />
              </Field>
              <Field id="register-family-name" label="Last name">
                <input required maxLength={100} autoComplete="family-name" value={form.familyName} onChange={update('familyName')} />
              </Field>
              <Field id="register-email" label="Email" tip="account-email">
                <input required type="email" maxLength={254} autoComplete="email" value={form.email} onChange={update('email')} />
              </Field>
              <Field id="register-password" label="Password" tip="password-rules" hint="At least 12 characters, with upper- and lowercase letters and a number.">
                <input
                  required
                  type="password"
                  minLength={12}
                  maxLength={256}
                  autoComplete="new-password"
                  value={form.password}
                  onChange={update('password')}
                />
              </Field>
              {error && <ErrorNote>{error}</ErrorNote>}
            </Group>
          </form>
        </Stack>
      ) : (
        <form onSubmit={submitCode}>
          <Group
            actions={
              <>
                <button className="button" type="submit" disabled={busy}>{busy ? 'Confirming…' : 'Confirm and sign in'}</button>
                <button className="link-button" type="button" onClick={resend} disabled={busy}>Send a new code</button>
              </>
            }
          >
            <p>
              We sent a verification code to {destination ?? form.email}. Enter it below to finish registering.
            </p>
            <Field id="register-code" label="Verification code" tip="verification-code">
              <input required inputMode="numeric" autoComplete="one-time-code" maxLength={16} value={code} onChange={(e) => setCode(e.target.value)} />
            </Field>
            {error && <ErrorNote>{error}</ErrorNote>}
            {info && <p className="info" role="status">{info}</p>}
          </Group>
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
