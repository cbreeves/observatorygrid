// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiError } from '../auth/api';
import { visibleItems } from '../features/nav';
import { computeCapabilities, type Item, type Site, type Train } from '../../../shared/equipment';
import type { EquipmentData } from '../equipment/types';
import userEvent from '@testing-library/user-event';
import { expectNoAxeViolations, expectTabOrder, nameOf } from '../test/helpers';
import { pairSummary } from './CommitDialog';
import { fixLink, safeReturn } from './format';
import type { CommittedRow, DetailResult, PairView, SearchRow } from './types';

type Call = { path: string; method: string; body?: unknown };
let calls: Call[];
let routes: Record<string, (init: { method?: string; body?: unknown }) => unknown>;

// One stable `call`, as the real context provides (pages reload when it changes).
const call = async (path: string, init: { method?: string; body?: unknown } = {}) => {
  calls.push({ path, method: init.method ?? 'GET', body: init.body });
  const key = Object.keys(routes).find((k) => path.split('?')[0] === k);
  if (!key) throw new Error(`unexpected call ${path}`);
  return routes[key](init);
};
const auth = { status: 'signedIn', call };
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));

import CommitmentsPage from './CommitmentsPage';
import RequestDetailPage from './RequestDetailPage';
import RequestsPage from './RequestsPage';

const ITEMS: Item[] = [
  { id: 'm1', kind: 'mount', name: 'EQ mount', brand: 'Acme', mountType: 'geq', payloadKg: 20 },
  { id: 'o1', kind: 'optics', name: 'Refractor', brand: 'Optix', model: 'R80', hwRevision: '2', design: 'refractor', apertureMm: 80, focalLengthMm: 400 },
  { id: 'c1', kind: 'camera', name: 'Mono cam', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 4144, heightPx: 2822, peakQePct: 80, readNoiseE: 1.5 },
];
const SITE: Site = { id: 's1', name: 'Back garden', location: { latitude: 51.5, longitude: -0.12 }, permanent: true, timeZone: 'Europe/London' };
const TRAIN: Train = { id: 't1', name: 'Wide field', mountId: 'm1', opticsId: 'o1', cameraId: 'c1', siteId: 's1' };
const EQUIPMENT: EquipmentData = {
  items: ITEMS, sites: [SITE], trains: [{ ...TRAIN, summary: computeCapabilities(TRAIN, ITEMS, SITE) }], profile: {},
  limits: { items: 200, trains: 50, sites: 10 },
};

const time = { mode: 'windows' as const, windows: [{ startUtc: '2027-03-01T20:00:00.000Z', endUtc: '2027-03-01T23:00:00.000Z' }] };
const row = (id: string, outcome: SearchRow['outcome'], extra: Partial<SearchRow> = {}): SearchRow => ({
  id, title: `Request ${id}`, scienceCase: 'exoplanet-transit', summary: 's', priority: 'normal', time, outcome,
  matchingPairs: outcome === 'match' ? [{ trainId: 't1', siteId: 's1' }] : [], best: null,
  researcher: outcome === 'match' ? 'Dr Ada Researcher' : 'a verified researcher', commitment: null, ...extra,
});

const pair = (outcome: PairView['outcome'], results: PairView['results']): PairView => ({ trainId: 't1', siteId: 's1', outcome, results });
const detailOf = (outcome: DetailResult['outcome'], pairs: PairView[], extra: Partial<DetailResult> = {}): DetailResult => ({
  request: {
    id: 'r1', title: 'Transit of a planet', scienceCase: 'exoplanet-transit', summary: 'Measure the transit.', credit: { kind: 'acknowledgement' },
    delivery: { externalReport: { kind: 'exoclock' }, formatNotes: 'Calibrated FITS' }, observersWanted: 5, priority: 'high',
    targets: [{ name: 'WASP-12', raDeg: 1, decDeg: 2 }], time, constraints: { darkness: 'astronomical' }, requirements: [],
  },
  outcome, pairs, best: null, researcher: outcome === 'match' ? 'Dr Ada Researcher' : 'a verified researcher', commitment: null, ...extra,
});

