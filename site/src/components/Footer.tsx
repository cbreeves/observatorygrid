import { Link } from 'react-router';
import { Cluster } from '../ui';
import ContactLink from '../features/ContactLink';
import { isDraftVersion, RESEARCHER_NOTICE } from '../legal/researcherNotice';

export default function Footer() {
  return (
    <Cluster as="footer" gap={4} className="site-footer">
      <span>© {new Date().getFullYear()} ObservatoryGrid</span>
      <Link to="/terms">Terms</Link>
      <Link to="/privacy">Privacy</Link>
      <ContactLink />
      {/* Linked only once the notice is approved (T-023); the draft page stays reachable by URL for review. */}
      {!isDraftVersion(RESEARCHER_NOTICE.version) && <Link to="/privacy/researchers">Researcher privacy</Link>}
      {/* A static file from the build (tools/third-party-notices.mjs, T-123), not a route. */}
      <a href="/third-party-notices.txt">Third-party notices</a>
    </Cluster>
  );
}
