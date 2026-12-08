import { NavLink } from 'react-router';
import { posts } from '../posts';

export default function BlogNav() {
  return (
    <nav className="sidebar" aria-label="Blog">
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
