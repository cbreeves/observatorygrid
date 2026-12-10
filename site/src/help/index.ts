// SPDX-License-Identifier: Apache-2.0
// The help article registry (docs/design/help.md §4). An article the visitor can't access is never
// listed, searched, linked or rendered: every consumer goes through accessibleArticles().
import { canSee, type Access, type AccessState } from '../features/access';
import { isHelpOn } from '../features/help';
import aboutHelp from './articles/about-help.html?raw';
import gettingStarted from './articles/getting-started.html?raw';
import securingYourAccount from './articles/securing-your-account.html?raw';
import yourDataAndPrivacy from './articles/your-data-and-privacy.html?raw';
import becomingAResearcher from './articles/becoming-a-researcher.html?raw';
import adminUsersAndRoles from './articles/admin-users-and-roles.html?raw';
import adminPermissions from './articles/admin-permissions.html?raw';
import adminRoutes from './articles/admin-routes.html?raw';
import adminFeatureFlags from './articles/admin-feature-flags.html?raw';
import adminAuditLog from './articles/admin-audit-log.html?raw';
import adminUsage from './articles/admin-usage.html?raw';
import adminReviewingApplications from './articles/admin-reviewing-applications.html?raw';
import yourEquipment from './articles/your-equipment.html?raw';
import imagingTrains from './articles/imaging-trains.html?raw';
import observingSites from './articles/observing-sites.html?raw';
import observerProfile from './articles/observer-profile.html?raw';
import contactingUs from './articles/contacting-us.html?raw';
import adminInbox from './articles/admin-inbox.html?raw';
import creatingARequest from './articles/creating-a-request.html?raw';
import creditPolicies from './articles/credit-policies.html?raw';
import reviewingCommitments from './articles/reviewing-commitments.html?raw';
import adminModeratingRequests from './articles/admin-moderating-requests.html?raw';

export const AREAS = [
  'Getting started',
  'Your data and privacy',
  'Becoming a researcher',
  'Equipment',
  'Finding and committing to requests',
  'Creating requests',
  'Responding and uploading',
  'Reading the analysis',
  'Administration',
] as const;

export type HelpArea = (typeof AREAS)[number];

export interface HelpArticle {
  id: string;
  title: string;
  area: HelpArea;
  summary: string;
  keywords: string[];
  /** The pages (exact paths) this article helps with: they get a Help link. */
  routes: string[];
  /** The same rule as navigation items: feature flag and permission. */
  access?: Access;
  /** A trusted HTML fragment authored in this repository (CC BY 4.0). */
  html: string;
}

/** The equipment pages: the same rule as their navigation item (observers flag, observer permission). */
const EQUIPMENT_ACCESS: Access = { feature: 'observers', permission: 'observer' };

/** Researchers' request screens: the same rule as the My requests navigation item (requests flag, requests:create). */
const REQUESTS_ACCESS: Access = { feature: 'requests', permission: 'requests:create' };

