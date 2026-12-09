// SPDX-License-Identifier: Apache-2.0
// Terms the screens use, defined once (docs/design/help.md §3). Plain text, about 200 characters at most.
// `article` names a help article (and optional `anchor` in it) for the "More in Help" link.

export interface GlossaryEntry {
  term: string;
  definition: string;
  article?: string;
  anchor?: string;
}

export const GLOSSARY = {
  mfa: {
    term: 'Two-factor authentication (MFA)',
    definition: 'A second proof of identity at sign-in, a code from an authenticator app, in addition to your password.',
    article: 'securing-your-account',
    anchor: 'mfa',
  },
  'authenticator-app': {
    term: 'Authenticator app',
    definition: 'An app on your phone that shows a six-digit code that changes every 30 seconds. You enter the code when you sign in.',
  },
  recovery: {
    term: 'Recovery',
    definition: 'How you get back into your account if you lose your authenticator app or forget your password.',
    article: 'securing-your-account',
    anchor: 'recovery',
  },
  'researcher-application': {
    term: 'Researcher application',
    definition: 'A request to be recognised as a researcher. A reviewer reads it and approves or rejects it.',
    article: 'becoming-a-researcher',
  },
  'verification-code': {
    term: 'Verification code',
    definition: 'A code we email you to prove the address is yours. It can take a minute to arrive; check spam, or ask for a new one.',
    article: 'getting-started',
    anchor: 'verify',
  },
  'password-rules': {
    term: 'Password',
    definition: 'At least 12 characters, with upper- and lowercase letters and a number. Only our sign-in service holds it; we never see it.',
    article: 'securing-your-account',
    anchor: 'password',
  },
  'reset-code': {
    term: 'Reset code',
    definition: 'A code we email you after you ask to reset your password. Enter it with a new password to sign back in.',
    article: 'getting-started',
    anchor: 'forgot',
  },
  'your-name': {
    term: 'Your name',
    definition: 'Shown on your profile and to people you deal with on ObservatoryGrid. You can change it at any time.',
    article: 'your-data-and-privacy',
    anchor: 'change',
  },
  'account-email': {
    term: 'Email address',
    definition: 'Identifies your account and receives verification codes and password resets. Updates are sent only if you opt in.',
    article: 'your-data-and-privacy',
    anchor: 'email',
  },
  'delete-confirm': {
    term: 'Confirming deletion',
    definition: 'Deleting removes your account, profile, sessions and applications at once. Backups and logs age out within 30 days.',
    article: 'your-data-and-privacy',
    anchor: 'delete-removes',
  },
  'observer-visible': {
    term: 'Shown to observers',
    definition: 'Fields marked 👁 are shown to observers matched to your requests, only while they view that request. Never listed publicly.',
    article: 'becoming-a-researcher',
    anchor: 'who-sees',
  },
  'institution-kind': {
    term: 'Kind of institution',
    definition: 'What sort of organisation you work with. Choose independent if you have none; you can then give an affiliation, if any.',
    article: 'becoming-a-researcher',
    anchor: 'who',
  },
  position: {
    term: 'Position',
    definition: 'Your role, such as student or staff. Reviewers use it, with your links, to understand who is asking.',
    article: 'becoming-a-researcher',
    anchor: 'review',
  },
  orcid: {
    term: 'ORCID iD',
    definition: 'A free, permanent identifier for researchers (orcid.org). It helps reviewers confirm who you are.',
    article: 'becoming-a-researcher',
    anchor: 'review',
  },
  supervisor: {
    term: 'Supervisor or PI',
    definition: 'For students: the name of the person who supervises your work. Name only, no email. Only reviewers see it.',
    article: 'becoming-a-researcher',
    anchor: 'who-sees',
  },
  'work-links': {
    term: 'Links to your work',
    definition: 'Pages that show your work, such as ADS, arXiv, a lab page, or an AAVSO, MPC or BAA observer page.',
    article: 'becoming-a-researcher',
    anchor: 'review',
  },
  'research-areas': {
    term: 'Research areas',
    definition: 'The topics you study. Choose at least one. Matched observers see them with your requests.',
    article: 'becoming-a-researcher',
    anchor: 'who-sees',
  },
  goals: {
    term: 'Goals',
    definition: 'What you want to observe and why. Plain language is fine. Reviewers read it, and matched observers see it.',
    article: 'becoming-a-researcher',
    anchor: 'review',
  },
  'observation-kinds': {
    term: 'Kinds of observations',
    definition: 'The sort of data you expect to ask for, such as photometry. Optional. Matched observers see it.',
    article: 'becoming-a-researcher',
    anchor: 'who-sees',
  },
  'reviewer-notes': {
    term: 'Notes for reviewers',
    definition: 'Anything that helps a reviewer, such as context for an unusual application. Only reviewers see it.',
    article: 'becoming-a-researcher',
    anchor: 'review',
  },
  roles: {
    term: 'Role',
    definition: 'A named set of permissions. People are given roles, and a role is what lets them do something.',

    article: 'admin-users-and-roles',
    anchor: 'roles',
  },
  permissions: {
    term: 'Permission',
    definition: 'The right to do one thing, such as read usage counts. Permissions come from the roles a person holds.',

    article: 'admin-permissions',
    anchor: 'what',
  },
  'feature-flag': {
    term: 'Feature flag',
    definition: 'A switch that shows a feature to nobody, to chosen roles, or to everyone, so unfinished work stays hidden.',

    article: 'admin-feature-flags',
    anchor: 'what',
  },
  audit: {
    term: 'Audit log',
    definition: 'A record of who changed what and when. Entries are added, never edited.',

    article: 'admin-audit-log',
    anchor: 'what',
  },
  'usage-counters': {
    term: 'Usage counters',
    definition: 'Anonymous totals of page views and API calls. They contain no personal data.',

    article: 'admin-usage',
    anchor: 'counting',
  },
  'direct-grant': {
    term: 'Direct grant',
    definition: 'A permission given to one person without a role. Use it sparingly; roles are easier to review.',
    article: 'admin-users-and-roles',
    anchor: 'change',
  },
  'default-grant': {
    term: 'Default grant',
    definition: 'A permission everyone signed in holds, so nobody has to be added to a role to get it.',
    article: 'admin-permissions',
    anchor: 'defaults',
  },
  'exclusion': {
    term: 'Exclusion',
    definition: 'A role can exclude a permission: its members never hold it, whatever else grants it. An exclusion always wins.',
    article: 'admin-permissions',
    anchor: 'exclusions',
  },
  'effective-permissions': {
    term: 'Effective permissions',
    definition: 'What a person can do now, and why: each permission names the role or grant it comes from.',
    article: 'admin-users-and-roles',
    anchor: 'effective',
  },
  'revoke-now': {
    term: 'Revoke access now',
    definition: 'Makes the person’s access be checked again on their next action. They notice nothing and stay signed in.',
    article: 'admin-users-and-roles',
    anchor: 'revoke',
  },
  'sign-out-everywhere': {
    term: 'Sign out everywhere',
    definition: 'Ends all of the person’s sessions so they must sign in again. Use it when an account may be compromised.',
    article: 'admin-users-and-roles',
    anchor: 'revoke',
  },
  'permission-used-by': {
    term: 'Used by',
    definition: 'The roles, users, defaults, exclusions and routes that name this permission. A permission in use can’t be retired.',
    article: 'admin-permissions',
    anchor: 'tab',
  },
  'route-requirement': {
    term: 'Route requirement',
    definition: 'The permissions a caller must all hold to use an API route. No requirement means denied to everyone.',
    article: 'admin-routes',
    anchor: 'unmapped',
  },
  'unmapped-route': {
    term: 'Unmapped',
    definition: 'A route with no requirement. It is denied to everyone until you map it, for example to authenticated.',
    article: 'admin-routes',
    anchor: 'unmapped',
  },
  'feature-state': {
    term: 'Feature state',
    definition: 'Off: nobody. Chosen roles: signed-in people in those roles (a beta). Everyone: all visitors, within each page’s permissions.',
    article: 'admin-feature-flags',
    anchor: 'states',
  },
  'flag-delay': {
    term: 'Change delay',
    definition: 'A flag change reaches everyone within about 10 seconds. Some people may see the old state meanwhile.',
    article: 'admin-feature-flags',
    anchor: 'delay',
  },
  'pseudonym': {
    term: 'Deleted user',
    definition: 'When someone deletes their account, audit entries show deleted-user- and a short code instead. The same person has the same code.',
    article: 'admin-audit-log',
    anchor: 'pseudonyms',
  },
  'usage-views': {
    term: 'Views',
    definition: 'How many times a page was shown, including moves between pages in the app. A total, never a person.',
    article: 'admin-usage',
    anchor: 'terms',
  },
  'usage-visits': {
    term: 'Visits',
    definition: 'The first page shown after a full page load. Visitors can’t be counted without tracking them, so visits stand in.',
    article: 'admin-usage',
    anchor: 'terms',
  },
  'usage-signed-in': {
    term: 'Signed-in views',
    definition: 'Views where the person was signed in: a yes or no, never who.',
    article: 'admin-usage',
    anchor: 'terms',
  },
  'usage-4xx': {
    term: '4xx and 5xx',
    definition: '4xx are rejected requests (not allowed, not found, bad input). 5xx are failures on our side.',
    article: 'admin-usage',
    anchor: 'terms',
  },
  'review-waiting': {
    term: 'Waiting',
    definition: 'How long a pending application has been in the queue. Decided applications show the date submitted.',
    article: 'admin-reviewing-applications',
    anchor: 'queue',
  },
  'resubmission': {
    term: 'Resubmission option',
    definition: 'What a rejected applicant may do next: edit and resubmit, apply again after N days, or never (banned).',
    article: 'admin-reviewing-applications',
    anchor: 'decide',
  },
  'applicant-message': {
    term: 'Message to the applicant',
    definition: 'Optional. Shown on their page and in the email; say what the problem was. Without it they see only that it wasn’t approved.',
    article: 'admin-reviewing-applications',
    anchor: 'decide',
  },
  'internal-note': {
    term: 'Internal note',
    definition: 'Optional. For other reviewers and administrators; the applicant never sees it.',
    article: 'admin-reviewing-applications',
    anchor: 'decide',
  },
} as const satisfies Record<string, GlossaryEntry>;

export type GlossaryKey = keyof typeof GLOSSARY;

export function glossaryEntry(key: GlossaryKey): GlossaryEntry {
  return GLOSSARY[key];
}
