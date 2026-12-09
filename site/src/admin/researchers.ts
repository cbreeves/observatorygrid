// SPDX-License-Identifier: Apache-2.0
// Shapes of the review API (api/src/lib/researcher-review.ts) and the pure helpers of the Researchers tab.
import { OBSERVER_FIELDS, type ApplicationForm } from '../researcher/rules';

export type Status = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type StoredResubmission = { option: 'edit' } | { option: 'after'; after: string } | { option: 'banned' };

export interface QueueItem {
  id: string;
  status: Status;
  name: string | null;
  institution: string | null;
  institutionKind: string | null;
  position: string | null;
  submittedAt: string;
  version: number;
  mine: boolean;
}
export interface QueuePage {
  applications: QueueItem[];
  cursor: string | null;
  pendingCount: number;
}
export interface DecisionRecord {
  at: string;
  decision: string;
  version: number | null;
  reviewerSub: string | null;
  mine: boolean;
  resubmission: StoredResubmission | null;
  days: number | null;
  message: string | null;
  note: string | null;
}
export interface Summary {
  id: string;
  status: Status;
  version: number;
  createdAt: string;
  submittedAt: string;
  decidedAt: string | null;
  withdrawnAt: string | null;
  resubmission: StoredResubmission | null;
  noticeVersion: string;
  noticeAcceptedAt: string;
  form: ApplicationForm;
  decisions: DecisionRecord[];
}
export interface Detail {
  application: Summary & { name: string; mine: boolean };
  applicant: { sub: string; name: string; email: string | null };
  versions: { version: number; submittedAt: string; noticeVersion: string; noticeAcceptedAt: string; form: ApplicationForm; current: boolean }[];
  changedSinceLastRejection: { rejectedVersion: number; fields: string[] } | null;
  otherApplications: Summary[];
  account: { createdAt: string | null; ageDays: number | null; emailVerified: boolean; mfaEnabled: boolean; signInMethod: string; isResearcher: boolean } | null;
}

export type ResubmissionChoice = 'edit' | 'after_days' | 'banned';
export const DEFAULT_DAYS = 30;

export const isObserverField = (f: string) => (OBSERVER_FIELDS as readonly string[]).includes(f);

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function dateText(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "3 days", "5 hours": how long an application has waited. */
export function waiting(submittedAt: string, now: number): string {
  const mins = Math.max(0, Math.floor((now - Date.parse(submittedAt)) / 60_000));
  if (mins < 60) return `${mins} min`;
  if (mins < 48 * 60) return `${Math.floor(mins / 60)} h`;
  return `${Math.floor(mins / 1440)} days`;
}

/** What a rejection lets the applicant do, as one phrase after "<name> ". */
export function termsText(choice: ResubmissionChoice, days: number, now: number): string {
  if (choice === 'edit') return 'can edit and resubmit';
  if (choice === 'banned') return "can't apply again";
  return `can apply again from ${dateText(now + days * 86_400_000)}`;
}

export function storedTermsText(r: StoredResubmission | null): string {
  if (!r) return 'no terms recorded';
  if (r.option === 'edit') return 'may edit and resubmit';
  if (r.option === 'banned') return 'banned from resubmission';
  return `may apply again from ${dateText(Date.parse(r.after))}`;
}

/**
 * The email the applicant gets; mirrors api/src/lib/researcher-email.ts (T-019), whose wording
 * researchers.test.tsx checks this copy against.
 */
export function emailPreview(opts: {
  decision: 'approve' | 'reject';
  name: string;
  origin: string;
  choice: ResubmissionChoice;
  days: number;
  message: string;
  now: number;
}): { subject: string; text: string } {
  const link = `${opts.origin.replace(/\/+$/, '')}/researcher`;
  const hello = opts.name ? `Hello ${opts.name},` : 'Hello,';
  const footer = 'You receive this email because of an action on your ObservatoryGrid account.';
  if (opts.decision === 'approve') {
    return {
      subject: 'Your researcher application was approved',
      text: [hello, '', 'Your researcher application on ObservatoryGrid has been approved.', 'You now have the researcher role. Visit the link below to get started:', '', link, '', footer].join('\n') + '\n',
    };
  }
  const message = opts.message.trim();
  const next =
    opts.choice === 'edit'
      ? ['You can edit your application and resubmit it:', '', link]
      : opts.choice === 'banned'
        ? ["You can't submit further applications.", '', `Your application and its status stay visible at ${link}`]
        : [`You can apply again from ${new Date(opts.now + opts.days * 86_400_000).toISOString().slice(0, 10)}:`, '', link];
  return {
    subject: 'Your researcher application was not approved',
    text:
      [hello, '', 'Your researcher application on ObservatoryGrid was not approved.', '', ...(message ? ['The reviewer wrote:', '', message, ''] : []), ...next, '', footer].join('\n') + '\n',
  };
}
