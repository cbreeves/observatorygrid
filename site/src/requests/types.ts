// SPDX-License-Identifier: Apache-2.0
// Shapes of the observer-side requests API (api/src/lib/request-observers.ts), docs/design/science-requests.md §6.
import type { CapabilitySummary } from '../../../shared/equipment';
import type { Fix, RequestChange, RequirementResult, ScienceCase, ScienceRequest, TimeWindow } from '../../../shared/requests';
import type { MatchOutcome } from '../../../shared/requests';

export type { MatchOutcome };

export type CommitmentStatus = 'committed' | 'needs-recheck' | 'withdrawn';

export interface PairView {
  trainId: string;
  siteId: string;
  outcome: MatchOutcome;
  results: RequirementResult[];
}

export interface Commitment {
  requestId: string;
  trainId: string;
  siteId: string;
  displayName: string;
  summary: CapabilitySummary;
  location: { lat: number; lon: number };
  window?: TimeWindow;
  status: CommitmentStatus;
  committedAt: string;
  updatedAt: string;
  recheckSince?: string;
  /** What the researcher changed since this was committed (while `needs-recheck`). */
  recheckChanges?: RequestChange[];
  withdrawnAt?: string;
  responses: number;
}

export interface SearchRow {
  id: string;
  title: string;
  scienceCase: ScienceCase;
  summary: string;
  priority: 'normal' | 'high' | 'urgent';
  time: ScienceRequest['time'];
  outcome: MatchOutcome;
  matchingPairs: { trainId: string; siteId: string }[];
  best: PairView | null;
  researcher: string;
  commitment: CommitmentStatus | null;
}
export interface SearchResult {
  requests: SearchRow[];
  pairs: number;
}

export interface DetailResult {
  request: ScienceRequest & { id: string; changedAt?: string };
  outcome: MatchOutcome;
  pairs: PairView[];
  best: { trainId: string; siteId: string } | null;
  researcher: string;
  commitment: Commitment | null;
}

export interface CommittedRow extends Commitment {
  request: { id: string; title: string; scienceCase: ScienceCase; status: string; changedAt: string | null };
}

export type { Fix };
