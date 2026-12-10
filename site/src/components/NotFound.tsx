import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import ContactLink from '../features/ContactLink';

export default function NotFound() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = 'Not found | ObservatoryGrid';
  }, []);

  return (
    <article className="post">
      <h1>Page not found</h1>
      <p>
        That page doesn't exist. <Link to="/">Return home</Link>.
      </p>
      <p>
        Something went wrong? <ContactLink from={pathname} label="Tell us" />
      </p>
    </article>
  );
}
