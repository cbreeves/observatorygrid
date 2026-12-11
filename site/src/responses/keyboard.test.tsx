// SPDX-License-Identifier: Apache-2.0
// Keyboard order and accessibility of the response screens (docs/design/help.md §5), observer and researcher: the new
// response dialog, the license step, both uploaders, review, a submitted response, and the researcher's two pages.
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { OBSERVATION_LICENSE } from '../../../shared/legal/observationLicense';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import type { FileView, ResponseDetail, ResponseView } from './types';

let handler: (path: string, init: { method?: string }) => unknown;
const stableCall = async (path: string, init: { method?: string } = {}) => handler(path.split('?')[0], init);
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call: stableCall, features: ['responses'], permissions: ['observer'], ready: true }) }));

import MyResponsesPage from './MyResponsesPage';
import NewResponseDialog from './NewResponseDialog';
import RequestResponsesPage from './RequestResponsesPage';
import ResearcherResponsePage from './ResearcherResponsePage';
import ResponsePage from './ResponsePage';

const RID = 'req1.resp1';
const base = {
  id: RID, requestId: 'req1', observerName: 'Ada Lovelace', night: { kind: 'date', date: '2027-03-01' }, trainSummary: '80 mm f/5 refractor',
  siteRegion: { lat: 52, lon: -1 }, mode: 'frames', status: 'draft', bytes: 0, fileCount: 0,
  createdAt: '2027-03-01T10:00:00.000Z', updatedAt: '2027-03-01T10:00:00.000Z',
} as ResponseView;
const FILE: FileView = {
  id: 'f1', category: 'science', group: 'M 57/R', name: 'light1.fits', bytes: 2048, uploadedAt: '2027-03-01T11:00:00.000Z',
  inspection: { status: 'ok', format: 'fits', properties: {}, hasLocation: false, hasObserver: false }, warnings: [],
};
const license = { version: OBSERVATION_LICENSE.version, acceptedAt: '2027-03-01T10:05:00.000Z', grantees: { researcherName: 'Dr Ada Researcher', institution: 'Example University' } };
const detail = (response: Partial<ResponseView>, files: FileView[] = []): ResponseDetail => ({
  response: { ...base, ...response }, files, uploads: [], submit: { ok: files.length > 0, reasons: files.length ? [] : ['Upload at least one file.'] },
  request: { id: 'req1', title: 'Transit of a planet', status: 'published' },
} as ResponseDetail);
const REQUEST = {
  id: 'req1', title: 'Transit of a planet', credit: { kind: 'acknowledgement' },
  time: { mode: 'campaign', startDate: '2027-03-01', endDate: '2027-03-10', cadence: { kind: 'nightly' }, minNights: 1 },
};

let current: ResponseDetail;
beforeEach(() => {
  current = detail({});
  handler = (path) => {
    if (path === `/responses/${RID}`) return current;
    if (path === '/requests/req1') return { request: REQUEST, researcher: 'Dr Ada Researcher' };
    if (path === '/responses/mine') return { responses: [{ ...base, request: { id: 'req1', title: 'Transit of a planet' } }, { ...base, id: 'req1.r2', status: 'submitted', fileCount: 3, bytes: 4096, submittedAt: '2027-03-02T10:00:00.000Z', request: { id: 'req2', title: 'A comet' } }] };
    if (path === `/requests/req1/responses`) return { responses: [{ ...base, status: 'submitted', fileCount: 1, bytes: 2048 }] };
    if (path.endsWith('/comments')) return { comments: [] };
    throw new Error(`unexpected ${path}`);
  };
});
afterEach(cleanup);

const mount = (path: string, ui: React.ReactElement, route: string) =>
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={ui} /></Routes></MemoryRouter>).container;
const observer = () => mount(`/responses/${RID}`, <ResponsePage />, '/responses/:id');

describe('observer screens', () => {
  test('My responses: the header link, then each response in order', async () => {
    const c = mount('/responses', <MyResponsesPage />, '/responses');
    await screen.findByText('A comet');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, ['My commitments', 'Transit of a planet', 'A comet']);
  });

  test('New response dialog: window or night, then how you upload, then the buttons', async () => {
    const c = mount('/', <NewResponseDialog requestId="req1" title="Transit of a planet" onClose={() => undefined} />, '/');
    await screen.findByLabelText('Night');
    await userEvent.setup().type(screen.getByLabelText('Night'), '2027-03-02');
    await expectNoAxeViolations(document.body);
    // The dialog traps focus, so Tab visits the date, the upload mode (its checked radio), then the buttons.
    await expectTabOrder(document.body, [/About Night/, 'Night', /About How you upload/, /^Organized frames/, 'Cancel', 'Start response']);
    void c;
  });

  test('license step: the text, the tick box, then Accept', async () => {
    const c = observer();
    await screen.findByRole('heading', { name: 'Observation License' });
    await screen.findByText(/Dr Ada Researcher/);
    await expectNoAxeViolations(c);
    await expectTabOrder(c, ['My responses', /About File headers/, 'Observation License text', /About Observation License/, /^I have read the Observation License/, 'Delete response…']);
  });

  test('organized frames: mode, each section in order, note, review', async () => {
    current = detail({ status: 'licensed', license, fileCount: 1, bytes: 2048 }, [FILE]);
    const c = observer();
    await screen.findByText('Your frames');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, ['My responses', /^Organized frames/, /About Light/, /About Group/, 'Group', 'Add files…', 'Delete light1.fits', /About Bias/, /About Group/, 'Group', 'These are master frames', /About Master frames/, 'Add files…', /About Dark frame/, /About Group/, 'Group', 'These are master frames', /About Master frames/, 'Add files…', /About Flat/, /About Group/, 'Group', 'These are master frames', /About Master frames/, 'Add files…', /About Dark-flat/, /About Group/, 'Group', 'These are master frames', /About Master frames/, 'Add files…', /About Group/, 'Group', 'Add files…', 'Note for the researcher', 'Add a link', 'Save note and links', /About Quota/, 'Submit response…', 'Delete response…']);
  });

  test('one zip: mode, the file chooser, note, review', async () => {
    current = detail({ status: 'licensed', license, mode: 'zip' });
    const c = observer();
    await screen.findByText('Your zip file');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, ['My responses', /^One zip file/, /About Multipart/, 'Zip file', 'Note for the researcher', 'Add a link', 'Save note and links', /About Quota/, 'Delete response…']);
  });

  test('a submitted response: details, then comments', async () => {
    current = detail({ status: 'submitted', license, fileCount: 1, bytes: 2048, submittedAt: '2027-03-02T10:00:00.000Z' }, [FILE]);
    const c = observer();
    await screen.findByText('Your submission');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, ['My responses', 'Your comment']);
  });
});

describe('researcher screens', () => {
  test('the list of responses: back link, then Open per row', async () => {
    const c = mount('/requests/req1/responses', <RequestResponsesPage />, '/requests/:id/responses');
    await screen.findByText('Ada Lovelace');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, ['← My requests', /^Open the response of Ada Lovelace/]);
  });

  test('a response: back link, Mark received, then comments', async () => {
    current = detail({ status: 'submitted', license, fileCount: 1, bytes: 2048 }, [FILE]);
    const c = mount(`/responses/${RID}`, <ResearcherResponsePage />, '/responses/:id');
    await screen.findByText('License record');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [/^← All responses to/, 'Mark received', /About Mark received/, /^Read the Observation License/, 'Add a comment']);
  });
});
