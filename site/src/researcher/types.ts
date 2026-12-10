// SPDX-License-Identifier: Apache-2.0
import type { ApplicationForm } from '../../../shared/researcher-application';

/** What `GET /api/researcher/application` answers (api/src/handlers/researcher.ts). */
export type Resubmission = { option: 'edit' } | { option: 'after'; after: string } | { option: 'banned' };

export interface ApplicationView {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  version: number;
  submittedAt: string;
  decidedAt: string | null;
  withdrawnAt: string | null;
  noticeVersion: string;
  resubmission: Resubmission | null;
  /** The reviewer's message to the applicant, on a rejection. */
  message: string | null;
  form: ApplicationForm;
}

export interface NextSteps {
  canSubmitNew: boolean;
  canEdit: boolean;
  canWithdraw: boolean;
  canSubmitAfter: string | null;
  banned: boolean;
  isResearcher: boolean;
}

export interface ApplicationResponse {
  applicant: { name: string; email: string };
  noticeVersion: string;
  current: ApplicationView | null;
  next: NextSteps;
}
