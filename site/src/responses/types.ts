// SPDX-License-Identifier: Apache-2.0
// What the responses API sends the request's owner and moderators (api/src/handlers/responses.ts sharedView,
// fileView, commentView; docs/design/request-responses.md §3, §5, §10). Never a file URL, S3 key or observer sub.
import type { FileCategory, FileWarning, Inspection, LicenseRecord, ResponseLink, ResponseMode, ResponseNight, ResponseStatus } from '../../../shared/responses';

export interface ResponseView {
  id: string;
  requestId: string;
  observerName: string;
  night: ResponseNight;
  trainSummary: string;
  siteRegion?: { lat: number; lon: number };
  mode: ResponseMode;
  license?: LicenseRecord;
  note?: string;
  externalLinks?: ResponseLink[];
  status: ResponseStatus;
  receivedAt?: string;
  removal?: { reason: string; at: string };
  bytes: number;
  fileCount: number;
  retainUntil?: string;
  createdAt: string;
  updatedAt: string;
  submittedAt?: string;
}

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

export interface CommentView {
  id: string;
  role: 'observer' | 'researcher';
  mine: boolean;
  text: string;
  createdAt: string;
}
