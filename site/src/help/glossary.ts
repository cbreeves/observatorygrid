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
  },
  permissions: {
    term: 'Permission',
    definition: 'The right to do one thing, such as read usage counts. Permissions come from the roles a person holds.',
  },
  'feature-flag': {
    term: 'Feature flag',
    definition: 'A switch that shows a feature to nobody, to chosen roles, or to everyone, so unfinished work stays hidden.',
  },
  audit: {
    term: 'Audit log',
    definition: 'A record of who changed what and when. Entries are added, never edited.',
  },
  'usage-counters': {
    term: 'Usage counters',
    definition: 'Anonymous totals of page views and API calls. They contain no personal data.',
  },
} as const satisfies Record<string, GlossaryEntry>;

export type GlossaryKey = keyof typeof GLOSSARY;

export function glossaryEntry(key: GlossaryKey): GlossaryEntry {
  return GLOSSARY[key];
}
