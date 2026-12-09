import { Link, NavLink } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { posts } from '../posts';

export default function Header() {
  const { status, profile, has } = useAuth();
  return (
    <header className="topbar">
      <Link to="/" className="brand">
        <img src="/favicon.svg" alt="" width={24} height={24} />
        ObservatoryGrid
      </Link>
      <nav className="topnav" aria-label="Site">
        <NavLink to={`/blog/${posts[0].slug}`} className={({ isActive }) => (isActive ? 'active' : undefined)}>
          Blog
        </NavLink>
        {/* A convenience only: the server enforces access. */}
        {status === 'signedIn' && (has('admin') || has('usage:read')) && (
          <NavLink to="/admin" className={({ isActive }) => (isActive ? 'active' : undefined)}>
            Admin
          </NavLink>
        )}
      </nav>
      <div className="account">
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
      </div>
    </header>
  );
}