const renderDetail = async () => {
  render(
    <MemoryRouter initialEntries={['/requests/r1']}>
      <Routes><Route path="/requests/:id" element={<RequestDetailPage />} /></Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
};

beforeEach(() => {
  calls = [];
  routes = { '/equipment': () => EQUIPMENT };
});
afterEach(cleanup);

describe('navigation', () => {
  const ids = (permissions: string[], features: string[]) =>
    visibleItems('left', { signedIn: true, ready: true, permissions, features }).map((n) => n.id);
  test('both items need the requests flag and the observer permission', () => {
    expect(ids(['observer'], ['requests'])).toEqual(expect.arrayContaining(['find-requests', 'my-commitments']));
    expect(ids(['observer'], [])).not.toContain('find-requests');
    expect(ids([], ['requests'])).not.toContain('my-commitments');
  });
});

describe('fix links', () => {
  test('each kind of fix opens the exact place in /equipment and returns to the request', () => {
    expect(fixLink({ kind: 'item', itemId: 'c1', field: 'timing' }, '/requests/r1')).toBe('/equipment?edit=item&id=c1&field=timing&return=%2Frequests%2Fr1');
    expect(fixLink({ kind: 'site', siteId: 's1', field: 'bortle' }, '/requests/r1')).toContain('edit=site&id=s1&field=bortle');
    expect(fixLink({ kind: 'profile', field: 'aavsoCode' }, '/requests/r1')).toContain('edit=profile&field=aavsoCode');
    expect(fixLink({ kind: 'add', itemKind: 'guider' as never }, '/requests/r1')).toContain('edit=add&kind=guider');
  });
  test('only request pages are accepted as a return path', () => {
    expect(safeReturn('/requests/r1')).toBe('/requests/r1');
    expect(safeReturn('https://evil.example/')).toBeNull();
    expect(safeReturn('//evil.example')).toBeNull();
  });
});

describe('Find requests', () => {
  test('groups by outcome in the given (ranked) order, with the researcher only when matched', async () => {
    routes['/requests/search'] = () => ({
      pairs: 1,
      requests: [row('a', 'match'), row('b', 'match'), row('c', 'match-if'), row('d', 'no')],
    });
    render(<MemoryRouter><RequestsPage /></MemoryRouter>);
    await screen.findByText('Request a');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.firstChild?.textContent?.trim());
    expect(headings).toEqual(['Matches', 'Matches if you add or confirm…', 'Not possible']);
    const links = screen.getAllByRole('link').map((l) => l.textContent).filter((t) => t?.startsWith('Request'));
    expect(links).toEqual(['Request a', 'Request b', 'Request c', 'Request d']);
    const matches = within(screen.getByRole('region', { name: 'Matches' }));
    expect(matches.getAllByText(/Researcher: Dr Ada Researcher/)).toHaveLength(2);
    expect(matches.getAllByText(/Matching trains: Wide field/)).toHaveLength(2);
    expect(screen.queryAllByText(/Researcher:/)).toHaveLength(2);
    expect(screen.getAllByText(/UTC\)/).length).toBeGreaterThan(0);
  });

  test('filters are sent to the API', async () => {
    routes['/requests/search'] = () => ({ pairs: 1, requests: [] });
    render(<MemoryRouter><RequestsPage /></MemoryRouter>);
    await waitFor(() => expect(calls.some((c) => c.path === '/requests/search')).toBe(true));
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'match' } });
    await waitFor(() => expect(calls.some((c) => c.path === '/requests/search?outcome=match')).toBe(true));
  });
});

