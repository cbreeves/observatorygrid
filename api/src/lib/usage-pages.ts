// Pages the usage collector accepts, by route pattern (not by URL). Keep in step with
// the routes in site/src/App.tsx. Anything else is counted as `other`, so a page with
// a private ID or a query string in its URL can never reach a counter.
export interface UsagePage {
  pattern: string;
  /** Public content (blog posts, guides): the slug is counted too. */
  publicContent?: boolean;
}

export const USAGE_PAGES: readonly UsagePage[] = [
  { pattern: '/' },
  { pattern: '/register' },
  { pattern: '/signin' },
  { pattern: '/profile' },
  { pattern: '/researcher' },
  { pattern: '/equipment' },
  { pattern: '/requests' },
  { pattern: '/requests/committed' },
  { pattern: '/responses' },
  { pattern: '/responses/:id' },
  { pattern: '/costs' },
  { pattern: '/requests/:id' },
  { pattern: '/requests/mine' },
  { pattern: '/requests/new' },
  { pattern: '/requests/:id/edit' },
  { pattern: '/requests/:id/commitments' },
  { pattern: '/requests/:id/responses' },
  { pattern: '/help' },
  { pattern: '/help/:id' },
  { pattern: '/contact' },
  { pattern: '/terms' },
  { pattern: '/privacy' },
  { pattern: '/privacy/researchers' },
  { pattern: '/legal/observation-license' },
  { pattern: '/blog' },
  { pattern: '/blog/:slug', publicContent: true },
  { pattern: '/guides/establishing-the-static-foundation' },
];

export const SLUG = /^[a-z0-9-]{1,80}$/;

/** The counter name part(s) for a reported page: `[pattern]`, `[pattern, slug]` or `['other']`. */
export function pageParts(page: unknown, slug: unknown): string[] {
  if (typeof page !== 'string') return ['other'];
  const found = USAGE_PAGES.find((p) => p.pattern === page);
  if (!found) return ['other'];
  if (!found.publicContent || slug === undefined) return [found.pattern];
  return typeof slug === 'string' && SLUG.test(slug) ? [found.pattern, slug] : ['other'];
}
