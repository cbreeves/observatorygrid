// SPDX-License-Identifier: Apache-2.0
// The two uploaders (docs/design/request-responses.md §3, §4): one zip, or organized frames in sections (science by
// target and filter, bias, darks, flats, dark-flats, other). Rendered only once the license is accepted.
import { useRef, useState, type DragEvent } from 'react';
import {
  CALIBRATION_CATEGORIES, CATEGORIES, FILE_EXTENSIONS, GROUP_HINTS, canRecheck, validateUpload, type Category,
} from '../../../shared/responses';
import { Cluster, ErrorNote, Field, Group, Stack, Tip } from '../ui';
import type { GlossaryKey } from '../help/glossary';
import { formatBytes, SECTION_LABEL } from './format';
import { suggest } from './suggest';
import type { FileView, UploadView } from './types';
import type { UploadController, UploadItem, UploadTarget } from './uploader';

export interface UploaderProps {
  mode: 'zip' | 'frames';
  files: FileView[];
  /** Reserved on the server, not running in this page (after a reload). */
  unfinished: UploadView[];
  items: UploadItem[];
  controller: UploadController;
  onDeleteFile(f: FileView): void;
  /** "Check again" for a file whose inspection failed (§6); resolves when the check has finished. */
  onRecheckFile(f: FileView): Promise<void>;
  onCancelUnfinished(u: UploadView): void;
}

/** The tip beside each section's heading (every category but Other has one). */
const SECTION_TIP: Partial<Record<Category, GlossaryKey>> = { science: 'light-frame', bias: 'bias', dark: 'dark', flat: 'flat', 'dark-flat': 'dark-flat' };

const ACCEPT = FILE_EXTENSIONS.join(',');

function ItemRow({ item, controller }: { item: UploadItem; controller: UploadController }) {
  return (
    <li className="upload-row">
      <span className="upload-name">{item.name}</span>
      <span className="muted">{formatBytes(item.bytes)}</span>
      <progress max={100} value={item.percent} aria-label={`Progress of ${item.name}`} />
      <span className="muted" role="status">
        {item.state === 'error' ? item.error : item.state === 'paused' ? `Paused at ${item.percent}%` : item.state === 'finishing' ? 'Finishing…' : `${item.percent}%`}
      </span>
      <Cluster gap={1}>
        {item.state === 'uploading' && item.pausable && <button type="button" className="button button-secondary button-sm" onClick={() => controller.pause(item.id)}>Pause</button>}
        {item.state === 'paused' && <button type="button" className="button button-secondary button-sm" onClick={() => controller.resume(item.id)}>Resume</button>}
        {item.state === 'error' && <button type="button" className="button button-secondary button-sm" onClick={() => controller.retry(item.id)}>Retry</button>}
        <button type="button" className="button button-quiet button-sm" onClick={() => controller.cancel(item.id)}>Cancel</button>
      </Cluster>
    </li>
  );
}

function FileRow({ file, onDelete, onRecheck }: { file: FileView; onDelete(): void; onRecheck(): Promise<void> }) {
  const [checking, setChecking] = useState(false);
  // Inspection failed (none stored long after the upload, or the file couldn't be read): the observer may retry it.
  const failed = canRecheck(file, Date.now());
  const recheck = () => {
    setChecking(true);
    void onRecheck().finally(() => setChecking(false));
  };
  return (
    <li className="upload-row">
      <span className="upload-name">{file.name}{file.master ? ' (master)' : ''}</span>
      <span className="muted">{formatBytes(file.bytes)}</span>
      <span className="muted">{checking ? 'Checking…' : failed ? (file.inspection ? 'Couldn’t be read' : 'Check didn’t finish') : 'Uploaded'}</span>
      <Cluster gap={1}>
        {failed && (
          <button type="button" className="button button-secondary button-sm" onClick={recheck} disabled={checking} aria-label={`Check ${file.name} again`}>Check again</button>
        )}
        <button type="button" className="button button-quiet button-sm" onClick={onDelete} aria-label={`Delete ${file.name}`}>Delete</button>
      </Cluster>
    </li>
  );
}

