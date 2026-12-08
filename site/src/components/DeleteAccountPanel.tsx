import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, apiFetch, type Profile } from '../auth/api';
import { useAuth } from '../auth/AuthContext';

/** Permanent account deletion. Uses the session cookie, like the MFA controls. */
export default function DeleteAccountPanel({ profile }: { profile: Profile }) {
  const { signOut } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordAccount = profile.provider === 'Cognito';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/auth/account/delete', {
        body: {
          confirmEmail: confirmEmail.trim(),
          ...(passwordAccount ? { password } : {}),
          ...(passwordAccount && profile.mfaEnabled ? { code: code.replace(/\s/g, '') } : {}),
        },
      });
      await signOut().catch(() => undefined);
      navigate('/?deleted=1', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  };

  const cancel = () => {
    setOpen(false);
    setConfirmEmail('');
    setPassword('');
    setCode('');
    setError(null);
  };

  return (
    <section className="panel panel-danger">
      <h2>Delete account</h2>
      <p>
        Permanently delete your account, profile, and email subscription, and sign out everywhere. This cannot be
        undone. Your account is removed immediately; copies in encrypted backups and logs are removed within 30
        days.
      </p>
      {!open ? (
        <button className="button button-danger" type="button" onClick={() => setOpen(true)}>
          Delete my account…
        </button>
      ) : (
        <form className="form" onSubmit={submit}>
          <label>
            Type <strong>{profile.email}</strong> to confirm
            <input required autoComplete="off" spellCheck={false} value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)} />
          </label>
          {passwordAccount && (
            <label>
              Password
              <input required type="password" autoComplete="current-password" value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </label>
          )}
          {passwordAccount && profile.mfaEnabled && (
            <label>
              Authentication code
              <input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7}
                value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <button className="button button-danger" type="submit"
              disabled={busy || confirmEmail.trim().toLowerCase() !== profile.email.toLowerCase()}>
              {busy ? 'Deleting…' : 'Delete my account'}
            </button>
            <button className="button button-quiet" type="button" onClick={cancel} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
