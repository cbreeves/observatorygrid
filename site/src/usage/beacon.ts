// SPDX-License-Identifier: Apache-2.0
// Usage beacon (docs/design/usage-counting.md §3, §4): reports a page view by route pattern.
// No cookies, no storage, no identifiers; nothing here may delay navigation.
import { useEffect, useRef } from 'react';
import { matchRoutes, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { canSee } from '../features/access';

/** Route patterns of App.tsx. Keep in step with it and with api/src/lib/usage-pages.ts. */
export const BEACON_ROUTES = [
  '/',
  '/register',
  '/signin',
  '/profile',
  '/researcher',
  '/equipment',
  '/requests',
  '/requests/committed',
  '/responses',
  '/responses/:id',
  '/costs',
  '/requests/:id',
  '/requests/mine',
  '/requests/new',
  '/requests/:id/edit',
  '/requests/:id/commitments',
  '/requests/:id/responses',
  '/help',
  '/help/:id',
  '/contact',
  '/terms',
  '/privacy',
  '/privacy/researchers',
  '/legal/observation-license',
  '/blog',
  '/blog/:slug',
  '/guides/establishing-the-static-foundation',
] as const;

/** Routes that only redirect: the page they lead to is the one counted. */
const REDIRECTS: ReadonlySet<string> = new Set(['/blog', '/guides/establishing-the-static-foundation']);
/** Patterns whose slug is public content and may be reported. */
const PUBLIC_CONTENT: ReadonlySet<string> = new Set(['/blog/:slug']);

const ROUTE_OBJECTS = BEACON_ROUTES.map((path) => ({ path }));

export interface ViewBody {
  page: string;
  slug?: string;
  entry?: true;
  referrerHost?: string;
  signedIn: boolean;
}

// The first counted view after a full page load. A module variable, never storage.
let entryPending = true;

/** For tests: pretend the page was just loaded. */
export function resetBeaconForTests(): void {
  entryPending = true;
}

export function trackingDisabled(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1';
}

function otherSiteHost(): string | undefined {
  if (!document.referrer) return undefined;
  try {
    const host = new URL(document.referrer).hostname;
    return host && host !== window.location.hostname ? host : undefined;
  } catch {
    return undefined;
  }
}

/** Sends one view for `pathname`. Fire and forget; never throws. Returns whether a request was made. */
export function sendView(pathname: string, signedIn: boolean): boolean {
  try {
    if (trackingDisabled()) return false;
    const match = matchRoutes(ROUTE_OBJECTS, pathname)?.[0];
    const pattern = match?.route.path;
    if (pattern && REDIRECTS.has(pattern)) return false;
    const body: ViewBody = { page: pattern ?? 'other', signedIn };
    const slug = match?.params.slug;
    if (pattern && PUBLIC_CONTENT.has(pattern) && slug) body.slug = slug;
    if (entryPending) {
      entryPending = false;
      body.entry = true;
      const host = otherSiteHost();
      if (host) body.referrerHost = host;
    }
    fetch('/api/usage/view', {
      method: 'POST',
      keepalive: true,
      headers: { 'x-og-request': '1', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

/** Call once, inside the router and AuthProvider: one beacon per route change, none for admins. */
export function useUsageBeacon(): void {
  const { status, permissions, features, has } = useAuth();
  const location = useLocation();
  const sentKey = useRef<string | null>(null);
  // Wait until we know who is browsing, so an admin's first view is never counted.
  const known = status === 'signedOut' || (status === 'signedIn' && permissions.length > 0);
  const admin = known && has('admin');
  const signedIn = status === 'signedIn';
  // Nothing is sent unless the usage-counting flag is on for this visitor (docs/design/feature-flags.md §7).
  const counting = known && canSee({ feature: 'usage-counting' }, { signedIn, permissions, features });
  useEffect(() => {
    if (!known || !counting || admin || sentKey.current === location.key) return;
    sentKey.current = location.key;
    sendView(location.pathname, signedIn);
  }, [known, counting, admin, signedIn, location.key, location.pathname]);
}
