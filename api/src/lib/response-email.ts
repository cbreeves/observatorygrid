// SPDX-License-Identifier: Apache-2.0
// Emails about a response (docs/design/request-responses.md §7): a submission and a new comment. They carry a link
// and nothing else: no file names, no comment text, no names. The analysis-ready email (frame-analysis.md §7) likewise.
import type { Email } from './researcher-email.ts';

const base = (siteOrigin: string) => siteOrigin.replace(/\/+$/, '');
const FOOTER = 'You receive this email because of activity on your ObservatoryGrid account.';

/** Where the response is read: `/responses/<id>` (the id is `<requestId>.<key>`, plain UUIDs). */
export const responseLink = (siteOrigin: string, responseId: string) => `${base(siteOrigin)}/responses/${encodeURIComponent(responseId)}`;

/** To the request's owner when an observer submits a response. */
export function submittedEmail(opts: { siteOrigin: string; responseId: string }): Email {
  const lines = [
    'Hello,',
    '',
    'A response to one of your science requests has been submitted on ObservatoryGrid.',
    'Open it here:',
    '',
    responseLink(opts.siteOrigin, opts.responseId),
    '',
    FOOTER,
  ];
  return { subject: 'A response to your request was submitted', text: `${lines.join('\n')}\n` };
}

/** To the other party when a comment is posted. */
export function commentEmail(opts: { siteOrigin: string; responseId: string }): Email {
  const lines = [
    'Hello,',
    '',
    'There is a new comment on a response on ObservatoryGrid.',
    'Read it and reply here:',
    '',
    responseLink(opts.siteOrigin, opts.responseId),
    '',
    FOOTER,
  ];
  return { subject: 'New comment on a response', text: `${lines.join('\n')}\n` };
}

/** To the request's owner when a response's frame analysis has finished (frame-analysis.md §7). */
export function analysisReadyEmail(opts: { siteOrigin: string; responseId: string }): Email {
  const lines = [
    'Hello,',
    '',
    'The analysis of a response to one of your science requests is ready on ObservatoryGrid.',
    'See the results here:',
    '',
    responseLink(opts.siteOrigin, opts.responseId),
    '',
    FOOTER,
  ];
  return { subject: 'The analysis of a response is ready', text: `${lines.join('\n')}\n` };
}