export const ARTICLES: HelpArticle[] = [
  {
    id: 'about-help',
    title: 'About help',
    area: 'Getting started',
    summary: 'How tips, the Help link and the help center work.',
    keywords: ['tips', 'help center', 'tooltip'],
    routes: ['/help'],
    html: aboutHelp,
  },
  {
    id: 'getting-started',
    title: 'Getting started',
    area: 'Getting started',
    summary: 'Create an account, confirm your email, sign in and reset a password.',
    keywords: ['register', 'sign up', 'sign in', 'verification code', 'google', 'facebook', 'apple', 'forgot password'],
    routes: ['/register', '/signin'],
    html: gettingStarted,
  },
  {
    id: 'securing-your-account',
    title: 'Securing your account',
    area: 'Getting started',
    summary: 'Set up two-factor authentication and recover access.',
    keywords: ['mfa', 'two-factor', 'authenticator', 'password', 'recovery', 'lost'],
    routes: ['/profile'],
    html: securingYourAccount,
  },
  {
    id: 'your-data-and-privacy',
    title: 'Your data and privacy',
    area: 'Your data and privacy',
    summary: 'What is stored, how usage is counted, and how to delete your account.',
    keywords: ['privacy', 'data', 'delete', 'erase', 'usage', 'cookies', 'email'],
    routes: ['/profile'],
    html: yourDataAndPrivacy,
  },
  {
    id: 'becoming-a-researcher',
    title: 'Becoming a researcher',
    area: 'Becoming a researcher',
    summary: 'Who should apply, what reviewers check, what observers see and what happens after a decision.',
    keywords: ['researcher', 'application', 'apply', 'reviewer', 'observer', 'orcid'],
    routes: ['/researcher'],
    access: { feature: 'researchers' },
    html: becomingAResearcher,
  },
  {
    id: 'admin-users-and-roles',
    title: 'Users and roles',
    area: 'Administration',
    summary: 'Find a person, see why they hold each permission, and change their roles and grants.',
    keywords: ['users', 'roles', 'grants', 'revoke', 'sign out', 'mfa', 'effective permissions'],
    routes: ['/admin'],
    access: { permission: 'admin' },
    html: adminUsersAndRoles,
  },
  {
    id: 'admin-permissions',
    title: 'Permissions and exclusions',
    area: 'Administration',
    summary: 'What permissions, default grants and exclusions are, and how they combine.',
    keywords: ['permission', 'default grant', 'exclusion', 'retire', 'admin'],
    routes: ['/admin'],
    access: { permission: 'admin' },
    html: adminPermissions,
  },
  {
    id: 'admin-routes',
    title: 'Routes',
    area: 'Administration',
    summary: 'Choose which permissions each API route requires, and what Unmapped means.',
    keywords: ['route', 'requirement', 'unmapped', 'stale', 'api'],
    routes: ['/admin'],
    access: { permission: 'admin' },
    html: adminRoutes,
  },
  {
    id: 'admin-feature-flags',
    title: 'Feature flags',
    area: 'Administration',
    summary: 'Turn features off, on for chosen roles or on for everyone, and how long a change takes.',
    keywords: ['feature', 'flag', 'beta', 'release', 'propagation', 'delay'],
    routes: ['/admin'],
    access: { permission: 'admin' },
    html: adminFeatureFlags,
  },
  {
    id: 'admin-audit-log',
    title: 'Audit log',
    area: 'Administration',
    summary: 'Read the record of administrative changes, including entries for deleted accounts.',
    keywords: ['audit', 'log', 'history', 'pseudonym', 'deleted user'],
    routes: ['/admin'],
    access: { permission: 'admin' },
    html: adminAuditLog,
  },
  {
    id: 'admin-usage',
    title: 'Usage',
    area: 'Administration',
    summary: 'What the usage counters mean and what they never contain.',
    keywords: ['usage', 'views', 'visits', 'referrers', 'api calls', '4xx', '5xx', 'counters'],
    routes: ['/admin'],
    access: { permission: 'usage:read' },
    html: adminUsage,
  },
  {
    id: 'admin-reviewing-applications',
    title: 'Reviewing researcher applications',
    area: 'Administration',
    summary: 'Read the queue, approve or reject, choose what the applicant may do next.',
    keywords: ['researcher', 'review', 'approve', 'reject', 'resubmit', 'ban', 'applications'],
    routes: ['/admin'],
    access: { feature: 'researchers', permission: 'researchers:review' },
    html: adminReviewingApplications,
  },
  {
    id: 'your-equipment',
    title: 'Your equipment',
    area: 'Equipment',
    summary: 'The kinds of item you can record, their fields, and brand, model and revision.',
    keywords: ['inventory', 'telescope', 'camera', 'mount', 'filter', 'brand', 'model', 'revision', 'optics', 'weight'],
    routes: ['/equipment'],
    access: EQUIPMENT_ACCESS,
    html: yourEquipment,
  },
  {
    id: 'imaging-trains',
    title: 'Imaging trains',
    area: 'Equipment',
    summary: 'Slots, the capability summary, sampling, and what the limiting-magnitude estimate assumes.',
    keywords: ['train', 'image scale', 'field of view', 'sampling', 'limiting magnitude', 'f-ratio', 'focal length', 'payload', 'unattended'],
    routes: ['/equipment'],
    access: EQUIPMENT_ACCESS,
    html: imagingTrains,
  },
  {
    id: 'observing-sites',
    title: 'Observing sites',
    area: 'Equipment',
    summary: 'Why your exact location is private and encrypted, sky quality, seeing and horizon.',
    keywords: ['site', 'location', 'latitude', 'longitude', 'bortle', 'sqm', 'seeing', 'horizon', 'mpc code', 'encrypted', 'time zone'],
    routes: ['/equipment'],
    access: EQUIPMENT_ACCESS,
    html: observingSites,
  },
  {
    id: 'observer-profile',
    title: 'Observer profile',
    area: 'Equipment',
    summary: 'Your AAVSO code, programs, travel distance and availability.',
    keywords: ['profile', 'aavso', 'programs', 'travel', 'availability', 'blackout', 'exoclock', 'iota'],
    routes: ['/equipment'],
    access: EQUIPMENT_ACCESS,
    html: observerProfile,
  },
  {
    id: 'contacting-us',
    title: 'Contacting us',
    area: 'Getting started',
    summary: 'Topics, what to include, technical details, what happens next and privacy requests.',
    keywords: ['contact', 'message', 'support', 'bug', 'feedback', 'reference', 'technical details', 'privacy request', 'email'],
    routes: ['/contact'],
    access: { feature: 'contact' },
    html: contactingUs,
  },
  {
    id: 'admin-inbox',
    title: 'Working the Inbox',
    area: 'Administration',
    summary: 'Triage messages, reply by email and turn a message into a public GitHub issue safely.',
    keywords: ['inbox', 'contact', 'messages', 'reply', 'triage', 'spam', 'github', 'issue', 'priority', 'notes'],
    routes: ['/admin'],
    access: { feature: 'contact', permission: 'inbox:manage' },
    html: adminInbox,
  },
  {
    id: 'creating-a-request',
    title: 'Creating a request',
    area: 'Creating requests',
    summary: 'The wizard step by step: science case templates, requirements and strengths, time modes, observing constraints, occultation paths, lifecycle and editing.',
    keywords: ['request', 'wizard', 'template', 'science case', 'requirement', 'hard', 'preferred', 'windows', 'campaign', 'asap', 'constraints', 'occultation', 'path', 'publish', 'draft', 'limit', 'edit'],
    routes: ['/requests/mine', '/requests/new', '/requests/:id/edit'],
    access: REQUESTS_ACCESS,
    html: creatingARequest,
  },
  {
    id: 'credit-policies',
    title: 'Credit policies',
    area: 'Creating requests',
    summary: 'Co-authorship, acknowledgement or no credit: what each promises observers, and external reports.',
    keywords: ['credit', 'co-authorship', 'acknowledgement', 'authorship', 'aavso', 'mpc', 'exoclock', 'report'],
    routes: ['/requests/new', '/requests/:id/edit'],
    access: REQUESTS_ACCESS,
    html: creditPolicies,
  },
  {
    id: 'reviewing-commitments',
    title: 'Reviewing commitments',
    area: 'Creating requests',
    summary: 'What you see about each observer who committed, the statuses, and what to do when you change a request.',
    keywords: ['commitment', 'observer', 'needs re-check', 'withdrawn', 'region', 'responses', 'location', 'privacy'],
    routes: ['/requests/:id/commitments'],
    access: REQUESTS_ACCESS,
    html: reviewingCommitments,
  },
  {
    id: 'admin-moderating-requests',
    title: 'Moderating requests',
    area: 'Administration',
    summary: 'When to unpublish a request, what to write in the reason, and what the researcher then sees.',
    keywords: ['moderate', 'unpublish', 'requests', 'reason', 'researcher', 'draft'],
    routes: ['/admin'],
    access: { feature: 'requests', permission: 'requests:moderate' },
    html: adminModeratingRequests,
  },
];