describe('request detail', () => {
  const unknownPair = pair('match-if', [
    { key: 'visibility', strength: 'hard', outcome: 'pass', reason: 'Visible.' },
    { key: 'timing', strength: 'hard', outcome: 'unknown', reason: "Your camera's timing isn't recorded: add it.", fix: { kind: 'item', itemId: 'c1', field: 'timing' } },
    { key: 'skyQuality', strength: 'hard', outcome: 'fail', reason: 'Too bright.' },
  ]);

  test('the checklist shows icons, reasons and a fix link to the exact item; no researcher popup unless matched', async () => {
    routes['/requests/r1'] = () => detailOf('match-if', [unknownPair]);
    await renderDetail();
    expect(screen.getByText(/Observation License/)).toBeTruthy();
    expect(screen.getByText(/Calibrated FITS/)).toBeTruthy();
    const checklist = within(screen.getByRole('region', { name: 'Checklist' }));
    expect(checklist.getByRole('img', { name: 'Unknown' })).toBeTruthy();
    expect(checklist.getByRole('img', { name: 'Passes' })).toBeTruthy();
    expect(checklist.getByRole('img', { name: 'Fails' })).toBeTruthy();
    const fix = checklist.getByRole('link', { name: 'Fix this' });
    expect(fix.getAttribute('href')).toBe('/equipment?edit=item&id=c1&field=timing&return=%2Frequests%2Fr1');
    expect(screen.queryByRole('button', { name: 'About the researcher' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Commit' })).toBeNull();
    expect(screen.getByText('a verified researcher')).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/researcher'))).toBe(false);
  });

  test('a matched observer opens the researcher popup', async () => {
    routes['/requests/r1'] = () => detailOf('match', [pair('match', [{ key: 'visibility', strength: 'hard', outcome: 'pass', reason: 'Visible.' }])]);
    routes['/requests/r1/researcher'] = () => ({ researcher: { displayName: 'Dr Ada Researcher', institution: 'Uni', country: 'GB', links: [], researchAreas: [], observationKinds: [], nearTermGoals: 'Transits', longTermGoals: 'More' } });
    await renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'About the researcher' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Transits');
    expect(within(dialog).getByRole('heading', { name: 'Dr Ada Researcher' })).toBeTruthy();
  });

  test('the commit dialog shows what is shared, the credit policy and that no data is licensed', async () => {
    routes['/requests/r1'] = () => detailOf('match', [pair('match', [{ key: 'visibility', strength: 'hard', outcome: 'pass', reason: 'Visible.' }])]);
    routes['/requests/r1/commitments'] = (init) => ({ commitment: { requestId: 'r1', trainId: 't1', siteId: 's1', displayName: 'Me', summary: EQUIPMENT.trains[0].summary, location: { lat: 52, lon: 0 }, status: 'committed', committedAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', responses: 0, ...(init.body as object) } });
    await renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/What the researcher will see/)).toBeTruthy();
    expect(dialog.getByText(/Your display name/)).toBeTruthy();
    expect(dialog.getByText('Image scale')).toBeTruthy();
    expect(dialog.getByText('52°, -0°'.replace('-0', '0'))).toBeTruthy();
    expect(dialog.getByText(/never shared/)).toBeTruthy();
    expect(dialog.getByText(/an acknowledgement/)).toBeTruthy();
    expect(dialog.getByText(/Committing licenses no data/)).toBeTruthy();
    await expectNoAxeViolations(document.body);
    fireEvent.click(dialog.getByRole('button', { name: 'Commit' }));
    await waitFor(() => expect(screen.getByText(/You committed with Wide field at Back garden/)).toBeTruthy());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ trainId: 't1', siteId: 's1' });
  });

  test('the commit dialog previews the summary for the chosen train and site, as the API stores it (T-132)', async () => {
    // A second, dark site: the limiting magnitude depends on the site's sky, so the train's own-site summary (as
    // /equipment computes it) differs from the one the API stores for this pair.
    const DARK: Site = { id: 's2', name: 'Dark site', location: { latitude: 40.2, longitude: -3.7 }, permanent: true, timeZone: 'Europe/Madrid', sqm: 21.7, seeingArcsec: 2 };
    const equipment: EquipmentData = { ...EQUIPMENT, sites: [SITE, DARK] };
    routes['/equipment'] = () => equipment;
    const stored = computeCapabilities(TRAIN, ITEMS, DARK); // what request-observers.ts checkedPair stores
    expect(stored).not.toEqual(EQUIPMENT.trains[0].summary);
    expect(pairSummary(equipment, 't1', 's2')).toEqual(stored);
    expect(pairSummary(equipment, 't1', 's1')).toEqual(computeCapabilities(TRAIN, ITEMS, SITE));
    expect(pairSummary(equipment, 't1', 'nope')).toBeUndefined();

    routes['/requests/r1'] = () => detailOf('match', [pair('match', []), { ...pair('match', []), siteId: 's2' }]);
    await renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByText('Limiting magnitude')).toBeNull(); // the garden: no sky reading, so unknown
    fireEvent.change(dialog.getByLabelText(/^Site/), { target: { value: 's2' } });
    expect(dialog.getByText('Limiting magnitude')).toBeTruthy();
    const mag = stored.limitingMagnitude.value;
    expect(typeof mag).toBe('number');
    expect(dialog.getByText(`about ${(mag as number).toFixed(1)}`)).toBeTruthy();
    expect(dialog.getByText('40°, -4°')).toBeTruthy();
  });

  test('a refused commit shows the reasons', async () => {
    routes['/requests/r1'] = () => detailOf('match', [pair('match', [{ key: 'visibility', strength: 'hard', outcome: 'pass', reason: 'Visible.' }])]);
    routes['/requests/r1/commitments'] = () => {
      throw new ApiError(409, 'not_matching', 'This train and site do not meet the request.', false, {
        reasons: [{ key: 'timing', strength: 'hard', outcome: 'fail', reason: 'Needs GPS timing.' }],
      });
    };
    await renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Commit' }));
    expect(await screen.findByText('This train and site do not meet the request.')).toBeTruthy();
    expect(screen.getByText('Needs GPS timing.')).toBeTruthy();
  });

  test('withdraw asks first, then withdraws', async () => {
    const mine = { requestId: 'r1', trainId: 't1', siteId: 's1', displayName: 'Me', summary: EQUIPMENT.trains[0].summary, location: { lat: 52, lon: 0 }, status: 'committed' as const, committedAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', responses: 0 };
    routes['/requests/r1'] = () => detailOf('match', [pair('match', [])], { commitment: mine });
    routes['/requests/r1/commitments/withdraw'] = () => ({ commitment: { ...mine, status: 'withdrawn' } });
    await renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm withdraw' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Commit' })).toBeTruthy());
  });
});