/** Unfinished uploads from before a reload: choose the same file again to continue (multipart) or cancel. */
function Unfinished({ list, controller, onCancel }: { list: UploadView[]; controller: UploadController; onCancel(u: UploadView): void }) {
  const [error, setError] = useState<string | null>(null);
  if (list.length === 0) return null;
  const pick = (u: UploadView, file: File | undefined) => {
    if (!file) return;
    if (file.name !== u.name || file.size !== u.bytes) {
      setError(`That is not the same file: choose “${u.name}” (${formatBytes(u.bytes)}).`);
      return;
    }
    setError(null);
    const problem = controller.add(file, { category: u.category, group: u.group }, u);
    if (problem) setError(problem);
  };
  return (
    <Stack gap={2} as="section" aria-label="Unfinished uploads">
      <h3>Unfinished uploads</h3>
      <p className="muted">These started before the page was reloaded. Choose the same file again to continue where it stopped.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="plain-list">
        {list.map((u) => (
          <li key={u.id} className="upload-row">
            <span className="upload-name">{u.name}</span>
            <span className="muted">{formatBytes(u.bytes)}</span>
            {u.kind === 'multipart' ? (
              <label className="button button-secondary button-sm">
                Choose file to continue
                <input type="file" className="visually-hidden" aria-label={`Continue ${u.name}`} onChange={(e) => { pick(u, e.target.files?.[0]); e.target.value = ''; }} />
              </label>
            ) : <span className="muted">Cancel and add the file again.</span>}
            <button type="button" className="button button-quiet button-sm" onClick={() => onCancel(u)}>Cancel</button>
          </li>
        ))}
      </ul>
    </Stack>
  );
}

