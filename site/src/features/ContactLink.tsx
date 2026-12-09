// SPDX-License-Identifier: Apache-2.0
// The one link to the contact form (docs/design/contact-inbox.md §3). It renders only while the `contact`
// flag is on for this visitor (the same registry entry as the /contact route), so no link leads to a 404.
import { Link, useLocation } from 'react-router';
import { useAccessState } from './access';
import { isItemVisible, navItem } from './nav';

export default function ContactLink({ label, from, onNavigate }: { label?: string; from?: string; onNavigate?: () => void }) {
  const state = useAccessState();
  const { pathname } = useLocation();
  if (!isItemVisible('contact', state)) return null;
  // `from`: the page the visitor came from, offered as a technical detail (never sent unless they tick it).
  return (
    <Link to={navItem('contact').to} state={{ from: from ?? pathname }} onClick={onNavigate}>
      {label ?? navItem('contact').label}
    </Link>
  );
}
