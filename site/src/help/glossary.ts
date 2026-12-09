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
  },
  'authenticator-app': {
    term: 'Authenticator app',
    definition: 'An app on your phone that shows a six-digit code that changes every 30 seconds. You enter the code when you sign in.',
  },
  recovery: {
    term: 'Recovery',
    definition: 'How you get back into your account if you lose your authenticator app or forget your password.',
  },
  'researcher-application': {
    term: 'Researcher application',
    definition: 'A request to be recognised as a researcher. A reviewer reads it and approves it or asks for changes.',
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
