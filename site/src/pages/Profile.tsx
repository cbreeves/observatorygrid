import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import { ApiError, type Profile as ProfileData } from '../auth/api';
import DeleteAccountPanel from '../components/DeleteAccountPanel';
import MfaPanel from '../components/MfaPanel';
import { CheckField, ErrorNote, Field, Group, Stack } from '../ui';
import { HelpLink } from '../help/HelpLink';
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
            <ErrorNote>{profileError}</ErrorNote>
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
        <HelpLink />
      </div>

      {message && (message.kind === 'error'
        ? <ErrorNote>{message.text}</ErrorNote>
        : <p className="info" role="status">{message.text}</p>)}

      <Stack gap={5}>
        <form onSubmit={submitNames}>
          <Group title="Name" actions={<button className="button" type="submit" disabled={busy}>Save name</button>}>
            <Field id="profile-given-name" label="First name" tip="your-name">
              <input required maxLength={100} autoComplete="given-name" value={names.givenName}
                onChange={(e) => setNames((n) => ({ ...n, givenName: e.target.value }))} />
            </Field>
            <Field id="profile-family-name" label="Last name">
              <input required maxLength={100} autoComplete="family-name" value={names.familyName}
                onChange={(e) => setNames((n) => ({ ...n, familyName: e.target.value }))} />
            </Field>
          </Group>
        </form>

        <MfaPanel profile={profile} onChange={setProfile} />

        <Group title="Email communications">
          <p>
            ObservatoryGrid only sends updates and news to people who ask for them. Account emails, such as
            verification codes and password resets, are sent either way.
          </p>
          <CheckField
            label={`Email me ObservatoryGrid updates and news at ${profile.email}.`}
            hint={[
              !profile.emailVerified && 'Verify your email address to opt in.',
              profile.commsUpdatedAt && `Last changed ${dateFormat.format(new Date(profile.commsUpdatedAt))}.`,
            ].filter(Boolean).join(' ') || undefined}
          >
            <input
              type="checkbox"
              checked={profile.commsOptIn}
              disabled={busy || (!profile.emailVerified && !profile.commsOptIn)}
              onChange={(e) => toggleComms(e.target.checked)}
            />
          </CheckField>
        </Group>

        <ResearcherStatusLine />

        <DeleteAccountPanel profile={profile} />

        <div>
          <button className="button button-quiet" type="button" onClick={() => void doSignOut()}>Sign out</button>
        </div>
      </Stack>
    </div>
  );
}
