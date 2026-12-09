import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import { ApiError, type Profile as ProfileData } from '../auth/api';
import DeleteAccountPanel from '../components/DeleteAccountPanel';
import MfaPanel from '../components/MfaPanel';
import ResearcherStatusLine from '../researcher/ResearcherStatusLine';

const PROVIDER_NAMES: Record<string, string> = {
  Cognito: 'Email and password',
  Google: 'Google',
  Facebook: 'Facebook',
  SignInWithApple: 'Apple',
};

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' });

export default function Profile() {
  usePageTitle('Your profile');
  const { status, profile, profileError, call, setProfile, signOut } = useAuth();
  const navigate = useNavigate();
  const [names, setNames] = useState({ givenName: '', familyName: '' });
  const [message, setMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (profile) setNames({ givenName: profile.givenName, familyName: profile.familyName });
  }, [profile]);

  if (status === 'signedOut') return <Navigate to="/signin" replace />;
  if (!profile) {
    return (
      <div className="page">
        {profileError ? (
          <>
            <p className="error" role="alert">{profileError}</p>
            <button className="button button-quiet" type="button" onClick={() => void signOut()}>Sign out</button>
          </>
        ) : (
          <p>Loading…</p>
        )}
      </div>
    );
  }

  async function save(body: Partial<ProfileData>, success: string) {
    setBusy(true);
    setMessage(null);
    try {
      setProfile(await call<ProfileData>('/profile', { method: 'PATCH', body }));
      setMessage({ kind: 'info', text: success });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not save. Please try again.' });
    } finally {
      setBusy(false);
    }
  }

  const submitNames = (e: FormEvent) => {
    e.preventDefault();
    void save({ givenName: names.givenName.trim(), familyName: names.familyName.trim() }, 'Your name has been updated.');
  };

  const toggleComms = (optIn: boolean) =>
    void save(
      { commsOptIn: optIn },
      optIn ? 'You will receive ObservatoryGrid updates by email.' : 'You will no longer receive update emails.',
    );

  const doSignOut = async () => {
    await signOut();
    navigate('/', { replace: true });
  };

  return (
    <div className="page profile-page">
      <div className="profile-head">
        <span className="avatar avatar-large" aria-hidden="true">{profile.initials}</span>
        <div>
          <h1>{`${profile.givenName} ${profile.familyName}`.trim() || 'Your profile'}</h1>
          <p className="muted">
            {profile.email} · Signs in with {PROVIDER_NAMES[profile.provider] ?? profile.provider}
            {profile.createdAt && <> · Member since {dateFormat.format(new Date(profile.createdAt))}</>}
          </p>
        </div>
      </div>

      {message && <p className={message.kind} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}

      <section className="panel">
        <h2>Name</h2>
        <form className="form" onSubmit={submitNames}>
          <div className="row">
            <label>
              First name
              <input required maxLength={100} autoComplete="given-name" value={names.givenName}
                onChange={(e) => setNames((n) => ({ ...n, givenName: e.target.value }))} />
            </label>
            <label>
              Last name
              <input required maxLength={100} autoComplete="family-name" value={names.familyName}
                onChange={(e) => setNames((n) => ({ ...n, familyName: e.target.value }))} />
            </label>
          </div>
          <button className="button" type="submit" disabled={busy}>Save name</button>
        </form>
      </section>

      <MfaPanel profile={profile} onChange={setProfile} />

      <section className="panel">
        <h2>Email communications</h2>
        <p>
          ObservatoryGrid only sends updates and news to people who ask for them. Account emails, such as
          verification codes and password resets, are sent either way.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={profile.commsOptIn}
            disabled={busy || (!profile.emailVerified && !profile.commsOptIn)}
            onChange={(e) => toggleComms(e.target.checked)}
          />
          <span>Email me ObservatoryGrid updates and news at {profile.email}.</span>
        </label>
        {!profile.emailVerified && <p className="hint">Verify your email address to opt in.</p>}
        {profile.commsUpdatedAt && (
          <p className="hint">Last changed {dateFormat.format(new Date(profile.commsUpdatedAt))}.</p>
        )}
      </section>

      <ResearcherStatusLine />

      <DeleteAccountPanel profile={profile} />

      <button className="button button-quiet" type="button" onClick={() => void doSignOut()}>Sign out</button>
    </div>
  );
}