describe('My commitments', () => {
  test('lists status and what to re-check, with no delivery action', async () => {
    const base = { trainId: 't1', siteId: 's1', displayName: 'Me', summary: EQUIPMENT.trains[0].summary, location: { lat: 52, lon: 0 }, committedAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-02T00:00:00Z', responses: 0 };
    const rows: CommittedRow[] = [
      { ...base, requestId: 'a', status: 'committed', request: { id: 'a', title: 'Alpha', scienceCase: 'occultation', status: 'published', changedAt: null } },
      { ...base, requestId: 'b', status: 'needs-recheck', recheckSince: '2027-01-03T00:00:00Z', request: { id: 'b', title: 'Beta', scienceCase: 'astrometry', status: 'published', changedAt: '2027-01-03T00:00:00Z' } },
    ];
    routes['/requests/committed'] = () => ({ commitments: rows });
    render(<MemoryRouter><CommitmentsPage /></MemoryRouter>);
    await screen.findByText('Alpha');
    expect(screen.getByText('Committed')).toBeTruthy();
    expect(screen.getByText('Needs a re-check')).toBeTruthy();
    expect(screen.getByText(/The researcher changed this request/)).toBeTruthy();
    expect(screen.queryByText(/deliver/i)).toBeNull();
  });

  test('a re-check lists what changed, with old and new values (T-132)', async () => {
    const base = { trainId: 't1', siteId: 's1', displayName: 'Me', summary: EQUIPMENT.trains[0].summary, location: { lat: 52, lon: 0 }, committedAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-02T00:00:00Z', responses: 0 };
    const rows: CommittedRow[] = [{
      ...base, requestId: 'b', status: 'needs-recheck', recheckSince: '2027-01-03T00:00:00Z',
      request: { id: 'b', title: 'Beta', scienceCase: 'astrometry', status: 'published', changedAt: '2027-01-03T00:00:00Z' },
      recheckChanges: [
        { field: 'targets', key: 'WASP-12', change: 'changed', before: { name: 'WASP-12', raDeg: 1, decDeg: 2 }, after: { name: 'WASP-12', raDeg: 1, decDeg: 3 } },
        { field: 'targets', key: 'HAT-P-7', change: 'added', after: { name: 'HAT-P-7', raDeg: 1, decDeg: 2 } },
        { field: 'time', change: 'changed' },
        { field: 'constraints', key: 'darkness', change: 'changed', before: 'nautical', after: 'astronomical' },
        { field: 'constraints', key: 'minAltitudeDeg', change: 'removed', before: 30 },
        { field: 'location', key: 'path', change: 'added' },
        { field: 'requirements', key: 'apertureMin', change: 'changed', before: { value: { mm: 200 }, strength: 'hard' }, after: { value: { mm: 250 }, strength: 'hard' } },
        { field: 'requirements', key: 'mono', change: 'added', after: { value: true, strength: 'preferred' } },
      ],
    }];
    routes['/requests/committed'] = () => ({ commitments: rows });
    render(<MemoryRouter><CommitmentsPage /></MemoryRouter>);
    const list = within(await screen.findByRole('list', { name: 'What changed in Beta' }));
    expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Target “WASP-12”: position changed',
      'Target “HAT-P-7” added',
      'Time changed',
      'Darkness: Nautical twilight or darker → Astronomical night',
      'Minimum altitude removed (was 30°)',
      'Occultation path added',
      'Requirement “Aperture”: at least 200 mm (hard) → at least 250 mm (hard)',
      'Requirement “Monochrome camera” added: preferred',
    ]);
    expect(screen.getByRole('link', { name: 'Re-check your commitment' }).getAttribute('href')).toBe('/requests/b');
  });
});

