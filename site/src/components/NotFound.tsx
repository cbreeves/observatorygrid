import { useEffect } from 'react';
import { Link } from 'react-router';

export default function NotFound() {
  useEffect(() => {
    document.title = 'Not found | ObservatoryGrid';
  }, []);

  return (
    <article className="post">
      <h1>Page not found</h1>
      <p>
        That page doesn't exist. <Link to="/">Return to the blog</Link>.
      </p>
    </article>
  );
}
