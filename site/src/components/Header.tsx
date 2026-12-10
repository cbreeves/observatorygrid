import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { TopNav } from '../features/NavRenderers';
import { Cluster } from '../ui';
import PendingCount from './PendingCount';

export default function Header() {
  const { status, profile } = useAuth();
  return (
    <Cluster as="header" gap={5} className="topbar">
      <Link to="/" className="brand">
        <img src="/favicon.svg" alt="" width={24} height={24} />
        ObservatoryGrid
      </Link>
      <TopNav />
      <PendingCount />
      <Cluster gap={2} className="account">
        {status === 'signedIn' && profile ? (
          <Link to="/profile" className="avatar" title={`${profile.givenName} ${profile.familyName}`.trim() || profile.email}>
            <span aria-hidden="true">{profile.initials}</span>
            <span className="visually-hidden">Your profile</span>
          </Link>
        ) : status === 'signedOut' ? (
          <>
            <Link to="/signin" className="button button-quiet">Sign in</Link>
            <Link to="/register" className="button">Register</Link>
          </>
        ) : null}
      </Cluster>
    </Cluster>
  );
}
