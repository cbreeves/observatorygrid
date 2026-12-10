// SPDX-License-Identifier: Apache-2.0
// Browser uploads to S3 (docs/design/request-responses.md §4): Uppy's core and aws-s3 plugins, headless (our own
// screens, no Dashboard), driven by our endpoints: the API reserves the quota and presigns, the bytes go straight
// to S3. Nothing is kept in browser storage: after a reload the unfinished uploads are listed again by the API and
// continue (multipart) from the parts S3 already has once the same file is chosen again.
import Uppy from '@uppy/core';
import AwsS3 from '@uppy/aws-s3';
import { extensionOf, formatOf, PART_BYTES, uploadPlan, type FileCategory } from '../../../shared/responses';
import type { Call } from '../equipment/types';
import type { FileView, UploadView } from './types';


export interface UploadTarget {
  category: FileCategory;
  group: string;
  master?: boolean;
}

export type UploadState = 'uploading' | 'paused' | 'finishing' | 'error';

export interface UploadItem extends UploadTarget {
  id: string;
  name: string;
  bytes: number;
  percent: number;
  state: UploadState;
  error?: string;
  /** Multipart uploads can be paused. */
  pausable: boolean;
  /** The API's id of this upload, once it has started. */
  uploadId?: string;
}

interface Registered {
  uploadId: string;
  kind: 'put' | 'multipart';
  done: boolean;
}

type Meta = { category: string; group: string; master?: boolean };
type UploadParameters = { method: 'PUT'; url: string; headers: Record<string, string> };

/** The browser sets Content-Length itself (the URL was signed with it); naming it here would only be ignored. */
const NO_HEADERS: Record<string, string> = {};

const base = (responseId: string) => `/responses/${encodeURIComponent(responseId)}`;

/** The S3 callbacks Uppy needs, over our API. Exported for tests. */
export function s3Callbacks(call: Call, responseId: string, registry: Map<string, Registered>, onFile: (f: FileView) => void) {
  const uploads = `${base(responseId)}/uploads`;
  const fileUrl = (id: string) => `${uploads}/${encodeURIComponent(id)}`;
  type F = { id: string; name?: string; size?: number | null; meta: Record<string, unknown> };
  const start = async (file: F) => {
    const m = file.meta as unknown as Meta;
    const out = await call<{ upload: { id: string; kind: 'put' | 'multipart'; url?: string } }>(uploads, {
      method: 'POST',
      body: { category: m.category, group: m.group, name: file.name, bytes: file.size, ...(m.master ? { master: true } : {}) },
    });
    registry.set(file.id, { uploadId: out.upload.id, kind: out.upload.kind, done: false });
    return out.upload;
  };
  return {
    shouldUseMultipart: (file: F) => uploadPlan(file.size ?? 0, formatOf(extensionOf(file.name ?? '') ?? '.fits')).kind === 'multipart',
    getChunkSize: () => PART_BYTES,
    async getUploadParameters(file: F): Promise<UploadParameters> {
      const u = await start(file);
      return { method: 'PUT', url: u.url ?? '', headers: NO_HEADERS };
    },
    async createMultipartUpload(file: F) {
      const u = await start(file);
      return { uploadId: u.id, key: u.id };
    },
    async signPart(_file: F, opts: { uploadId: string; partNumber: number }): Promise<UploadParameters> {
      const out = await call<{ parts: { partNumber: number; url: string }[] }>(`${fileUrl(opts.uploadId)}/parts`, {
        method: 'POST', body: { partNumbers: [opts.partNumber] },
      });
      return { method: 'PUT', url: out.parts[0].url, headers: NO_HEADERS };
    },
    async listParts(_file: F, opts: { uploadId: string }) {
      const out = await call<{ parts: { partNumber: number; etag: string; bytes: number }[] }>(`${fileUrl(opts.uploadId)}/parts`);
      return out.parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag, Size: p.bytes }));
    },
    async completeMultipartUpload(file: F, opts: { uploadId: string; parts: { PartNumber?: number; ETag?: string }[] }) {
      const out = await call<{ file: FileView }>(`${fileUrl(opts.uploadId)}/complete`, {
        method: 'POST', body: { parts: opts.parts.map((p) => ({ partNumber: p.PartNumber, etag: p.ETag })) },
      });
      const reg = registry.get(file.id);
      if (reg) reg.done = true;
      onFile(out.file);
      return { location: '' };
    },
    async abortMultipartUpload(file: F, opts: { uploadId: string }) {
      const reg = registry.get(file.id);
      if (reg) reg.done = true;
      await call(fileUrl(opts.uploadId), { method: 'DELETE' });
    },
  };
}