describe('keyboard order and accessibility', () => {
  const passPair = pair('match', [{ key: 'visibility', strength: 'hard', outcome: 'pass', reason: 'Visible.' }]);

  test('Find requests: toolbar first, then each request', async () => {
    routes['/requests/search'] = () => ({ pairs: 1, requests: [row('a', 'match'), row('d', 'no')] });
    const { container } = render(<MemoryRouter><RequestsPage /></MemoryRouter>);
    await screen.findByText('Request a');
    await expectTabOrder(container, [
      'My commitments', /^Science case/, /^Outcome/, /^Imaging train/, 'Search',
      'ⓘAbout Matches', 'Request a', 'ⓘAbout Not possible', 'Request d',
    ]);
    await expectNoAxeViolations(container);
  });

  test('request detail and checklist: summary links, commitment, then the checklist with its fixes', async () => {
    routes['/requests/r1'] = () => detailOf('match-if', [pair('match-if', [
      { key: 'visibility', strength: 'hard', outcome: 'pass', reason: 'Visible.' },
      { key: 'timing', strength: 'preferred', outcome: 'unknown', reason: 'Not recorded.', fix: { kind: 'item', itemId: 'c1', field: 'timing' } },
    ])]);
    await renderDetail();
    const main = document.body;
    await expectTabOrder(main, [
      'All requests', 'ⓘAbout Windows', 'ⓘAbout Commitment', 'ⓘAbout Train and site pair',
      'ⓘAbout Visible', 'ⓘAbout Timing', 'ⓘAbout Hard or preferred', 'Fix this',
    ]);
    await expectNoAxeViolations(main);
  });

  test('commit dialog: focus starts on the first field, then follows reading order to the buttons', async () => {
    routes['/requests/r1'] = () => detailOf('match', [passPair]);
    await renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
    const dialog = await screen.findByRole('dialog');
    // Focus starts on the first field; Tab then follows reading order and stays inside the dialog.
    const user = userEvent.setup();
    const seen = [nameOf(document.activeElement as Element)];
    for (let i = 0; i < 5; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
      seen.push(nameOf(document.activeElement as Element));
    }
    expect(seen[0]).toMatch(/^Imaging train/);
    expect(seen[1]).toMatch(/^Site/);
    expect(seen.slice(2)).toEqual(['ⓘAbout What is shared', 'ⓘAbout Location to about 1°', 'Cancel', 'Commit']);
    await expectNoAxeViolations(dialog);
  });

  test('My commitments: the links in order, with the re-check tip', async () => {
    const base = { trainId: 't1', siteId: 's1', displayName: 'Me', summary: EQUIPMENT.trains[0].summary, location: { lat: 52, lon: 0 }, committedAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-02T00:00:00Z', responses: 0 };
    routes['/requests/committed'] = () => ({ commitments: [
      { ...base, requestId: 'b', status: 'needs-recheck', recheckSince: '2027-01-03T00:00:00Z', request: { id: 'b', title: 'Beta', scienceCase: 'astrometry', status: 'published', changedAt: '2027-01-03T00:00:00Z' } },
    ] });
    const { container } = render(<MemoryRouter><CommitmentsPage /></MemoryRouter>);
    await screen.findByText('Beta');
    await expectTabOrder(container, ['Find requests', 'Beta', 'ⓘAbout Needs a re-check', 'See what changed and re-check']);
    await expectNoAxeViolations(container);
  });
});
