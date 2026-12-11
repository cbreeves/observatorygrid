// SPDX-License-Identifier: Apache-2.0
// Keyboard order and accessibility of the researcher's request screens (docs/design/help.md §5): My requests, each
// step of the wizard, and the commitments view.
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { expect } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { FILTER_KINDS } from '../../../shared/equipment';
import { TEMPLATES } from '../../../shared/requests';
import { computeCapabilities, type Item, type Site, type Train } from '../../../shared/equipment';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import type { OwnerRequest, SharedCommitment } from './view';

let handler: (path: string) => unknown;
const stableCall = async (path: string) => handler(path);
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call: stableCall }) }));

import MyRequestsPage from './MyRequestsPage';
import RequestCommitmentsPage from './RequestCommitmentsPage';
import RequestWizard from './RequestWizard';

const STORED: OwnerRequest = {
  id: 'r1', commitments: 0, status: 'published', version: 3, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', publishedAt: '2026-12-02T00:00:00.000Z',
  title: 'WASP-12b transit', scienceCase: 'exoplanet-transit', summary: 'Time the transit.', credit: { kind: 'acknowledgement' }, delivery: {},
  observersWanted: 5, priority: 'normal',
  targets: [{ name: 'WASP-12', raDeg: 97.6, decDeg: 29.67 }],
  time: { mode: 'windows', windows: [{ startUtc: '2027-03-04T21:00:00.000Z', endUtc: '2027-03-05T01:00:00.000Z' }] },
  constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
  requirements: TEMPLATES['exoplanet-transit'].requirements,
};

const mount = (path: string, ui: ReactElement, route: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path={route} element={ui} /></Routes>
    </MemoryRouter>,
  ).container;

beforeEach(() => {
  handler = () => ({});
});
afterEach(cleanup);

describe('My requests', () => {
  test('actions follow their row, after the New request button', async () => {
    handler = (p) => (p === '/requests/mine'
      ? { active: 2, limits: { active: 20 }, requests: [{ ...STORED, id: 'd', status: 'draft', title: 'A draft' }, { ...STORED, id: 'p', title: 'A published one' }] }
      : { commitments: [] });
    const c = mount('/requests/mine', <MyRequestsPage />, '/requests/mine');
    await screen.findByText('A draft');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [
      'New request',
      'Edit A draft', 'Publish A draft', 'Cancel A draft', 'Delete A draft',
      'Edit A published one', 'Close A published one', 'Cancel A published one', 'Commitments to A published one',
    ]);
  });
});