/** Owns one Uppy instance for one response and publishes the list of uploads in flight. */
export class UploadController {
  private readonly uppy: Uppy<Meta, Record<string, never>>;
  private readonly registry = new Map<string, Registered>();
  private readonly listeners = new Set<() => void>();
  private errors = new Map<string, string>();
  private paused = new Set<string>();
  private snapshotValue: UploadItem[] = [];

  constructor(private readonly call: Call, private readonly responseId: string, private readonly onFile: (f: FileView) => void) {
    const uppy = new Uppy<Meta, Record<string, never>>({ autoProceed: false, allowMultipleUploadBatches: true });
    this.uppy = uppy;
    const cb = s3Callbacks(call, responseId, this.registry, onFile);
    // 4 parts at a time (§4): one file at a time, its parts in sequence is Uppy's default, so run 4 files.
    uppy.use(AwsS3, { limit: 4, ...cb } as never);
    const refresh = () => this.refresh();
    uppy.on('upload-progress', refresh);
    uppy.on('upload-pause', (file, isPaused) => {
      if (!file) return;
      if (isPaused) this.paused.add(file.id); else this.paused.delete(file.id);
      refresh();
    });
    uppy.on('upload-error', (file, error) => {
      if (file) this.errors.set(file.id, error?.message || 'The upload failed.');
      refresh();
    });
    uppy.on('upload-success', (file) => {
      if (file) void this.finishPut(file.id);
      refresh();
    });
    uppy.on('file-removed', (file) => {
      const reg = this.registry.get(file.id);
      // A single PUT has no abort callback: release its reservation here.
      if (reg && !reg.done && reg.kind === 'put') void this.call(`${base(this.responseId)}/uploads/${encodeURIComponent(reg.uploadId)}`, { method: 'DELETE' }).catch(() => undefined);
      this.registry.delete(file.id);
      this.errors.delete(file.id);
      refresh();
    });
  }

  /** A single PUT is done at S3; the API checks the object and settles the reservation. */
  private async finishPut(uppyId: string): Promise<void> {
    const reg = this.registry.get(uppyId);
    if (!reg || reg.done || reg.kind !== 'put') return;
    reg.done = true;
    try {
      const out = await this.call<{ file: FileView }>(`${base(this.responseId)}/uploads/${encodeURIComponent(reg.uploadId)}/complete`, { method: 'POST', body: {} });
      this.onFile(out.file);
      this.uppy.removeFile(uppyId);
    } catch (e) {
      reg.done = false;
      this.errors.set(uppyId, e instanceof Error ? e.message : 'The file could not be finished.');
      this.refresh();
    }
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  getSnapshot = (): UploadItem[] => this.snapshotValue;

  private refresh(): void {
    this.snapshotValue = this.uppy.getFiles().map((f) => {
      const total = f.size ?? 0;
      const error = this.errors.get(f.id);
      const reg = this.registry.get(f.id);
      const multipart = (total > 0 && uploadPlan(total, formatOf(extensionOf(f.name ?? '') ?? '.fits')).kind === 'multipart');
      const percent = total > 0 ? Math.min(100, Math.floor(((f.progress.bytesUploaded as number) || 0) / total * 100)) : 0;
      const state: UploadState = error ? 'error' : this.paused.has(f.id) ? 'paused' : reg?.done || percent >= 100 ? 'finishing' : 'uploading';
      return {
        id: f.id, name: f.name ?? '', bytes: total, category: f.meta.category as FileCategory, group: f.meta.group, master: f.meta.master,
        percent, state, error, pausable: multipart, uploadId: reg?.uploadId,
      };
    });
    for (const fn of this.listeners) fn();
  }

  /** Adds a file under a category and group and starts it. Returns an error sentence when it can't be added. */
  add(file: File, target: UploadTarget, resume?: UploadView): string | null {
    try {
      const id = this.uppy.addFile({ name: file.name, type: file.type, data: file, source: 'ObservatoryGrid', meta: { category: target.category, group: target.group, master: target.master } });
      if (resume) {
        this.registry.set(id, { uploadId: resume.id, kind: 'multipart', done: false });
        this.uppy.setFileState(id, { s3Multipart: { uploadId: resume.id, key: resume.id } } as never);
      }
      this.refresh();
      void this.uppy.upload();
      return null;
    } catch (e) {
      return e instanceof Error ? e.message.replace(/^.*?: /, '') : 'The file could not be added.';
    }
  }

  pause(id: string): void { if (!this.paused.has(id)) this.uppy.pauseResume(id); }
  resume(id: string): void { if (this.paused.has(id)) this.uppy.pauseResume(id); }
  cancel(id: string): void { this.uppy.removeFile(id); }
  retry(id: string): void {
    this.errors.delete(id);
    void this.uppy.retryUpload(id);
    this.refresh();
  }

  get busy(): boolean { return this.snapshotValue.length > 0; }

  destroy(): void {
    this.uppy.destroy();
    this.listeners.clear();
  }
}
