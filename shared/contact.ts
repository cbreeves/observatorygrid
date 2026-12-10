// SPDX-License-Identifier: Apache-2.0
// Contact form and admin Inbox (docs/design/contact-inbox.md §3–§6): topics, limits and validation, as
// pure functions. Shared by the API (api/src/handlers/inbox.ts) and the site's contact form and Inbox
// tab, so both refuse the same things. No imports, no Node or DOM-only APIs.

// ------------------------------------------------------------ choices (§3)

export const TOPICS = {
  help: 'Help with using the site',
  bug: 'Something is broken',
  feedback: 'Ideas and feedback',
  privacy: 'Privacy and data requests',
  account: 'Account or researcher questions',
  other: 'Something else',
} as const;

export type Topic = keyof typeof TOPICS;

export const TOPIC_IDS = Object.keys(TOPICS) as Topic[];

/** Topics whose messages are tagged for priority (§3: data requests). */
export const PRIORITY_TOPICS: readonly Topic[] = ['privacy'];

/** GitHub labels by topic for the issue dialog (§6). */
export const ISSUE_LABELS: Record<Topic, string> = {
  help: 'question',
  bug: 'bug',
  feedback: 'enhancement',
  privacy: 'question',
  account: 'question',
  other: 'question',
};

/** Message states (§4): `new` until an admin first views it. */
export const STATUSES = ['new', 'open', 'closed', 'spam'] as const;
export type MessageStatus = (typeof STATUSES)[number];
/** The states an admin may set (`new` is only ever the initial state). */
export const SETTABLE_STATUSES: readonly MessageStatus[] = ['open', 'closed', 'spam'];

// ------------------------------------------------------------ limits (§3, §4)

export const LIMITS = {
  subject: 120,
  message: 5000,
  name: 100,
  /** RFC 5321's practical maximum. */
  email: 254,
  notes: 4000,
  reply: 5000,
  /** Each technical detail (page, app version, browser, screen). */
  detail: 300,
} as const;

/** The technical details the form may include (§3), when the sender ticks the box. */
export const DETAIL_FIELDS = ['page', 'appVersion', 'browser', 'screen'] as const;
export type DetailField = (typeof DETAIL_FIELDS)[number];
export type TechnicalDetails = Partial<Record<DetailField, string>>;

/**
 * The honeypot: a field hidden from people (off-screen, `tabindex=-1`, `autocomplete=off`) that bots fill
 * in. A submission with it non-empty is accepted as if stored, and dropped (§4).
 */
export const HONEYPOT_FIELD = 'website';

// ------------------------------------------------------------ validation

export interface ContactForm {
  topic: Topic;
  subject: string;
  message: string;
  email: string;
  name?: string;
  details?: TechnicalDetails;
}

export type ContactResult = { ok: true; form: ContactForm } | { ok: false; errors: Record<string, string> };

// No control characters other than tab and newline (carriage returns are normalized away first).
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
// Single-line fields also refuse tab and newline.
const CONTROL_LINE = /[\u0000-\u001f\u007f]/;
// Deliberately simple: one @, no spaces, a dot in the domain. The acknowledgement email is the real test.
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/;

/** Text normalized as stored: CRLF/CR → LF, trimmed. */
export function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

export function isTopic(value: unknown): value is Topic {
  return typeof value === 'string' && Object.hasOwn(TOPICS, value);
}

export function isValidEmail(value: string): boolean {
  return value.length <= LIMITS.email && EMAIL.test(value);
}

function text(
  body: Record<string, unknown>,
  key: string,
  max: number,
  errors: Record<string, string>,
  opts: { required: boolean; multiline: boolean; label: string },
): string | undefined {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === '') {
    if (opts.required) errors[key] = `${opts.label} is required.`;
    return undefined;
  }
  if (typeof raw !== 'string') {
    errors[key] = `${opts.label} must be text.`;
    return undefined;
  }
  const value = normalizeText(raw);
  if (!value) {
    if (opts.required) errors[key] = `${opts.label} is required.`;
    return undefined;
  }
  if (value.length > max) {
    errors[key] = `${opts.label} must be at most ${max} characters.`;
    return undefined;
  }
  if ((opts.multiline ? CONTROL : CONTROL_LINE).test(value)) {
    errors[key] = `${opts.label} contains characters that are not allowed.`;
    return undefined;
  }
  return value;
}

/**
 * Validates a contact form (§3). `body.details` is optional: an object with any of DETAIL_FIELDS, each
 * short single-line text; other keys are refused so nothing unexpected is stored. The honeypot is not
 * checked here (the API handles it before validation).
 */
export function validateContact(body: Record<string, unknown>): ContactResult {
  const errors: Record<string, string> = {};
  const topic = body.topic;
  if (!isTopic(topic)) errors.topic = 'Choose a topic.';
  const subject = text(body, 'subject', LIMITS.subject, errors, { required: true, multiline: false, label: 'Subject' });
  const message = text(body, 'message', LIMITS.message, errors, { required: true, multiline: true, label: 'Message' });
  const email = text(body, 'email', LIMITS.email, errors, { required: true, multiline: false, label: 'Email' });
  if (email !== undefined && !isValidEmail(email)) errors.email = 'Enter a valid email address.';
  const name = text(body, 'name', LIMITS.name, errors, { required: false, multiline: false, label: 'Name' });

  let details: TechnicalDetails | undefined;
  const raw = body.details;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      errors.details = 'Technical details must be an object.';
    } else {
      const entries = raw as Record<string, unknown>;
      const unknown = Object.keys(entries).filter((k) => !(DETAIL_FIELDS as readonly string[]).includes(k));
      if (unknown.length) errors.details = `Unknown technical detail: ${unknown.slice(0, 3).join(', ')}.`;
      else {
        const found: TechnicalDetails = {};
        const sub: Record<string, string> = {};
        for (const field of DETAIL_FIELDS) {
          const value = text(entries, field, LIMITS.detail, sub, { required: false, multiline: false, label: field });
          if (value !== undefined) found[field] = value;
        }
        const first = Object.values(sub)[0];
        if (first) errors.details = first;
        else if (Object.keys(found).length) details = found;
      }
    }
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  const form: ContactForm = { topic: topic as Topic, subject: subject!, message: message!, email: email!.toLowerCase() };
  if (name) form.name = name;
  if (details) form.details = details;
  return { ok: true, form };
}

// ------------------------------------------------------------ references and issues

/** A message reference: `C-` and six characters of Crockford base 32 (no I, L, O, U). */
export const REF_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const REF_PATTERN = /^C-[0-9A-HJKMNP-TV-Z]{6}$/;

export function isRef(value: unknown): value is string {
  return typeof value === 'string' && REF_PATTERN.test(value);
}

/** `owner/name` as GitHub allows them. */
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export function isRepository(value: unknown): value is string {
  return typeof value === 'string' && REPO.test(value);
}

/**
 * The issue URL an admin records (§4): exactly `https://github.com/<repo>/issues/<n>` for the configured
 * repository (compared case-insensitively, as GitHub does), with a positive issue number and nothing
 * else (no query, fragment, credentials or port). Returns the canonical URL, or undefined.
 */
export function canonicalIssueUrl(value: unknown, repository: string): string | undefined {
  if (typeof value !== 'string' || !isRepository(repository) || value.length > 300) return undefined;
  const match = /^https:\/\/github\.com\/([^/?#\s]+\/[^/?#\s]+)\/issues\/([1-9][0-9]{0,9})$/.exec(value.trim());
  if (!match || match[1].toLowerCase() !== repository.toLowerCase()) return undefined;
  return `https://github.com/${repository}/issues/${match[2]}`;
}
