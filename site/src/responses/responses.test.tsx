// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiError } from '../auth/api';
import { visibleItems } from '../features/nav';
import { PART_BYTES } from '../../../shared/responses';
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense';
import { expectNoAxeViolations } from '../test/helpers';

type Call = { path: string; method: string; body?: unknown };
let calls: Call[];
let routes: Record<string, (init: { method?: string; body?: unknown }) => unknown>;

const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  const method = init.method ?? 'GET';
  calls.push({ path, method, body: init.body });
  const key = `${method} ${path.split('?')[0]}`;
  if (!routes[key]) throw new Error(`unexpected call ${key}`);
  return routes[key](init);
};
const auth = { status: 'signedIn', call, features: ['responses'], permissions: ['observer'], ready: true };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));

import Comments from './Comments';
import MyResponsesPage from './MyResponsesPage';
import NewResponseDialog from './NewResponseDialog';
import ResponsePage from './ResponsePage';
import { groupFor } from './suggest';
import { s3Callbacks } from './uploader';
import { formatBytes } from './format';
import type { FileView, ResponseDetail, ResponseView } from './types';

const RID = 'req1.resp1';
const base: ResponseView = {
  id: RID, requestId: 'req1', observerName: 'Obs', night: { kind: 'date', date: '2027-03-01' }, trainSummary: 's', mode: 'frames',
  status: 'draft', bytes: 0, fileCount: 0, createdAt: '2027-03-01T10:00:00.000Z', updatedAt: '2027-03-01T10:00:00.000Z',
} as ResponseView;
const file = (extra: Partial<FileView> = {}): FileView => ({
  id: 'f1', category: 'science', group: 'M 57/R', name: 'light1.fits', bytes: 2048, uploadedAt: '2027-03-01T11:00:00.000Z',
  inspection: { status: 'ok', format: 'fits', properties: {}, hasLocation: false, hasObserver: false }, warnings: [], ...extra,
});
const detail = (response: Partial<ResponseView>, files: FileView[] = [], extra: Partial<ResponseDetail> = {}): ResponseDetail => ({
  response: { ...base, ...response }, files, uploads: [], submit: { ok: files.length > 0, reasons: files.length ? [] : ['Upload at least one file.'] },
  request: { id: 'req1', title: 'Transit of a planet', status: 'published' }, ...extra,
});

