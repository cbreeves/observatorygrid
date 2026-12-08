import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { usePageTitle } from '../usePageTitle';
import { posts } from '../posts';

export default function Landing() {
  usePageTitle('');
  const { status, profile } = useAuth();
  const [params] = useSearchParams();
  return (
    <div className="page landing">
      {params.get('deleted') === '1' && (
        <p className="info" role="status">
          Your account has been deleted. Remaining backup copies are removed within 30 days.
        </p>
      )}
      <section className="hero">
        <p className="eyebrow">ObservatoryGrid</p>
        <h1>Share your scope time with the researchers who need it.</h1>
        <p className="lede">
          ObservatoryGrid is a marketplace where amateur astronomers offer time on their telescopes and
          researchers book it for their observations. It is being built in the open on AWS, and the build
          journal below documents each step.
        </p>
        {status === 'signedIn' && profile ? (
          <div className="actions">
            <Link to="/profile" className="button">Go to your profile</Link>
          </div>
        ) : (
          <div className="actions">
            <Link to="/register" className="button">Create an account</Link>
            <Link to="/signin" className="button button-quiet">Sign in</Link>
          </div>
        )}
      </section>

      <section className="recent">
        <h2>From the build journal</h2>
        <ul className="post-list">
          {posts.slice(0, 3).map((post) => (
            <li key={post.slug}>
              <Link to={`/blog/${post.slug}`}>{post.title}</Link>
              <p>{post.description}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
