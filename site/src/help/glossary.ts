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
  'brand-model': {
    term: 'Brand, model and revision',
    definition: 'Your own notes to tell similar units apart. They are not shared with researchers and are not part of a train\'s capabilities.',
    article: 'your-equipment',
    anchor: 'identity',
  },
  'focal-length': {
    term: 'Focal length',
    definition: 'The distance from lens or mirror to focus, in mm. Longer means higher magnification and a narrower field. A reducer or Barlow changes it.',
    article: 'imaging-trains',
    anchor: 'capabilities',
  },
  aperture: {
    term: 'Aperture',
    definition: 'The diameter of the main lens or mirror, in mm. A bigger aperture gathers more light and resolves finer detail.',
    article: 'imaging-trains',
    anchor: 'capabilities',
  },
  'f-ratio': {
    term: 'f-ratio',
    definition: 'Focal length divided by aperture, written f/5. Lower numbers are "faster": they collect light from extended objects sooner.',
    article: 'imaging-trains',
    anchor: 'capabilities',
  },
  'image-scale': {
    term: 'Image scale',
    definition: 'How much sky one pixel covers, in arcseconds per pixel. It comes from the pixel size and the focal length.',
    article: 'imaging-trains',
    anchor: 'capabilities',
  },
  fov: {
    term: 'Field of view (FOV)',
    definition: 'How much sky the sensor covers, in arcminutes, width by height. It comes from the sensor size and the focal length.',
    article: 'imaging-trains',
    anchor: 'capabilities',
  },
  sampling: {
    term: 'Sampling',
    definition: 'How many pixels span a star\'s width (FWHM) at your site. Under is below 2, good is 2 to 3.5, over is above 3.5.',
    article: 'imaging-trains',
    anchor: 'sampling',
  },
  qe: {
    term: 'Quantum efficiency (QE)',
    definition: 'The share of light hitting a pixel that is recorded, in %. Peak QE is the best value across wavelengths. Higher is better.',
    article: 'your-equipment',
    anchor: 'kinds',
  },
  'read-noise': {
    term: 'Read noise',
    definition: 'Noise added each time the sensor is read, in electrons. Lower is better, especially for short exposures.',
    article: 'your-equipment',
    anchor: 'kinds',
  },
  'full-well': {
    term: 'Full well',
    definition: 'How many electrons a pixel can hold before it saturates. A bigger full well gives more range between faint and bright.',
    article: 'your-equipment',
    anchor: 'kinds',
  },
  shutter: {
    term: 'Global or rolling shutter',
    definition: 'A global shutter exposes every pixel at once. A rolling shutter reads rows in turn, which can distort fast-changing events.',
    article: 'your-equipment',
    anchor: 'kinds',
  },
  'timing-class': {
    term: 'Timestamp class',
    definition: 'How trustworthy frame times are: none, PC clock via NTP (tens of ms or worse), GPS/PPS (sub-millisecond), or GPS stamps inside each frame.',
    article: 'your-equipment',
    anchor: 'kinds',
  },
  'limiting-magnitude': {
    term: 'Limiting magnitude',
    definition: 'An estimate of the faintest star reaching a signal-to-noise ratio of 10 in 60 s. It is for comparing trains, not a promise.',
    article: 'imaging-trains',
    anchor: 'limiting-magnitude',
  },
  payload: {
    term: 'Payload',
    definition: 'The weight a mount can carry. The check adds every item but the mount: ok up to 70%, caution to 100%, over beyond.',
    article: 'your-equipment',
    anchor: 'weight',
  },
  unattended: {
    term: 'Unattended',
    definition: 'Tick this if the train can run a whole night without you, with a scheduler, roof control and a safety monitor.',
    article: 'imaging-trains',
    anchor: 'slots',
  },
  'site-location': {
    term: 'Exact location',
    definition: 'Stored encrypted and visible only to you. A researcher you commit to sees your site rounded to about 100 km.',
    article: 'observing-sites',
    anchor: 'privacy',
  },
  bortle: {
    term: 'Bortle class',
    definition: 'A 1 to 9 scale of sky darkness, 1 the darkest, 9 inner-city. Used to estimate sky brightness if you have no SQM reading.',
    article: 'observing-sites',
    anchor: 'sky',
  },
  sqm: {
    term: 'Sky brightness (SQM)',
    definition: 'A sky quality meter reading in magnitudes per square arcsecond. Higher is darker; about 21.9 is excellent, 18 is bright.',
    article: 'observing-sites',
    anchor: 'sky',
  },
  seeing: {
    term: 'Seeing',
    definition: 'How much the air blurs stars, as their typical width (FWHM) in arcseconds. Smaller is steadier. It sets the sampling.',
    article: 'observing-sites',
    anchor: 'sky',
  },
  horizon: {
    term: 'Minimum altitude and horizon',
    definition: 'The lowest angle above the horizon you can observe at. Add heights per compass point if trees or buildings differ by direction.',
    article: 'observing-sites',
    anchor: 'horizon',
  },
  'mpc-code': {
    term: 'MPC code',
    definition: 'The Minor Planet Center\'s three-character code for an observatory. Leave it empty if you don\'t have one.',
    article: 'observing-sites',
    anchor: 'fields',
  },
  'aavso-code': {
    term: 'AAVSO observer code',
    definition: 'The short code the AAVSO gives you for variable-star measurements. It lets your work be credited to you.',
    article: 'observer-profile',
    anchor: 'aavso',
  },
  'travel-distance': {
    term: 'Travel distance',
    definition: 'How far you would travel for an event seen along a narrow path, such as an occultation. 0 means only from your own sites.',
    article: 'observer-profile',
    anchor: 'travel',
  },
  'contact-topic': {
    term: 'Topic',
    definition: 'Picks who reads it first and how: privacy and data requests are handled before everything else.',
    article: 'contacting-us',
    anchor: 'topics',
  },
  'contact-email': {
    term: 'Email address',
    definition: 'Where we send our reply, and a short acknowledgement. We use it for nothing else.',
    article: 'contacting-us',
    anchor: 'email',
  },
  'inbox-notes': {
    term: 'Internal notes',
    definition: 'Visible to administrators only. They are never sent to the sender or published.',
    article: 'admin-inbox',
    anchor: 'notes',
  },
  'inbox-reply': {
    term: 'Reply by email',
    definition: 'Sent to the sender from the site and kept on the message. Their answer goes to the operations mailbox, not here.',
    article: 'admin-inbox',
    anchor: 'replies',
  },
  'issue-public': {
    term: 'Public issue',
    definition: 'The repository is public: what you submit is published and may be copied. Leave out names, emails and anything private.',
    article: 'admin-inbox',
    anchor: 'issue',
  },
  'issue-url': {
    term: 'Issue address',
    definition: 'After you submit on GitHub, paste the new issue\'s address so it is recorded on the message.',
    article: 'admin-inbox',
    anchor: 'issue',
  },
  'science-case': {
    term: 'Science case',
    definition: 'The kind of observation. Each case starts you with the requirements that matter for it; you can change them all.',
    article: 'creating-a-request',
    anchor: 'templates',
  },
  'request-title': {
    term: 'Title',
    definition: 'A short name observers see in the list. Up to 120 characters.',
    article: 'creating-a-request',
    anchor: 'basics',
  },
  'request-summary': {
    term: 'Summary',
    definition: 'What you want observed and why, in words an observer can act on. Up to 2000 characters.',
    article: 'creating-a-request',
    anchor: 'basics',
  },
  'request-credit': {
    term: 'Credit',
    definition: 'What observers get for contributing: co-authorship, an acknowledgement, or nothing. Be honest: observers rely on it.',
    article: 'credit-policies',
  },
  'external-report': {
    term: 'External report',
    definition: 'Where observers should also send results that are not images, such as AAVSO, the Minor Planet Center or ExoClock. Images are always submitted here.',
    article: 'credit-policies',
    anchor: 'external',
  },
  'observers-wanted': {
    term: 'Observers wanted',
    definition: 'How many commitments are useful, 1 to 200. Occultations want many observers, each at a different place along the path.',
    article: 'creating-a-request',
    anchor: 'basics',
  },
  'request-priority': {
    term: 'Priority',
    definition: 'Normal, high or urgent. It is shown to observers and helps rank the request; use urgent only when time really is short.',
    article: 'creating-a-request',
    anchor: 'basics',
  },
  'report-by': {
    term: 'Report by',
    definition: 'The date you want data by. Optional; shown to observers.',
    article: 'creating-a-request',
    anchor: 'basics',
  },
  'target-coordinates': {
    term: 'Coordinates',
    definition: 'Right ascension and declination for J2000. For a moving object, give its position at the middle of the observing period.',
    article: 'creating-a-request',
    anchor: 'targets',
  },
  'time-mode': {
    term: 'Time mode',
    definition: 'Fixed windows for events with a known time, a campaign over a date range for repeated observing, or as soon as possible for transients.',
    article: 'creating-a-request',
    anchor: 'time',
  },
  'time-window': {
    term: 'Window',
    definition: 'A fixed UTC interval, at most 14 days long, such as a transit with baseline before and after.',
    article: 'creating-a-request',
    anchor: 'time',
  },
  'continuous-coverage': {
    term: 'Continuous coverage',
    definition: 'The longest unbroken run of observing you need inside a window. An observer whose target is up for less does not match.',
    article: 'creating-a-request',
    anchor: 'time',
  },
  'cadence': {
    term: 'Cadence',
    definition: 'How often measurements are wanted in a campaign: one series per night, or one point every few minutes while observable.',
    article: 'creating-a-request',
    anchor: 'time',
  },
  'nights-needed': {
    term: 'Nights needed',
    definition: 'How many nights in the campaign an observer must be able to cover to match.',
    article: 'creating-a-request',
    anchor: 'time',
  },
  'min-altitude': {
    term: 'Minimum altitude',
    definition: 'How high the target must be above the horizon, in degrees. Low targets mean more air and worse data. Leave empty to use airmass.',
    article: 'creating-a-request',
    anchor: 'constraints',
  },
  'airmass': {
    term: 'Airmass',
    definition: 'How much air the light crosses: 1 straight up, about 2 at 30° altitude. An alternative to a minimum altitude.',
    article: 'creating-a-request',
    anchor: 'constraints',
  },
  'darkness': {
    term: 'Darkness',
    definition: 'How dark the sky must be: astronomical night, nautical twilight or darker, or any. Darker matters most for faint targets.',
    article: 'creating-a-request',
    anchor: 'constraints',
  },
  'moon-constraints': {
    term: 'Moon constraints',
    definition: 'The least separation from the Moon, and the greatest illumination, allowed while the Moon is up. Optional.',
    article: 'creating-a-request',
    anchor: 'constraints',
  },
  'occultation-path': {
    term: 'Occultation path',
    definition: 'The track of the shadow on the ground: a centre line and a half-width. Observers inside it, or near enough to travel, can see the event.',
    article: 'creating-a-request',
    anchor: 'occultation',
  },
  'path-half-width': {
    term: 'Path half-width',
    definition: 'Half the width of the shadow path, in kilometres, either side of the centre line.',
    article: 'creating-a-request',
    anchor: 'occultation',
  },
  'path-uncertainty': {
    term: 'Path uncertainty',
    definition: 'How far the real path may lie from the centre line, in kilometres. Optional.',
    article: 'creating-a-request',
    anchor: 'occultation',
  },
  'location-region': {
    term: 'Region',
    definition: "A latitude and longitude box observers' sites must lie in. Use it only when the request truly needs a region.",
    article: 'creating-a-request',
    anchor: 'occultation',
  },
  'requirement-strength': {
    term: 'Hard or preferred',
    definition: 'Hard: observers who fail it cannot commit. Preferred: it only ranks observers who pass it higher.',
    article: 'creating-a-request',
    anchor: 'strength',
  },
  'requirement-value': {
    term: 'Requirement values',
    definition: "Start at the template's defaults. Tighter values exclude more observers, so ask only for what the science needs.",
    article: 'creating-a-request',
    anchor: 'requirements',
  },
  'unpublish-reason': {
    term: 'Reason',
    definition: 'The researcher sees this reason. Say what to change so the request can be published again.',
    article: 'admin-moderating-requests',
    anchor: 'reason',
  },
} as const satisfies Record<string, GlossaryEntry>;

export type GlossaryKey = keyof typeof GLOSSARY;

export function glossaryEntry(key: GlossaryKey): GlossaryEntry {
  return GLOSSARY[key];
}
