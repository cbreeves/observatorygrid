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
import findingRequests from './articles/finding-requests.html?raw';
import committingToRequests from './articles/committing-to-requests.html?raw';
import scienceCases from './articles/science-cases.html?raw';
import requestRequirements from './articles/request-requirements.html?raw';
import platformCosts from './articles/platform-costs.html?raw';
import contactingUs from './articles/contacting-us.html?raw';
import adminInbox from './articles/admin-inbox.html?raw';
import creatingARequest from './articles/creating-a-request.html?raw';
import creditPolicies from './articles/credit-policies.html?raw';
import reviewingCommitments from './articles/reviewing-commitments.html?raw';
import adminModeratingRequests from './articles/admin-moderating-requests.html?raw';
import respondingToARequest from './articles/responding-to-a-request.html?raw';
import observationLicense from './articles/observation-license.html?raw';
import fileHeadersAndLocation from './articles/file-headers-and-location.html?raw';
import uploadingFiles from './articles/uploading-files.html?raw';
import submittingAndComments from './articles/submitting-and-comments.html?raw';
import whatResearchersSee from './articles/what-researchers-see.html?raw';
import responseRetention from './articles/response-retention.html?raw';
import reviewingResponses from './articles/reviewing-responses.html?raw';
import readingTheAnalysis from './articles/reading-the-analysis.html?raw';
import plateSolving from './articles/plate-solving.html?raw';
import archiving from './articles/archiving.html?raw';
import readingALightCurve from './articles/reading-a-light-curve.html?raw';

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

/** The Find requests pages: the same rule as their navigation items (requests flag, observer permission). */
const REQUESTS_ACCESS: Access = { feature: 'requests', permission: 'observer' };
/** Researchers' request screens: the same rule as the My requests navigation item (requests flag, requests:create). */
const RESEARCHER_REQUESTS_ACCESS: Access = { feature: 'requests', permission: 'requests:create' };

