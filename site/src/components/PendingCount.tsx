// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { useNavItems } from '../features/NavRenderers';

/** Tabs announce a decision here so the header's count is fetched again. */
export const PENDING_CHANGED = 'og:researchers-changed';
export const announceDecision = () => window.dispatchEvent(new Event(PENDING_CHANGED));

/** The reviewers' pending count (registry entry `header.pending`); renders nothing for anyone else. */
export default function PendingCount() {
  const item = useNavItems('header')[0];
  const { call } = useAuth();
  const [count, setCount] = useState<number | null>(null);
  const shown = !!item;

  useEffect(() => {
    if (!shown) {
      setCount(null);
      return;
    }
    let live = true;
    const load = () =>
      call<{ pendingCount?: number }>('/researcher-applications?limit=1').then(
        (r) => live && setCount(typeof r.pendingCount === 'number' ? r.pendingCount : null),
        () => live && setCount(null),
      );
    void load();
    window.addEventListener(PENDING_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(PENDING_CHANGED, load);
    };
  }, [shown, call]);

  if (!item || count === null) return null;
  return (
    <Link to={item.to} className="pending-count" aria-label={`${count} ${item.label.toLowerCase()}`}>
      <span aria-hidden="true">{count}</span>
    </Link>
  );
}
