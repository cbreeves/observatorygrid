import { useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { ApiError, apiFetch, type Profile } from '../auth/api';
import { ErrorNote, Field, Group } from '../ui';

type Step = 'idle' | 'enroll' | 'disable';

interface Enrollment {
  secret: string;
  qr: string;
}

/** Group the base32 secret in fours so it can be typed into an app by hand. */
const grouped = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

/**
 * Two-factor authentication for email/password accounts. These calls use the
 * session cookie (handled by the auth Lambda), not the bearer JWE.
 */
export default function MfaPanel({ profile, onChange }: { profile: Profile; onChange(p: Profile): void }) {
  const [step, setStep] = useState<Step>('idle');
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (profile.provider !== 'Cognito') {
    return (
      <Group title="Two-factor authentication">
        <p>
          You sign in with {profile.provider === 'SignInWithApple' ? 'Apple' : profile.provider}, so two-factor
          authentication is managed in that account&rsquo;s security settings.
        </p>
      </Group>
    );
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const reset = () => {
    setStep('idle');
    setEnrollment(null);
    setCode('');
    setPassword('');
    setError(null);
  };

  const startEnroll = () =>
    void run(async () => {
      const r = await apiFetch<{ secret: string; otpauthUri: string }>('/auth/mfa/setup', { method: 'POST' });
      const svg = await QRCode.toString(r.otpauthUri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      setEnrollment({ secret: r.secret, qr: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` });
      setCode('');
      setStep('enroll');
    });

  const confirmEnroll = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await apiFetch('/auth/mfa/verify', { body: { code: code.replace(/\s/g, '') } });
      onChange({ ...profile, mfaEnabled: true });
      reset();
      setNotice('Two-factor authentication is on. You will be asked for a code each time you sign in.');
    });
  };

  const confirmDisable = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await apiFetch('/auth/mfa/disable', { body: { password, code: code.replace(/\s/g, '') } });
      onChange({ ...profile, mfaEnabled: false });
      reset();
      setNotice('Two-factor authentication is off.');
    });
  };

  if (step === 'enroll' && enrollment) {
    return (
      <form onSubmit={confirmEnroll}>
        <Group
          title="Two-factor authentication"
          actions={
            <>
              <button className="button" type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Turn on'}</button>
              <button className="button button-quiet" type="button" onClick={reset}>Cancel</button>
            </>
          }
        >
          <p>1. Scan this QR code with your authenticator app.</p>
          <img className="qr" src={enrollment.qr} alt="QR code for your authenticator app" width={192} height={192} />
          <p className="field-hint">
            Can&rsquo;t scan it? Enter this key instead: <code className="secret">{grouped(enrollment.secret)}</code>
          </p>
          <Field id="mfa-enroll-code" label="2. Enter the 6-digit code the app shows" tip="authenticator-app">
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
          </Field>
          {error && <ErrorNote>{error}</ErrorNote>}
        </Group>
      </form>
    );
  }

  if (step === 'disable') {
    return (
      <form onSubmit={confirmDisable}>
        <Group
          title="Two-factor authentication"
          actions={
            <>
              <button className="button" type="submit" disabled={busy}>{busy ? 'Turning off…' : 'Turn off'}</button>
              <button className="button button-quiet" type="button" onClick={reset}>Cancel</button>
            </>
          }
        >
          <p>To turn off two-factor authentication, confirm your password and a current code.</p>
          <Field id="mfa-disable-password" label="Password" tip="mfa">
            <input required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field id="mfa-disable-code" label="Authentication code" tip="authenticator-app">
            <input
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
          {error && <ErrorNote>{error}</ErrorNote>}
        </Group>
      </form>
    );
  }

  return (
    <Group
      title="Two-factor authentication"
      actions={
        profile.mfaEnabled ? (
          <button className="button button-quiet" type="button" disabled={busy} onClick={() => { setCode(''); setStep('disable'); }}>
            Turn off
          </button>
        ) : (
          <button className="button" type="button" disabled={busy} onClick={startEnroll}>
            {busy ? 'Starting…' : 'Set up authenticator app'}
          </button>
        )
      }
    >
      <p>
        {profile.mfaEnabled
          ? 'On. Signing in with your password also needs a code from your authenticator app.'
          : 'Off. Add a code from an authenticator app (such as 1Password, Google Authenticator, or Authy) to every sign-in.'}
      </p>
      {notice && <p className="info" role="status">{notice}</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
    </Group>
  );
}
