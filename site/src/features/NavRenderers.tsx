// SPDX-License-Identifier: Apache-2.0
import { NavLink } from 'react-router';
import { Cluster, Stack } from '../ui';
import { useAccessState } from './access';
import { visibleItems, type NavItem, type NavPlace } from './nav';

export function useNavItems(place: NavPlace): NavItem[] {
  return visibleItems(place, useAccessState());
}

const active = ({ isActive }: { isActive: boolean }) => (isActive ? 'active' : undefined);

/** The header's links (the brand and account controls stay in Header). */
export function TopNav() {
  const items = useNavItems('top');
  return (
    <Cluster as="nav" gap={4} className="topnav" aria-label="Site">
      {items.map((i) => (
        <NavLink key={i.id} to={i.to} className={active}>{i.label}</NavLink>
      ))}
    </Cluster>
  );
}

/** The app pages' left nav. Renders nothing, and leaves no column, when it has no visible items. */
export function LeftNav() {
  const items = useNavItems('left');
  if (items.length === 0) return null;
  return (
    <nav className="leftnav" aria-label="App">
      <Stack as="ul" gap={1}>
        {items.map((i) => (
          <li key={i.id}>
            <NavLink to={i.to} className={active}>{i.label}</NavLink>
          </li>
        ))}
      </Stack>
    </nav>
  );
}