describe('request wizard', () => {
  const open = (n: number) => {
    const c = mount('/requests/new', <RequestWizard />, '/requests/new');
    if (n > 0) fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${n + 1}\\. `) }));
    return c;
  };
  // Editing a stored request gives valid steps. Moving to a step puts focus on its heading, so Tab starts at the
  // step's first control; the step buttons come before the heading, in reading order.
  const edit = async (n: number) => {
    handler = () => ({ request: STORED });
    const c = mount('/requests/r1/edit', <RequestWizard />, '/requests/:id/edit');
    await screen.findByRole('heading', { name: 'Basics' });
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${n + 1}\\. `) }));
    return c;
  };
  // Tab starts at the top of the page: the six step buttons, then the step's own controls.
  const STEPS = ['1. Science case', '2. Basics', '3. Targets', '4. Time', '5. Requirements', '6. Review'];
  const NAV = ['Back', 'Next', 'Cancel'];
  const FILTERS = ['Clear / none', ...FILTER_KINDS];
  const hardOrPreferred = (strength: string) => [/About Hard or preferred$/, strength];

  test('science case: one tab stop for the case group, then Next', async () => {
    const c = open(0);
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [...STEPS, /^Exoplanet transit/, 'Next', 'Cancel']);
  });

  test('basics: each tip follows its label, and fields keep reading order', async () => {
    const c = await edit(1);
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [
      ...STEPS, /About Title$/, 'Title', /About Summary$/, 'Summary', 'Program', 'Program link', /About Credit$/, 'Credit', 'Credit details',
      /About External report$/, 'External report to', 'Format notes', /About Report by$/, 'Report by', /About Observers wanted$/, 'Observers wanted',
      /About Priority$/, 'Priority', ...NAV,
    ]);
  });

  test('targets', async () => {
    const c = await edit(2);
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [
      ...STEPS, 'Edit target 1', 'Add target', 'Name', /About Coordinates$/, 'Right ascension', 'Declination', 'Brightest magnitude', 'Faintest magnitude',
      'Magnitude band', 'Motion', 'Notes', 'Links', ...NAV,
    ]);
  });

  test('time: windows', async () => {
    const c = await edit(3);
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [
      ...STEPS, /About Time mode$/, 'Time mode', /About Window$/, 'Window 1 start', 'Window 1 end', 'Add window', /About Continuous coverage$/, 'Continuous coverage',
      /About Minimum altitude$/, 'Minimum altitude', /About Airmass$/, 'Maximum airmass', /About Darkness$/, 'Darkness',
      /About Moon constraints$/, 'Moon separation', /About Moon constraints$/, 'Moon illumination', ...NAV,
    ]);
  });

  test('requirements: each requirement is a group with its fields, its strength and its Remove button', async () => {
    const c = await edit(4);
    await expectNoAxeViolations(c);
    const reqs = TEMPLATES['exoplanet-transit'].requirements;
    expect(reqs.length).toBeGreaterThan(2);
    // The first requirement (filters): the match, the kinds, then the strength; the radio group is one tab stop.
    await expectTabOrder(c, [...STEPS, /About Requirement values$/, 'Match', ...FILTERS, ...hardOrPreferred('Preferred'), 'Remove Filters']);
  });

  test('review, with nothing to fix: Edit buttons, then Save changes', async () => {
    const c = await edit(5);
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [...STEPS, 'Edit basics', 'Edit targets', 'Edit time', 'Edit requirements', 'Back', 'Save changes', 'Cancel']);
  });

  test('review, with problems: each problem links to its field', async () => {
    const c = open(5);
    await expectNoAxeViolations(c);
    await expectTabOrder(c, [...STEPS, ...Array(7).fill(/^Go to /), 'Edit basics', 'Edit targets', 'Edit time', 'Edit requirements', 'Back', 'Cancel']);
  });
});

describe('commitments', () => {
  const ITEMS: Item[] = [
    { id: 'm1', kind: 'mount', name: 'EQ mount', mountType: 'geq', payloadKg: 20 },
    { id: 'o1', kind: 'optics', name: 'Refractor', design: 'refractor', apertureMm: 80, focalLengthMm: 400 },
    { id: 'c1', kind: 'camera', name: 'Mono cam', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 4144, heightPx: 2822, peakQePct: 80, readNoiseE: 1.5 },
  ];
  const SITE: Site = { id: 's1', name: 'Back garden', location: { latitude: 51.5, longitude: -0.12 }, permanent: true, bortle: 5, seeingArcsec: 2.5, timeZone: 'Europe/London' };
  const TRAIN: Train = { id: 't1', name: 'Wide field', mountId: 'm1', opticsId: 'o1', cameraId: 'c1', siteId: 's1' };

  test('the back link, then the table (which has nothing to focus)', async () => {
    handler = (p) => (p.endsWith('/commitments')
      ? { observersWanted: 5, commitments: [{
        displayName: 'Ada Lovelace', summary: computeCapabilities(TRAIN, ITEMS, SITE), location: { lat: 52, lon: 0 }, status: 'committed',
        committedAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-03T10:00:00.000Z', responses: 2,
      } satisfies SharedCommitment] }
      : { request: STORED });
    const c = mount('/requests/r1/commitments', <RequestCommitmentsPage />, '/requests/:id/commitments');
    await screen.findByText('Ada Lovelace');
    await expectNoAxeViolations(c);
    await expectTabOrder(c, ['← My requests']);
  });
});