const requestDetail = {
  request: { id: 'req1', title: 'Transit of a planet', credit: { kind: 'acknowledgement' }, time: { mode: 'campaign', startDate: '2027-03-01', endDate: '2027-03-10', cadence: { kind: 'nightly' }, minNights: 1 } },
  researcher: 'Dr Ada Researcher',
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/responses/${RID}`]}>
      <Routes>
        <Route path="/responses/:id" element={<ResponsePage />} />
        <Route path="/responses" element={<p>list</p>} />
      </Routes>
    </MemoryRouter>,
  );

let current: ResponseDetail;
beforeEach(() => {
  calls = [];
  current = detail({});
  routes = {
    [`GET /responses/${RID}`]: () => current,
    'GET /requests/req1': () => requestDetail,
  };
});
afterEach(cleanup);

describe('navigation', () => {
  const ids = (permissions: string[], features: string[]) =>
    visibleItems('left', { signedIn: true, ready: true, permissions, features }).map((n) => n.id);
  test('My responses needs the responses flag and the observer permission', () => {
    expect(ids(['observer'], ['responses'])).toContain('my-responses');
    expect(ids(['observer'], [])).not.toContain('my-responses');
    expect(ids([], ['responses'])).not.toContain('my-responses');
  });
});

describe('license step gates the upload', () => {
  test('a draft shows the full license, the header warning and the credit line, and no uploader', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Observation License' });
    expect(screen.getByText(/exact location and your name/i)).toBeTruthy();
    expect(screen.getByText(/ASTAP \(Han Kleijn, hnsky.org\)/)).toBeTruthy();
    expect(screen.getByText(/License to the researcher and their institution/)).toBeTruthy();
    await screen.findByText(/Dr Ada Researcher/);
    expect(document.querySelector('input[type=file]')).toBeNull();
    expect(screen.queryByText('Your frames')).toBeNull();
    expect(screen.getByRole('button', { name: 'Accept and continue' })).toHaveProperty('disabled', true);
  });

  test('accepting records the current version, then the uploader appears', async () => {
    routes[`POST /responses/${RID}/license`] = () => {
      current = detail({ status: 'licensed', license: { version: OBSERVATION_LICENSE.version, acceptedAt: '2027-03-01T10:05:00.000Z', grantees: { researcherName: 'Dr Ada Researcher' } } });
      return { response: current.response };
    };
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Observation License' });
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Accept and continue' }));
    await screen.findByText('Your frames');
    expect(calls.find((c) => c.path.endsWith('/license'))?.body).toEqual({ version: OBSERVATION_LICENSE.version });
    expect(screen.getByText('Review and submit')).toBeTruthy();
    // The caps (T-124) are shown with the totals.
    expect(screen.getByText(/0 of 10,000 files/)).toBeTruthy();
  });

  test('a stale license version is explained', async () => {
    routes[`POST /responses/${RID}/license`] = () => { throw new ApiError(409, 'license_version', 'The Observation License has changed.'); };
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('heading', { name: 'Observation License' });
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Accept and continue' }));
    await screen.findByText(/has changed/);
  });
});

describe('upload mode', () => {
  test('switching with files uploaded asks first and sends the confirmation', async () => {
    current = detail({ status: 'licensed', fileCount: 1, bytes: 2048 }, [file()]);
    routes[`PUT /responses/${RID}`] = () => ({ response: current.response });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Your frames');
    await user.click(screen.getByRole('radio', { name: /One zip file/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/deletes the 1 file uploaded so far/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Delete my files and switch' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ mode: 'zip', confirm: true }));
  });

  test('switching with nothing uploaded needs no confirmation', async () => {
    current = detail({ status: 'licensed' });
    routes[`PUT /responses/${RID}`] = () => ({ response: current.response });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Your frames');
    await user.click(screen.getByRole('radio', { name: /One zip file/ }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ mode: 'zip' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('review and submit', () => {
  const flagged = file({
    id: 'f2', name: 'dark1.fits', category: 'dark', group: '300s',
    warnings: [
      { code: 'type-mismatch', message: 'The header says this is a light frame, not a dark.', blocking: false },
      { code: 'location-present', message: "The file's header contains the observing site's coordinates. The researcher will be able to see them.", blocking: false },
    ],
  });

  test('warnings are listed per file, including location in the header', async () => {
    current = detail({ status: 'licensed', fileCount: 2, bytes: 4096 }, [file(), flagged]);
    renderPage();
    const list = await screen.findByRole('list', { name: 'Warnings by file' });
    expect(within(list).getByText('dark1.fits')).toBeTruthy();
    expect(within(list).getByText(/header says this is a light frame/)).toBeTruthy();
    expect(within(list).getByText(/observing site's coordinates/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit response…' })).toHaveProperty('disabled', false);
  });

  test('the review shows the observer\'s used storage against the 1 TB quota (and the plain quota when it is unknown)', async () => {
    current = detail({ status: 'licensed', fileCount: 1, bytes: 2048 }, [file()], { observerUsedBytes: 250 * 1024 ** 3 });
    const first = renderPage();
    await screen.findByRole('button', { name: 'Submit response…' });
    expect(screen.getByText(/250 GB of 1\.0 TB in all your responses/)).toBeTruthy();
    first.unmount();
    current = detail({ status: 'licensed', fileCount: 1, bytes: 2048 }, [file()]);
    renderPage();
    await screen.findByRole('button', { name: 'Submit response…' });
    expect(screen.getByText(/\(and 1\.0 TB in all your responses\)/)).toBeTruthy();
  });

  test('blocking items disable Submit and are explained', async () => {
    const zip = file({
      id: 'z', name: 'archive.zip', category: 'archive' as never, group: '',
      warnings: [{ code: 'zip-executable', message: 'The zip contains programs or scripts.', blocking: true }],
    });
    current = detail({ status: 'licensed', mode: 'zip', fileCount: 1 }, [zip], { submit: { ok: false, reasons: ['"archive.zip" contains programs or scripts.'] } });
    renderPage();
    await screen.findByText('Your zip file');
    expect(screen.getByRole('button', { name: 'Submit response…' })).toHaveProperty('disabled', true);
    const why = screen.getByRole('group', { name: "Why you can't submit yet" });
    expect(within(why).getByText(/contains programs or scripts/)).toBeTruthy();
    expect(screen.getByText(/Blocks submitting/)).toBeTruthy();
  });

  test('no files: submit is disabled', async () => {
    current = detail({ status: 'licensed' });
    renderPage();
    await screen.findByText('Review and submit');
    expect(screen.getByRole('button', { name: 'Submit response…' })).toHaveProperty('disabled', true);
    expect(screen.getByText('Upload at least one file.')).toBeTruthy();
  });

  test('submitting asks for confirmation that the license becomes irrevocable', async () => {
    current = detail({ status: 'licensed', fileCount: 1 }, [file()]);
    routes[`POST /responses/${RID}/submit`] = () => {
      current = detail({ status: 'submitted', submittedAt: '2027-03-02T00:00:00.000Z', fileCount: 1 }, [file()], { submit: null });
      return { response: current.response };
    };
    routes[`GET /responses/${RID}/comments`] = () => ({ comments: [] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Submit response…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/irrevocable/)).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/submit'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Submit and license' }));
    await screen.findByText('Your submission');
    expect(screen.getByText('Comments')).toBeTruthy();
  });
});

describe('comments', () => {
  test('posting adds the comment as text, and an own recent comment can be deleted', async () => {
    const now = new Date().toISOString();
    routes[`GET /responses/${RID}/comments`] = () => ({ comments: [{ id: 'c0', role: 'researcher', mine: false, text: 'Thanks <b>so much</b>', createdAt: now }] });
    routes[`POST /responses/${RID}/comments`] = (init) => ({ comment: { id: 'c1', role: 'observer', mine: true, text: (init.body as { text: string }).text, createdAt: new Date().toISOString() } });
    routes[`DELETE /responses/${RID}/comments/c1`] = () => ({ deleted: true });
    const user = userEvent.setup();
    render(<Comments responseId={RID} canPost />);
    expect(await screen.findByText('Thanks <b>so much</b>')).toBeTruthy();
    expect(document.querySelector('.comment-text b')).toBeNull();
    // Someone else's comment has no Delete.
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await user.type(screen.getByLabelText('Your comment'), 'Frames are good');
    await user.click(screen.getByRole('button', { name: 'Post comment' }));
    await screen.findByText('Frames are good');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ text: 'Frames are good' });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Frames are good')).toBeNull());
  });

  test('an own comment older than 15 minutes has no Delete', async () => {
    routes[`GET /responses/${RID}/comments`] = () => ({ comments: [{ id: 'c2', role: 'observer', mine: true, text: 'Old', createdAt: new Date(Date.now() - 20 * 60_000).toISOString() }] });
    render(<Comments responseId={RID} canPost />);
    await screen.findByText('Old');
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});

describe('My responses', () => {
  test('lists responses with status and links to them', async () => {
    routes['GET /responses/mine'] = () => ({ responses: [{ ...base, status: 'submitted', fileCount: 3, bytes: 3 * 1024 * 1024, request: { id: 'req1', title: 'Transit of a planet' } }] });
    render(<MemoryRouter><MyResponsesPage /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'Transit of a planet' });
    expect(link.getAttribute('href')).toBe(`/responses/${RID}`);
    expect(screen.getByText('Submitted')).toBeTruthy();
    expect(screen.getByText(/3 files, 3.0 MB/)).toBeTruthy();
  });
});

describe('New response', () => {
  test('sends the night and mode, then opens the response', async () => {
    routes['POST /requests/req1/responses'] = () => ({ response: base });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<NewResponseDialog requestId="req1" title="Transit of a planet" onClose={() => undefined} />} />
          <Route path="/responses/:id" element={<p>opened</p>} />
        </Routes>
      </MemoryRouter>,
    );
    const start = await screen.findByRole('button', { name: 'Start response' });
    expect(start).toHaveProperty('disabled', true);
    await screen.findByLabelText('Night');
    await user.type(screen.getByLabelText('Night'), '2027-03-02');
    await user.click(screen.getByRole('radio', { name: /One zip file/ }));
    await user.click(screen.getByRole('button', { name: 'Start response' }));
    await screen.findByText('opened');
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ night: { kind: 'date', date: '2027-03-02' }, mode: 'zip' });
  });

  test('says how many responses a request takes, and shows the refusal past it (T-124)', async () => {
    routes['POST /requests/req1/responses'] = () => { throw new ApiError(409, 'too_many_responses', 'You can have at most 20 responses to one request. Delete one you have not submitted first.'); };
    const user = userEvent.setup();
    render(<MemoryRouter><NewResponseDialog requestId="req1" title="Transit of a planet" onClose={() => undefined} /></MemoryRouter>);
    expect(await screen.findByText(/up to 20 responses to one request/)).toBeTruthy();
    await screen.findByLabelText('Night');
    await user.type(screen.getByLabelText('Night'), '2027-03-02');
    await user.click(screen.getByRole('button', { name: 'Start response' }));
    expect(await screen.findByText(/at most 20 responses to one request/)).toBeTruthy();
  });
});

describe('S3 callbacks', () => {
  const mk = () => {
    const done: FileView[] = [];
    const registry = new Map();
    const cb = s3Callbacks(call as never, RID, registry, (f) => done.push(f));
    return { cb, done, registry };
  };
  const f = { id: 'u1', name: 'big.fits', size: 300 * 1024 * 1024, meta: { category: 'science', group: 'M 57/R' } };

  test('multipart: start, sign one part, list, complete with ETags, abort', async () => {
    routes[`POST /responses/${encodeURIComponent(RID)}/uploads`] = () => ({ upload: { id: 'up1', kind: 'multipart' } });
    routes[`POST /responses/${encodeURIComponent(RID)}/uploads/up1/parts`] = () => ({ parts: [{ partNumber: 2, url: 'https://s3.example/part2' }] });
    routes[`GET /responses/${encodeURIComponent(RID)}/uploads/up1/parts`] = () => ({ parts: [{ partNumber: 1, etag: '"a"', bytes: PART_BYTES }] });
    routes[`POST /responses/${encodeURIComponent(RID)}/uploads/up1/complete`] = () => ({ file: file() });
    routes[`DELETE /responses/${encodeURIComponent(RID)}/uploads/up1`] = () => ({ aborted: true });
    const { cb, done } = mk();
    expect(cb.shouldUseMultipart(f)).toBe(true);
    expect(cb.shouldUseMultipart({ ...f, size: 1024 })).toBe(false);
    expect(cb.getChunkSize()).toBe(PART_BYTES);
    expect(await cb.createMultipartUpload(f)).toEqual({ uploadId: 'up1', key: 'up1' });
    expect(calls[0].body).toEqual({ category: 'science', group: 'M 57/R', name: 'big.fits', bytes: f.size });
    const signed = await cb.signPart(f, { uploadId: 'up1', partNumber: 2 });
    expect(signed).toEqual({ method: 'PUT', url: 'https://s3.example/part2', headers: {} });
    expect(calls[1].body).toEqual({ partNumbers: [2] });
    expect(await cb.listParts(f, { uploadId: 'up1' })).toEqual([{ PartNumber: 1, ETag: '"a"', Size: PART_BYTES }]);
    await cb.completeMultipartUpload(f, { uploadId: 'up1', parts: [{ PartNumber: 1, ETag: '"a"' }, { PartNumber: 2, ETag: '"b"' }] });
    expect(calls.find((c) => c.path.endsWith('/complete'))?.body).toEqual({ parts: [{ partNumber: 1, etag: '"a"' }, { partNumber: 2, etag: '"b"' }] });
    expect(done).toHaveLength(1);
    await cb.abortMultipartUpload(f, { uploadId: 'up1' });
    expect(calls.at(-1)?.method).toBe('DELETE');
  });

  test('a single PUT uses the presigned URL, with no Content-Length header of our own', async () => {
    routes[`POST /responses/${encodeURIComponent(RID)}/uploads`] = () => ({ upload: { id: 'up2', kind: 'put', url: 'https://s3.example/put' } });
    const { cb, registry } = mk();
    const small = { ...f, size: 1000 };
    expect(await cb.getUploadParameters(small)).toEqual({ method: 'PUT', url: 'https://s3.example/put', headers: {} });
    expect(registry.get('u1')).toMatchObject({ uploadId: 'up2', kind: 'put' });
  });
});

describe('helpers', () => {
  test('group suggestions from header properties', () => {
    expect(groupFor('science', { object: 'M 57', filter: 'R' })).toBe('M 57/R');
    expect(groupFor('science', {})).toBeUndefined();
    expect(groupFor('dark', { exposureS: 300, ccdTempC: -10 })).toBe('300s -10C');
    expect(groupFor('flat', { filter: 'Ha' })).toBe('Ha');
    expect(groupFor('dark-flat', { exposureS: 2 })).toBe('2s');
    expect(groupFor('bias', { exposureS: 0 })).toBeUndefined();
  });
  test('byte sizes use binary units', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
    expect(formatBytes(200 * 1024 ** 3)).toBe('200 GB');
  });
});

describe('accessibility', () => {
  test('the licensed page has no axe violations', async () => {
    current = detail({ status: 'licensed', fileCount: 1 }, [file()]);
    const { container } = renderPage();
    await screen.findByText('Your frames');
    await expectNoAxeViolations(container);
  });
});

describe('Check again (T-125)', () => {
  const zipFile = (extra: Partial<FileView> = {}) =>
    file({ id: 'z1', category: 'archive', group: '', name: 'night.zip', inspection: undefined, uploadedAt: '2020-01-01T00:00:00.000Z', ...extra });

  test('a file whose check never finished offers Check again; the result replaces it', async () => {
    current = detail({ status: 'licensed', mode: 'zip', fileCount: 1, bytes: 2048 }, [zipFile()], { submit: { ok: false, reasons: ['"night.zip" is still being checked.'] } });
    routes[`POST /responses/${RID}/files/z1/inspect`] = () => {
      const checked = zipFile({ inspection: { status: 'ok', format: 'zip', zip: { entries: 3, compressedBytes: 90, uncompressedBytes: 900, flags: [], flagged: [] } } as FileView['inspection'] });
      current = detail({ status: 'licensed', mode: 'zip', fileCount: 1, bytes: 2048 }, [checked]);
      return { file: checked };
    };
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Check didn’t finish');
    expect(screen.getByText(/1 file couldn’t be checked\. Use Check again/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Check night.zip again' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Check night.zip again' })).toBeNull());
    expect(calls.some((c) => c.method === 'POST' && c.path === `/responses/${RID}/files/z1/inspect`)).toBe(true);
    expect(screen.getByText('No warnings: every file matches what you said it is.')).toBeTruthy();
  });

  test('a file that could not be read offers it too; files still being checked or read do not', async () => {
    current = detail({ status: 'licensed', mode: 'frames', fileCount: 3, bytes: 6144 }, [
      file({ id: 'a', name: 'bad.fits', inspection: { status: 'error', format: 'fits', code: 'corrupt', message: 'Not FITS.' } as FileView['inspection'] }),
      file({ id: 'b', name: 'new.fits', inspection: undefined, uploadedAt: new Date().toISOString() }),
      file({ id: 'c', name: 'good.fits' }),
    ]);
    renderPage();
    await screen.findByText('Couldn’t be read');
    expect(screen.getByRole('button', { name: 'Check bad.fits again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check new.fits again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check good.fits again' })).toBeNull();
    expect(screen.getByText(/1 file is still being checked/)).toBeTruthy();
  });

  test('a refusal (rate limit) is shown', async () => {
    current = detail({ status: 'licensed', mode: 'zip', fileCount: 1, bytes: 2048 }, [zipFile()]);
    routes[`POST /responses/${RID}/files/z1/inspect`] = () => { throw new ApiError(429, 'rate_limited', 'This file was checked a moment ago. Wait a minute and try again.'); };
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Check night.zip again' }));
    await screen.findByText(/checked a moment ago/);
  });
});
