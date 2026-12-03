import { Link, NavLink } from 'react-router';
import { posts } from '../posts';

export default function BlogNav() {
  return (
    <nav className="sidebar" aria-label="Blog">
      <Link to="/" className="brand">
        <img src="/favicon.svg" alt="" width={24} height={24} />
        ObservatoryGrid
      </Link>
      <h2 className="sidebar-heading">Blog</h2>
      <ul>
        {posts.map((post) => (
          <li key={post.slug}>
            <NavLink to={`/blog/${post.slug}`}>{post.title}</NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
