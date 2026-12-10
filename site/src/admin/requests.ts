// SPDX-License-Identifier: Apache-2.0
// Shape of the admin Requests list (api/src/handlers/requests.ts adminView), docs/design/science-requests.md §9.
import type { RequestStatus, ScienceCase } from '../../../shared/requests/types';

export interface AdminRequest {
  id: string;
  title: string;
  scienceCase: ScienceCase;
  status: RequestStatus;
  publishedAt?: string;
  updatedAt: string;
  ownerSub: string;
  /** Not sent by the API yet (follow-up on T-063): the table shows a dash until it is. */
  ownerName?: string;
  commitments?: number;
  moderation?: { reason: string; at: string };
}
export interface AdminRequestList {
  requests: AdminRequest[];
  recentDays: number;
}
