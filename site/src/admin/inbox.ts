// SPDX-License-Identifier: Apache-2.0
// Shapes of the Inbox API (api/src/handlers/inbox.ts) and the pure helpers of the Inbox tab: the GitHub
// issue draft and its prefilled link (docs/design/contact-inbox.md §6).
import { ISSUE_LABELS, TOPICS, type MessageStatus, type TechnicalDetails, type Topic } from '../../../shared/contact';

export interface InboxItem {
  id: string;
  status: MessageStatus;
  topic: Topic;
  priority: boolean;
  subject: string;
  senderKind: 'account' | 'anonymous';
  createdAt: string;
}
export interface InboxPage {
  messages: InboxItem[];
  cursor: string | null;
  newCount: number;
}
export interface Reply {
  id: string;
  at: string;
  authorSub: string;
  mine: boolean;
  subject: string;
  body: string;
  state: 'sending' | 'sent' | 'failed';
}
export interface MessageDetail {
  id: string;
  status: MessageStatus;
  topic: Topic;
  priority: boolean;
  subject: string;
  message: string;
  email: string;
  name: string | null;
  details: TechnicalDetails | null;
  sender: { kind: 'account' | 'anonymous'; sub: string | null };
  createdAt: string;
  updatedAt: string;
  openedAt: string | null;
  closedAt: string | null;
  notes: string | null;
  issueUrl: string | null;
  expiresAt: string | null;
  replies: Reply[];
}

/** The inbox changed (viewed, status set): the tab's badge reads the count again. */
export const INBOX_CHANGED = 'og:inbox-changed';
export const announceInbox = () => window.dispatchEvent(new Event(INBOX_CHANGED));

/** The subject of a reply email, as the API sends it (api/src/lib/inbox.ts replySubject). */
export const replySubject = (subject: string, ref: string) => `Re: ${subject} [${ref}]`;

// ------------------------------------------------------------ GitHub issue draft

/** The prefilled URL must stay under this many characters (§6: browsers and GitHub refuse far longer ones). */
export const MAX_URL_LENGTH = 8000;
export const TRUNCATION_NOTE = '\n\n[The rest of the message was cut to fit the link.]';

export interface IssueDraft {
  title: string;
  body: string;
  /** Comma-separated, as typed. */
  labels: string;
}

/**
 * The draft prefilled from a message: the subject as title, the topic, the contact-form line and the ref,
 * then the message text. Never the sender's name, email or account, nor the technical details; the admin
 * adds what they choose.
 */
export function issueDraft(m: Pick<MessageDetail, 'id' | 'topic' | 'subject' | 'message'>): IssueDraft {
  return {
    title: m.subject,
    body: `**Topic:** ${TOPICS[m.topic]}\n\n_Reported through the ObservatoryGrid contact form (${m.id})._\n\n${m.message}`,
    labels: ISSUE_LABELS[m.topic],
  };
}

export const parseLabels = (labels: string): string[] => [...new Set(labels.split(',').map((l) => l.trim()).filter(Boolean))];

const enc = encodeURIComponent;

function urlFor(repository: string, title: string, body: string, labels: string[]): string {
  const query = [`title=${enc(title)}`, `body=${enc(body)}`, ...(labels.length ? [`labels=${enc(labels.join(','))}`] : [])];
  return `https://github.com/${repository}/issues/new?${query.join('&')}`;
}

export interface IssueLink {
  url: string;
  /** Length of `url`, for the meter. */
  length: number;
  truncated: boolean;
  /** The body as it appears in the link. */
  body: string;
}

/** Longest prefix of `s` of at most `n` UTF-16 units that doesn't end inside a surrogate pair. */
function prefix(s: string, n: number): string {
  let end = Math.max(0, Math.min(n, s.length));
  const last = s.charCodeAt(end - 1);
  if (end > 0 && end < s.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
  return s.slice(0, end);
}

/** The link for a draft; a body that makes it too long is cut (at the longest length that fits) and says so. */
export function issueLink(repository: string, draft: IssueDraft, max = MAX_URL_LENGTH): IssueLink {
  const labels = parseLabels(draft.labels);
  const whole = urlFor(repository, draft.title, draft.body, labels);
  if (whole.length <= max) return { url: whole, length: whole.length, truncated: false, body: draft.body };
  const build = (n: number) => prefix(draft.body, n) + TRUNCATION_NOTE;
  let lo = 0;
  let hi = draft.body.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (urlFor(repository, draft.title, build(mid), labels).length <= max) lo = mid;
    else hi = mid - 1;
  }
  const body = build(lo);
  const url = urlFor(repository, draft.title, body, labels);
  return { url, length: url.length, truncated: true, body };
}

const EMAIL_IN_TEXT = /[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[A-Za-z]{2,}/g;

/** Email addresses written in `text` (distinct, in order of appearance), for the public-repository warning. */
export function findEmails(text: string): string[] {
  return [...new Set(text.match(EMAIL_IN_TEXT) ?? [])];
}

/** Whether `text` mentions `needle` (case-insensitive); an empty needle is never found. */
export const mentions = (text: string, needle: string | null | undefined) => !!needle && needle.length >= 2 && text.toLowerCase().includes(needle.toLowerCase());
