// SPDX-License-Identifier: Apache-2.0
// Shapes of the responses API as the observer sees them (api/src/handlers/responses.ts), docs/design/request-responses.md §10.
import type { FileWarning, ResponseRecord } from '../../../shared/responses';
import type { PhotometryView } from './photometryTable';
import type { AnalysisReport, AnalysisSummary, FileCategory, Inspection } from '../../../shared/responses';

/** `GET /api/responses/{id}`'s `response`: the record without the observer's sub (the API never sends it). */
export type ResponseView = Omit<ResponseRecord, 'observerSub' | 'commitmentId'> & {
  uploadsInProgress?: number;
  reservedBytes?: number;
  removal?: { reason?: string; at?: string };
  /** Present once the response has been submitted for analysis (frame-analysis.md §7). */
  analysis?: { startedAt: string | null; analyzedAt: string | null; progress: { files: number; filesDone: number; rows: number } | null; summary: AnalysisSummary | null; report?: AnalysisReport | null; runs: number };
  /** Present for a transit, variable-star or photometry request (photometry.md §4). */
  photometry?: PhotometryView;
};

export interface FileView {
  id: string;
  category: FileCategory;
  group: string;
  master?: boolean;
  name: string;
  bytes: number;
  uploadedAt: string;
  inspection?: Inspection;
  warnings: FileWarning[];
}

/** An upload the API has reserved but not yet settled (resumable after a reload). */
export interface UploadView {
  id: string;
  fileId: string;
  category: FileCategory;
  group: string;
  name: string;
  bytes: number;
  kind: 'put' | 'multipart';
  partBytes?: number;
  parts?: number;
  createdAt: string;
}

export interface ResponseDetail {
  response: ResponseView;
  /** The observer's stored and reserved bytes over all their responses (toward OBSERVER_QUOTA_BYTES). */
  observerUsedBytes?: number;
  files: FileView[];
  uploads: UploadView[];
  /** Null once submitted. */
  submit: { ok: boolean; reasons: string[] } | null;
  request: { id: string; title: string; status: string } | null;
}

export interface ResponseRow extends ResponseView {
  request: { id: string; title: string | null };
}

export interface CommentView {
  id: string;
  role: 'observer' | 'researcher';
  mine: boolean;
  text: string;
  createdAt: string;
}