type State = AccessState & { ready: boolean };

/** The articles this visitor may see: none while the help flag is off or the visitor isn't known yet. */
export function accessibleArticles(state: State, articles: HelpArticle[] = ARTICLES): HelpArticle[] {
  if (!state.ready || !isHelpOn(state)) return [];
  return articles.filter((a) => canSee(a.access, state));
}

/** A route is an exact path, or a pattern whose `:name` segments match any one segment (`/requests/:id/edit`). */
function routeMatches(route: string, path: string): boolean {
  if (route === path) return true;
  if (!route.includes(':')) return false;
  const a = route.split('/');
  const b = path.split('/');
  return a.length === b.length && a.every((seg, i) => (seg.startsWith(':') ? b[i] !== '' : seg === b[i]));
}

export function articlesForRoute(path: string, list: HelpArticle[]): HelpArticle[] {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return list.filter((a) => a.routes.some((r) => routeMatches(r, p)));
}

const plain = (html: string) => html.replace(/<[^>]*>/g, ' ');

/** Client-side search over title, summary, keywords and text; every word must match somewhere. */
export function searchArticles(query: string, list: HelpArticle[]): HelpArticle[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((a) => {
    const hay = [a.title, a.summary, a.keywords.join(' '), plain(a.html)].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Turns links to articles the visitor can't see into plain text, and returns the HTML to render. */
export function renderableHtml(article: HelpArticle, visibleIds: ReadonlySet<string>): string {
  return article.html.replace(/<a\b[^>]*\bdata-help="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (all, id: string, text: string) =>
    visibleIds.has(id) ? all : text,
  );
}
