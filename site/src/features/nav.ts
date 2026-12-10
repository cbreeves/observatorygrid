// SPDX-License-Identifier: Apache-2.0
// Everything that can appear or not is declared here (docs/design/feature-flags.md §5).
// Components render from this list; none of them tests a permission or a flag itself.
import { posts } from '../posts';
import { canSee, type Access, type AccessState } from './access';

export type NavPlace = 'top' | 'left' | 'admin' | 'profile' | 'header' | 'footer' | 'route';

export interface NavItem {
  id: string;
  place: NavPlace;
  /** Absolute path, or (for `admin`) the tab id, which is also the `?tab=` value. */
  to: string;
  label: string;
  access?: Access;
  /** Shown when any item in that place is visible (the Admin link follows the admin tabs). */
  visibleIfAnyIn?: NavPlace;
}

export const NAV: NavItem[] = [
  { id: 'blog', place: 'top', to: `/blog/${posts[0].slug}`, label: 'Blog' },
  // The help center (T-086); hidden with the Help links and tips' "More in Help" until T-092 turns the flag on.
  { id: 'help', place: 'top', to: '/help', label: 'Help', access: { feature: 'help' } },
  // The contact form (T-110): linked from the footer, help and error pages only while the `contact` flag is on.
  { id: 'contact', place: 'footer', to: '/contact', label: 'Contact us', access: { feature: 'contact' } },
  { id: 'admin', place: 'top', to: '/admin', label: 'Admin', visibleIfAnyIn: 'admin' },
  // Never satisfied until T-029 sets its access: the flag is off by default.
  { id: 'researcher', place: 'left', to: '/researcher', label: 'Research Application', access: { feature: 'researchers', permission: 'authenticated' } },
  { id: 'equipment', place: 'left', to: '/equipment', label: 'Equipment', access: { feature: 'observers', permission: 'observer' } },
  { id: 'find-requests', place: 'left', to: '/requests', label: 'Find requests', access: { feature: 'requests', permission: 'observer' } },
  { id: 'my-commitments', place: 'left', to: '/requests/committed', label: 'My commitments', access: { feature: 'requests', permission: 'observer' } },
  // The observer's responses (T-075); the `responses` flag is off until T-078.
  { id: 'my-responses', place: 'left', to: '/responses', label: 'My responses', access: { feature: 'responses', permission: 'observer' } },
  // Platform costs (T-116): any signed-in user, while the `costs` flag is on.
  { id: 'platform-costs', place: 'left', to: '/costs', label: 'Platform costs', access: { feature: 'costs', permission: 'authenticated' } },
  // Researchers' science requests (T-065); the `requests` flag is off until T-068.
  { id: 'requests.mine', place: 'left', to: '/requests/mine', label: 'My requests', access: { feature: 'requests', permission: 'requests:create' } },
  // Pages and controls without a link of their own (no renderer shows this place); they use the registry for access only.
  // Responses to requests (T-076): the researcher's pages and the admin's list, while the `responses` flag is on.
  { id: 'request-responses', place: 'route', to: '/requests/mine', label: 'Responses to my requests', access: { feature: 'responses', permission: 'requests:create' } },
  { id: 'admin.responses', place: 'route', to: 'requests', label: 'Responses to a request', access: { feature: 'responses', permission: 'requests:moderate' } },
  { id: 'admin.permissions', place: 'admin', to: 'permissions', label: 'Permissions', access: { permission: 'admin' } },
  { id: 'admin.roles', place: 'admin', to: 'roles', label: 'Roles', access: { permission: 'admin' } },
  { id: 'admin.users', place: 'admin', to: 'users', label: 'Users', access: { permission: 'admin' } },
  { id: 'admin.routes', place: 'admin', to: 'routes', label: 'Routes', access: { permission: 'admin' } },
  { id: 'admin.features', place: 'admin', to: 'features', label: 'Features', access: { permission: 'admin' } },
  { id: 'admin.audit', place: 'admin', to: 'audit', label: 'Audit', access: { permission: 'admin' } },
  { id: 'admin.usage', place: 'admin', to: 'usage', label: 'Usage', access: { permission: 'usage:read' } },
  { id: 'admin.researchers', place: 'admin', to: 'researchers', label: 'Researchers', access: { feature: 'researchers', permission: 'researchers:review' } },
  { id: 'admin.inbox', place: 'admin', to: 'inbox', label: 'Inbox', access: { feature: 'contact', permission: 'inbox:manage' } },
  { id: 'admin.requests', place: 'admin', to: 'requests', label: 'Requests', access: { feature: 'requests', permission: 'requests:moderate' } },
  // The reviewers' pending count next to the admin link (T-022); same access as the tab.
  { id: 'header.pending', place: 'header', to: '/admin?tab=researchers', label: 'Pending researcher applications', access: { feature: 'researchers', permission: 'researchers:review' } },
  { id: 'profile.researcher', place: 'profile', to: '/researcher', label: 'Researcher status', access: { feature: 'researchers' } },
];

export function navItem(id: string): NavItem {
  const item = NAV.find((n) => n.id === id);
  if (!item) throw new Error(`unknown nav item ${id}`);
  return item;
}

/** The items of a place that this visitor may see. */
export function visibleItems(place: NavPlace, state: AccessState & { ready: boolean }, nav: NavItem[] = NAV): NavItem[] {
  if (!state.ready) return [];
  return nav.filter((n) => {
    if (n.place !== place) return false;
    if (n.access && !canSee(n.access, state)) return false;
    if (n.visibleIfAnyIn && visibleItems(n.visibleIfAnyIn, state, nav).length === 0) return false;
    return true;
  });
}

/** Whether one registry entry may be seen (its own access, and its `visibleIfAnyIn` children). */
export function isItemVisible(id: string, state: AccessState & { ready: boolean }): boolean {
  const item = navItem(id);
  return visibleItems(item.place, state).some((n) => n.id === id);
}