/** The observer's response screens: the same rule as the My responses navigation item (responses flag, observer permission). */
const RESPONSES_ACCESS: Access = { feature: 'responses', permission: 'observer' };
/** The analysis on the response page, which both parties see: the responses flag and a signed-in user (the page itself is gated by the parties' own permissions). */
const ANALYSIS_ACCESS: Access = { feature: 'responses', permission: 'authenticated' };
/** The researcher's response screens: the same rule as the Responses to my requests item (responses flag, requests:create). */
const RESEARCHER_RESPONSES_ACCESS: Access = { feature: 'responses', permission: 'requests:create' };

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
    id: 'finding-requests',
    title: 'Finding requests',
    area: 'Finding and committing to requests',
    summary: 'Matches, matches-if and not possible; reading the checklist and fixing unknowns.',
    keywords: ['find requests', 'match', 'matches if', 'not possible', 'checklist', 'unknown', 'fix', 'pair', 'hard', 'preferred', 'filter', 'researcher'],
    routes: ['/requests', '/requests/:id'],
    access: REQUESTS_ACCESS,
    html: findingRequests,
  },
  {
    id: 'committing-to-requests',
    title: 'Committing to a request',
    area: 'Finding and committing to requests',
    summary: 'What the researcher sees when you commit, changing or withdrawing, and My commitments.',
    keywords: ['commit', 'commitment', 'withdraw', 'location', 'rounded', 'credit', 'observation license', 're-check', 'my commitments'],
    routes: ['/requests/:id', '/requests/committed'],
    access: REQUESTS_ACCESS,
    html: committingToRequests,
  },
  {
    id: 'science-cases',
    title: 'Science cases',
    area: 'Finding and committing to requests',
    summary: 'What each kind of request asks of you, in a paragraph each.',
    keywords: ['exoplanet', 'transit', 'variable star', 'occultation', 'astrometry', 'transient', 'spectroscopy', 'lucky imaging', 'deep imaging', 'custom'],
    routes: ['/requests'],
    access: REQUESTS_ACCESS,
    html: scienceCases,
  },
  {
    id: 'request-requirements',
    title: 'Requirements and times, explained',
    area: 'Finding and committing to requests',
    summary: 'Every checklist line, hard versus preferred, visibility, windows, campaigns, as soon as possible and occultation paths.',
    keywords: ['requirement', 'hard', 'preferred', 'visibility', 'window', 'campaign', 'asap', 'occultation path', 'timing', 'limiting magnitude', 'sky quality', 'unknown'],
    routes: ['/requests/:id'],
    access: REQUESTS_ACCESS,
    html: requestRequirements,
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
    id: 'platform-costs',
    title: 'Platform costs',
    area: 'Getting started',
    summary: 'Where the numbers come from, why this month is an estimate, credits and tax, what each service does, and per-user and per-visit figures.',
    keywords: ['costs', 'aws', 'bill', 'net billed', 'credits', 'tax', 'estimate', 'cost explorer', 'per user', 'per 1,000 visits', 'lambda', 'dynamodb', 'cloudfront'],
    routes: ['/costs'],
    access: { feature: 'costs', permission: 'authenticated' },
    html: platformCosts,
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
    access: RESEARCHER_REQUESTS_ACCESS,
    html: creatingARequest,
  },
  {
    id: 'credit-policies',
    title: 'Credit policies',
    area: 'Creating requests',
    summary: 'Co-authorship, acknowledgement or no credit: what each promises observers, and external reports.',
    keywords: ['credit', 'co-authorship', 'acknowledgement', 'authorship', 'aavso', 'mpc', 'exoclock', 'report'],
    routes: ['/requests/new', '/requests/:id/edit'],
    access: RESEARCHER_REQUESTS_ACCESS,
    html: creditPolicies,
  },
  {
    id: 'reviewing-commitments',
    title: 'Reviewing commitments',
    area: 'Creating requests',
    summary: 'What you see about each observer who committed, the statuses, and what to do when you change a request.',
    keywords: ['commitment', 'observer', 'needs re-check', 'withdrawn', 'region', 'responses', 'location', 'privacy'],
    routes: ['/requests/:id/commitments'],
    access: RESEARCHER_REQUESTS_ACCESS,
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
  {
    id: 'responding-to-a-request',
    title: 'Responding to a request',
    area: 'Responding and uploading',
    summary: 'The steps from a commitment to a submitted response: night, license, upload, review, submit.',
    keywords: ['response','respond','night','window','submit','draft','commitment','new response'],
    routes: ['/requests/committed', '/responses', '/responses/:id'],
    access: RESPONSES_ACCESS,
    html: respondingToARequest,
  },
  {
    id: 'observation-license',
    title: 'The Observation License in plain words',
    area: 'Responding and uploading',
    summary: 'Who you license, for what, what you keep, and why you cannot withdraw after submitting.',
    keywords: ['license','observation license','copyright','non-commercial','credit','withdraw','irrevocable'],
    routes: ['/responses/:id'],
    access: RESPONSES_ACCESS,
    html: observationLicense,
  },
  {
    id: 'file-headers-and-location',
    title: 'File headers and your location',
    area: 'Responding and uploading',
    summary: 'Image headers can carry your exact coordinates and name; we warn but never change your files.',
    keywords: ['header','fits','sitelat','sitelong','obsgeo','observer','location','privacy','coordinates'],
    routes: ['/responses/:id'],
    access: RESPONSES_ACCESS,
    html: fileHeadersAndLocation,
  },
  {
    id: 'uploading-files',
    title: 'Uploading files',
    area: 'Responding and uploading',
    summary: 'Zip or organized frames, categories and groups, large files and resuming, accepted formats and quotas.',
    keywords: ['upload','zip','frames','bias','dark','flat','dark-flat','light','group','master','multipart','resume','quota','xisf','ser','fits'],
    routes: ['/responses/:id'],
    access: RESPONSES_ACCESS,
    html: uploadingFiles,
  },
  {
    id: 'submitting-and-comments',
    title: 'Submitting and comments',
    area: 'Responding and uploading',
    summary: 'What submitting does, the review and warnings, and the comment thread with the researcher.',
    keywords: ['submit','review','warnings','comments','email','received','frozen'],
    routes: ['/responses/:id'],
    access: RESPONSES_ACCESS,
    html: submittingAndComments,
  },
  {
    id: 'what-researchers-see',
    title: 'What researchers see',
    area: 'Responding and uploading',
    summary: 'What the researcher can read about your response, and what they never see.',
    keywords: ['researcher','privacy','visible','region','analysis','license record'],
    routes: ['/responses/:id'],
    access: RESPONSES_ACCESS,
    html: whatResearchersSee,
  },
  {
    id: 'response-retention',
    title: 'Retention',
    area: 'Responding and uploading',
    summary: 'How long submitted files are kept, and what happens at the end and when you delete your account.',
    keywords: ['retention','delete','expire','one year','files deleted'],
    routes: ['/responses', '/responses/:id'],
    access: RESPONSES_ACCESS,
    html: responseRetention,
  },
  {
    id: 'reviewing-responses',
    title: 'Reading responses to your request',
    area: 'Responding and uploading',
    summary: 'The list of submitted responses, a response page, warnings, the license record and marking received.',
    keywords: ['researcher','responses','files','warnings','received','license record','download','retention'],
    routes: ['/requests/:id/responses', '/responses/:id'],
    access: RESEARCHER_RESPONSES_ACCESS,
    html: reviewingResponses,
  },
  {
    id: 'reading-the-analysis',
    title: 'Reading the analysis',
    area: 'Reading the analysis',
    summary: 'Each column of the results table by frame type, the summary, "not solved" reasons, flags and header mismatches, calibration and request fit.',
    keywords: ['analysis','results','table','fwhm','hfr','eccentricity','snr','background','hot pixel','vignetting','flat','bias','dark','flags','mismatch','not solved','calibration','csv'],
    routes: ['/responses/:id'],
    access: ANALYSIS_ACCESS,
    html: readingTheAnalysis,
  },
  {
    id: 'plate-solving',
    title: 'Plate solving',
    area: 'Reading the analysis',
    summary: 'How we find where each frame points, how hints are used, and the credit to ASTAP and ESA/Gaia/DPAC.',
    keywords: ['plate solve','plate solution','astap','gaia','field center','rotation','scale','hints','ra','dec','wcs','siril','ffmpeg'],
    routes: ['/responses/:id'],
    access: ANALYSIS_ACCESS,
    html: plateSolving,
  },
  {
    id: 'archiving',
    title: 'Archiving',
    area: 'Reading the analysis',
    summary: 'What happens to your files after the analysis: one archive per response, with the analysis and license.',
    keywords: ['archive','tar','manifest','glacier','storage','license','status','archived'],
    routes: ['/responses/:id'],
    access: ANALYSIS_ACCESS,
    html: archiving,
  },
  {
    id: 'reading-a-light-curve',
    title: 'Reading a light curve',
    area: 'Reading the analysis',
    summary: 'Differential photometry, the comparison ensemble, apertures, BJD_TDB, airmass, calibration and the exports.',
    keywords: ['photometry', 'light curve', 'transit', 'variable star', 'comparison star', 'check star', 'aperture', 'annulus', 'bjd', 'airmass', 'relative flux', 'aavso', 'csv'],
    routes: ['/responses/:id'],
    access: ANALYSIS_ACCESS,
    html: readingALightCurve,
  },
];

type State = AccessState & { ready: boolean };

/** The articles this visitor may see: none while the help flag is off or the visitor isn't known yet. */
export function accessibleArticles(state: State, articles: HelpArticle[] = ARTICLES): HelpArticle[] {
  if (!state.ready || !isHelpOn(state)) return [];
  return articles.filter((a) => canSee(a.access, state));
}

/**
 * The articles that help with a page. A route may contain `:param` segments (`/requests/:id`); a pattern never
 * claims a path that some article lists literally (`/requests/committed`).
 */
export function articlesForRoute(path: string, list: HelpArticle[]): HelpArticle[] {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  const literal = list.some((a) => a.routes.includes(p));
  const matches = (route: string) => {
    if (route === p) return true;
    if (literal || !route.includes(':')) return false;
    const r = route.split('/');
    const q = p.split('/');
    return r.length === q.length && r.every((seg, i) => seg.startsWith(':') ? q[i] !== '' : seg === q[i]);
  };
  return list.filter((a) => a.routes.some(matches));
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
