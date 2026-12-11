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
  /** The owner's display name (absent when their profile has none) and the commitments held. */
  ownerName?: string;
  commitments: number;
  moderation?: { reason: string; at: string };
}
export interface AdminRequestList {
  requests: AdminRequest[];
  recentDays: number;
}