export function ZipUploader({ files, unfinished, items, controller, onDeleteFile, onRecheckFile, onCancelUnfinished }: UploaderProps) {
  const [error, setError] = useState<string | null>(null);
  const has = files.length > 0 || items.length > 0 || unfinished.length > 0;
  const add = (file: File | undefined) => {
    if (!file) return;
    const v = validateUpload('zip', { category: 'archive', group: '', name: file.name, bytes: file.size });
    if (!v.ok) { setError(Object.values(v.errors)[0] ?? 'This file can’t be uploaded.'); return; }
    setError(null);
    const problem = controller.add(file, { category: 'archive' as never, group: '' });
    if (problem) setError(problem);
  };
  return (
    <Group title="Your zip file">
      <Stack gap={3}>
        <p className="muted">Upload one .zip with your frames and calibration files inside. Zips that contain programs or scripts are refused.</p>
        {!has && (
          <Field id="zip-file" label="Zip file" tip="multipart" hint="Large files upload in 64 MB parts and can be paused and resumed.">
            <input type="file" accept=".zip" onChange={(e) => { add(e.target.files?.[0]); e.target.value = ''; }} />
          </Field>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        <ul className="plain-list">
          {files.map((f) => <FileRow key={f.id} file={f} onDelete={() => onDeleteFile(f)} onRecheck={() => onRecheckFile(f)} />)}
          {items.map((i) => <ItemRow key={i.id} item={i} controller={controller} />)}
        </ul>
        <Unfinished list={unfinished} controller={controller} onCancel={onCancelUnfinished} />
      </Stack>
    </Group>
  );
}

function Section({ category, files, items, controller, onDeleteFile, onRecheckFile }: {
  category: Category; files: FileView[]; items: UploadItem[]; controller: UploadController; onDeleteFile(f: FileView): void;
  onRecheckFile(f: FileView): Promise<void>;
}) {
  const [group, setGroup] = useState('');
  const [master, setMaster] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [hints, setHints] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const calibration = CALIBRATION_CATEGORIES.includes(category);

  const addAll = async (list: File[]) => {
    const problems: string[] = [];
    const notes: string[] = [];
    for (const file of list) {
      const s = await suggest(file, category);
      const g = group.trim() || s.group || '';
      const target: UploadTarget = { category, group: g, ...(calibration && master ? { master: true } : {}) };
      const v = validateUpload('frames', { ...target, name: file.name, bytes: file.size });
      if (!v.ok) { problems.push(`${file.name}: ${Object.values(v.errors)[0]}`); continue; }
      if (!group.trim() && s.group) notes.push(`${file.name}: group “${s.group}” suggested from its header.`);
      const problem = controller.add(file, { ...target, group: v.value.group });
      if (problem) problems.push(`${file.name}: ${problem}`);
    }
    setErrors(problems);
    setHints(notes);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    void addAll([...e.dataTransfer.files]);
  };

  const groups = [...new Set([...files.map((f) => f.group), ...items.map((i) => i.group)])].sort();
  const headingId = `section-${category}`;
  return (
    <section className="upload-section" aria-labelledby={headingId} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <Cluster gap={1}>
        <h3 id={headingId}>{SECTION_LABEL[category]}</h3>
        {SECTION_TIP[category] && <Tip term={SECTION_TIP[category]} />}
      </Cluster>
      <Stack gap={2}>
        <Cluster gap={3}>
          <Field id={`group-${category}`} label="Group" tip="upload-group" hint={`${GROUP_HINTS[category]}. Left empty, it is suggested from the file headers.`}>
            <input type="text" value={group} maxLength={80} onChange={(e) => setGroup(e.target.value)} />
          </Field>
          {calibration && (
            <label className="checkbox"><input type="checkbox" checked={master} onChange={(e) => setMaster(e.target.checked)} /><span>These are master frames</span></label>
          )}
          {calibration && <Tip term="master-frames" />}
          <button type="button" className="button button-secondary" onClick={() => input.current?.click()}>Add files…</button>
          <input ref={input} type="file" multiple accept={ACCEPT} className="visually-hidden" aria-label={`Add ${SECTION_LABEL[category]} files`} tabIndex={-1}
            onChange={(e) => { void addAll([...(e.target.files ?? [])]); e.target.value = ''; }} />
        </Cluster>
        <p className="muted">Or drop files here.</p>
        {hints.length > 0 && <ul className="plain-list muted">{hints.map((h) => <li key={h}>{h}</li>)}</ul>}
        {errors.length > 0 && <ul className="plain-list error" role="alert">{errors.map((h) => <li key={h}>{h}</li>)}</ul>}
        {groups.map((g) => (
          <div key={g}>
            <h4>{g || 'No group'}</h4>
            <ul className="plain-list">
              {files.filter((f) => f.group === g).map((f) => <FileRow key={f.id} file={f} onDelete={() => onDeleteFile(f)} onRecheck={() => onRecheckFile(f)} />)}
              {items.filter((i) => i.group === g).map((i) => <ItemRow key={i.id} item={i} controller={controller} />)}
            </ul>
          </div>
        ))}
      </Stack>
    </section>
  );
}

export function FramesUploader({ files, unfinished, items, controller, onDeleteFile, onRecheckFile, onCancelUnfinished }: UploaderProps) {
  return (
    <Group title="Your frames">
      <Stack gap={4}>
        <p className="muted">Put each file in its section. Science frames are grouped by target and filter (for example “M 57/R”).</p>
        {CATEGORIES.map((c) => (
          <Section key={c} category={c} files={files.filter((f) => f.category === c)} items={items.filter((i) => i.category === c)} controller={controller} onDeleteFile={onDeleteFile} onRecheckFile={onRecheckFile} />
        ))}
        <Unfinished list={unfinished} controller={controller} onCancel={onCancelUnfinished} />
      </Stack>
    </Group>
  );
}
