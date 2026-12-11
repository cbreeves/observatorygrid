// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { ApiError } from '../auth/api';
import { visibleItems } from '../features/nav';
import { SCIENCE_CASES, TEMPLATES, validateRequest, type RequestInput } from '../../../shared/requests';
import { computeCapabilities, type Item, type Site, type Train } from '../../../shared/equipment';
import { expectNoAxeViolations } from '../test/helpers';
import { parseDec, parsePath, parseRa } from './coords';
import { checkForm, newForm, REQ_INFO } from './form';
import type { OwnerRequest, SharedCommitment } from './view';

type Call = { path: string; method: string; body?: Record<string, unknown> };
let calls: Call[];
let handler: (c: Call) => unknown;

// One stable function, as the real AuthContext's memoised `call` is: pages load in effects that depend on it.
const stableCall = async (path: string, init: { method?: string; body?: Record<string, unknown> } = {}) => {
  const c = { path, method: init.method ?? 'GET', body: init.body };
  calls.push(c);
  return handler(c);
};
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ status: 'signedIn', call: stableCall }) }));

import RequestCommitmentsPage from './RequestCommitmentsPage';
import MyRequestsPage from './MyRequestsPage';
import RequestWizard from './RequestWizard';

const STORED: OwnerRequest = {
  commitments: 0,
  id: 'r1', status: 'published', version: 3, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', publishedAt: '2026-12-02T00:00:00.000Z',
  title: 'WASP-12b transit', scienceCase: 'exoplanet-transit', summary: 'Time the transit.', credit: { kind: 'acknowledgement' }, delivery: {},
  observersWanted: 5, priority: 'normal',
  targets: [{ name: 'WASP-12', raDeg: 97.6, decDeg: 29.67 }],
  time: { mode: 'windows', windows: [{ startUtc: '2027-03-04T21:00:00.000Z', endUtc: '2027-03-05T01:00:00.000Z' }] },
  constraints: { minAltitudeDeg: 30, darkness: 'nautical' },
  requirements: TEMPLATES['exoplanet-transit'].requirements,
};

const mount = (path: string, ui = <RequestWizard />, route = '/requests/new') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={route} element={ui} />
        <Route path="/requests/mine" element={<p>MY REQUESTS PAGE</p>} />
      </Routes>
    </MemoryRouter>,
  );
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const step = (n: number) => click(new RegExp(`^${n}\\. `));
const groupTitles = () => [...document.querySelectorAll('.group-title')].map((h) => h.textContent);

beforeEach(() => {
  calls = [];
  handler = () => ({});
});
afterEach(cleanup);

describe('navigation', () => {
  const state = (permissions: string[], features: string[]) => ({ signedIn: true, ready: true, permissions, features });
  test('My requests needs the requests flag and requests:create', () => {
    const ids = (s: ReturnType<typeof state>) => visibleItems('left', s).map((n) => n.id);
    expect(ids(state(['requests:create'], ['requests']))).toContain('requests.mine');
    expect(ids(state(['requests:create'], []))).not.toContain('requests.mine');
    expect(ids(state(['observer'], ['requests']))).not.toContain('requests.mine');
  });
});

describe('coordinates', () => {
  test('right ascension: degrees, or hours when sexagesimal', () => {
    expect(parseRa('150.5')).toBe(150.5);
    expect(parseRa('10h 02m 00s')).toBeCloseTo(150.5, 6);
    expect(parseRa('10:02:00')).toBeCloseTo(150.5, 6);
    expect(parseRa('150d30m')).toBeCloseTo(150.5, 6);
    expect(parseRa('360')).toBeNaN();
    expect(parseRa('-5')).toBeNaN();
    expect(parseRa('10 75 00')).toBeNaN();
    expect(parseRa('abc')).toBeNaN();
  });
  test('declination: degrees or sexagesimal with the sign kept for -0°', () => {
    expect(parseDec('-12.5')).toBe(-12.5);
    expect(parseDec('-12 30 00')).toBe(-12.5);
    expect(parseDec('+12:30:00')).toBe(12.5);
    expect(parseDec('-00 30 00')).toBe(-0.5);
    expect(parseDec('91')).toBeNaN();
    expect(parseDec('12h')).toBeNaN();
  });
  test('path lines', () => {
    expect(parsePath('10.5, 20\n\n-5 ; 170.25\n')).toEqual({ points: [{ lat: 10.5, lon: 20 }, { lat: -5, lon: 170.25 }], badLines: [] });
    expect(parsePath('10, 20\nfoo').badLines).toEqual([2]);
  });
});

describe('requirements step', () => {
  test.each(SCIENCE_CASES)('%s shows its template’s requirements with their defaults', (c) => {
    mount('/requests/new');
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(TEMPLATES[c].label) }));
    step(5);
    const t = TEMPLATES[c];
    expect(groupTitles()).toEqual(['Visibility', ...t.requirements.map((q) => REQ_INFO[q.key].label)]);
    const f = newForm(c);
    f.requirements.forEach((q, i) => {
      const group = document.querySelectorAll('.group')[i + 1] as HTMLElement;
      const hard = within(group).getByRole('radio', { name: 'Hard' }) as HTMLInputElement;
      expect(hard.checked, `${q.key} strength`).toBe(q.strength === 'hard');
      for (const f2 of REQ_INFO[q.key].fields) {
        const want = q.v[f2.k] ?? '';
        const input = group.querySelector<HTMLInputElement | HTMLSelectElement>(`[id$="-value-${f2.k}"]`);
        expect(input?.value, `${q.key}.${f2.k}`).toBe(want);
      }
    });
  });

  test('strength toggles, and is what gets saved', async () => {
    handler = (c) => (c.method === 'POST' && c.path === '/requests' ? { request: { ...STORED, status: 'draft', version: 1 } } : {});
    mount('/requests/new');
    step(5);
    const group = document.querySelectorAll('.group')[1] as HTMLElement; // exoplanet transit: the first requirement is filters (preferred)
    expect((within(group).getByRole('radio', { name: 'Preferred' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(group).getByRole('radio', { name: 'Hard' }));
    expect((within(group).getByRole('radio', { name: 'Hard' }) as HTMLInputElement).checked).toBe(true);
    fillBasics();
    step(3);
    fillTarget();
    step(4);
    fillWindow();
    step(6);
    click('Save draft');
    await waitFor(() => expect(screen.getByText('MY REQUESTS PAGE')).toBeTruthy());
    const body = calls.find((c) => c.method === 'POST' && c.path === '/requests')!.body as unknown as RequestInput;
    expect(body.requirements.find((q) => q.key === 'filters')?.strength).toBe('hard');
    expect(validateRequest(body).ok).toBe(true);
  });

  test('another requirement can be added and removed; availability is preferred only', () => {
    mount('/requests/new');
    fireEvent.click(screen.getByRole('radio', { name: /Custom/ }));
    step(5);
    expect(groupTitles()).toEqual(['Visibility']);
    fireEvent.change(screen.getByLabelText('Other requirement'), { target: { value: 'availability' } });
    click('Add requirement');
    expect(groupTitles()).toEqual(['Visibility', 'Availability']);
    expect((screen.getByRole('radio', { name: 'Hard' }) as HTMLInputElement).disabled).toBe(true);
    click('Remove Availability');
    expect(groupTitles()).toEqual(['Visibility']);
  });

  test('has no accessibility violations', async () => {
    const { container } = mount('/requests/new');
    step(5);
    await expectNoAxeViolations(container);
  });
});

const fillBasics = () => {
  step(2);
  type('Title', 'WASP-12b transit');
  type('Summary', 'Time the transit of WASP-12b.');
};
const fillTarget = () => {
  type('Name', 'WASP-12');
  type('Right ascension', '06h 30m 32s');
  type('Declination', '+29 40 20');
};
const fillWindow = () => {
  type('Window 1 start', '2027-03-04T21:00');
  type('Window 1 end', '2027-03-05T01:00');
};

describe('validation per step', () => {
  test('Next refuses to leave Basics until it is valid, and says what is wrong', () => {
    mount('/requests/new');
    step(2);
    click('Next');
    expect(screen.getByRole('heading', { name: 'Basics' })).toBeTruthy();
    expect(screen.getByText('There are problems with your answers')).toBeTruthy();
    expect(within(document.getElementById('f-title-error')!.parentElement!).getByText('This is required.')).toBeTruthy();
    expect(document.activeElement).toBe(document.getElementById('f-title'));
    type('Title', 'T');
    type('Summary', 'S');
    click('Next');
    expect(screen.getByRole('heading', { name: 'Targets' })).toBeTruthy();
  });

  test('Targets: a bad declination is explained, other steps are not nagged', () => {
    mount('/requests/new');
    fillBasics();
    click('Next');
    type('Name', 'X');
    type('Right ascension', '10h');
    type('Declination', '95');
    click('Next');
    expect(screen.getAllByText(/degrees-minutes-seconds/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Use degrees \(150/)).toBeNull();
    type('Declination', '-12 30 00');
    click('Next');
    expect(screen.getByRole('heading', { name: 'Time' })).toBeTruthy();
  });

  test('Time: windows need valid UTC, the end after the start', () => {
    mount('/requests/new');
    step(4);
    type('Window 1 start', '2027-03-05T01:00');
    type('Window 1 end', '2027-03-04T21:00');
    click('Next');
    expect(screen.getByText('The end must be after the start.')).toBeTruthy();
    type('Window 1 start', 'tomorrow');
    click('Next');
    expect(screen.getAllByText('Use UTC, like 2027-03-04T21:30.').length).toBeGreaterThan(0);
  });

  test('Requirements: an empty value is required; an occultation needs its path, which is a Time-step field', () => {
    mount('/requests/new');
    fireEvent.click(screen.getByRole('radio', { name: /Occultation/ }));
    step(4);
    expect(screen.getByLabelText('Path centre line')).toBeTruthy();
    step(5);
    fireEvent.change(screen.getAllByLabelText('At most')[0], { target: { value: '' } });
    click('Next');
    expect(screen.getAllByText('This is required.').length).toBeGreaterThan(0);
  });

  test('the review lists every problem with a link to its step', () => {
    mount('/requests/new');
    step(6);
    const list = screen.getByRole('heading', { name: /problems to fix/ }).closest('section')!;
    expect(within(list).getByText(/Title: This is required/)).toBeTruthy();
    fireEvent.click(within(list).getAllByRole('button', { name: 'Go to Targets' })[0]);
    expect(screen.getByRole('heading', { name: 'Targets' })).toBeTruthy();
    step(6);
    expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Save draft' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('the review links each invalid requirement to its field', () => {
    mount('/requests/new');
    fireEvent.click(screen.getByRole('radio', { name: /Occultation/ }));
    step(5);
    fireEvent.change(screen.getAllByLabelText('At most')[0], { target: { value: '' } });
    step(6);
    const list = screen.getByRole('heading', { name: /problems to fix/ }).closest('section')!;
    const jump = within(list).getAllByRole('button', { name: /^Jump to .* requirement$/ })[0];
    fireEvent.click(jump);
    expect(screen.getByRole('heading', { name: 'Requirements' })).toBeTruthy();
    expect(document.activeElement?.tagName).toBe('INPUT');
    expect(document.activeElement?.id).toMatch(/^f-requirements-\d+-value-/);
  });

  test('the occultation path is pasted lat/lon pairs, one per line', () => {
    const f = newForm('occultation');
    Object.assign(f, {
      title: 'T', summary: 'S', halfWidthKm: '40', startDate: '', pathText: '10.5, 20\n11 ; 21.25\nbad line',
      targets: [{ name: 'Star', ra: '1.5', dec: '2', magMin: '', magMax: '', band: '', motion: '', notes: '', links: '' }],
      windows: [{ start: '2027-03-04T21:00', end: '2027-03-04T21:10' }],
    });
    expect(checkForm(f).errors['location.path.centreLine']).toMatch(/Line 3/);
    f.pathText = '10.5, 20\n11 ; 21.25';
    const out = checkForm(f);
    expect(out.errors).toEqual({});
    expect(out.value?.location?.path).toEqual({ centreLine: [{ lat: 10.5, lon: 20 }, { lat: 11, lon: 21.25 }], halfWidthKm: 40 });
  });
});

describe('publishing', () => {
  test('a new request is created as a draft, then published', async () => {
    handler = (c) => (c.method === 'POST' && c.path === '/requests' ? { request: { ...STORED, status: 'draft', version: 1 } } : {});
    mount('/requests/new');
    fillBasics();
    click('Next');
    fillTarget();
    click('Next');
    fillWindow();
    click('Next');
    click('Next');
    expect(screen.getByRole('heading', { name: 'Review' })).toBeTruthy();
    expect(screen.getByText(/Everything checks out/)).toBeTruthy();
    click('Publish');
    await waitFor(() => expect(screen.getByText('MY REQUESTS PAGE')).toBeTruthy());
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /requests', 'POST /requests/r1/publish']);
    const body = calls[0].body as unknown as RequestInput;
    expect(body.targets[0]).toMatchObject({ name: 'WASP-12', raDeg: expect.closeTo(97.633333, 5), decDeg: expect.closeTo(29.672222, 5) });
    expect(body.time).toEqual({ mode: 'windows', windows: [{ startUtc: '2027-03-04T21:00:00.000Z', endUtc: '2027-03-05T01:00:00.000Z' }] });
  });

  test('a refused publish keeps the saved draft, and says so', async () => {
    handler = (c) => {
      if (c.path === '/requests') return { request: { ...STORED, status: 'draft', version: 1 } };
      throw new ApiError(409, 'past', "This request's time has passed. Change its time, then publish it.");
    };
    mount('/requests/new');
    fillBasics();
    step(3);
    fillTarget();
    step(4);
    fillWindow();
    step(6);
    click('Publish');
    await waitFor(() => expect(screen.getByText(/time has passed/)).toBeTruthy());
    expect(screen.getByText(/saved as a draft/)).toBeTruthy();
    // A retry updates the draft rather than creating a second one.
    click('Save draft');
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.path === '/requests/r1')).toBe(true));
  });
});

describe('photometry on a Custom request (T-129)', () => {
  test('the checkbox shows only for Custom, has a tip, and is sent as photometry: true', async () => {
    handler = (c) => (c.method === 'POST' && c.path === '/requests' ? { request: { ...STORED, scienceCase: 'custom', photometry: true, status: 'draft', version: 1 } } : {});
    mount('/requests/new');
    expect(screen.queryByRole('checkbox', { name: 'Photometry' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /^Custom/ }));
    const box = screen.getByRole('checkbox', { name: 'Photometry' }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.getAttribute('aria-describedby')).toBe('f-photometry-hint');
    expect(document.getElementById('f-photometry-hint')?.textContent).toMatch(/comparison stars/);
    expect(screen.getByRole('button', { name: 'About Photometry' })).toBeTruthy();
    fireEvent.click(box);
    fillBasics();
    click('Next');
    fillTarget();
    click('Next');
    fillWindow();
    click('Next');
    click('Next');
    expect(screen.getByText(/Everything checks out/)).toBeTruthy();
    expect(screen.getByText('Yes: a light curve, with comparison stars')).toBeTruthy();
    click('Save draft');
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls[0].body).toMatchObject({ scienceCase: 'custom', photometry: true });
  });

  test('another case never sends the flag, even if it was ticked under Custom', () => {
    const f = newForm('custom');
    Object.assign(f, {
      title: 'T', summary: 'S', photometry: true,
      targets: [{ name: 'Star', ra: '1.5', dec: '2', magMin: '', magMax: '', band: '', motion: '', notes: '', links: '' }],
      windows: [{ start: '2027-03-04T21:00', end: '2027-03-04T23:00' }],
    });
    expect(checkForm(f).value?.photometry).toBe(true);
    expect(checkForm({ ...f, photometry: false }).value).not.toHaveProperty('photometry', true);
    expect(checkForm({ ...f, scienceCase: 'deep-imaging' }).errors).toEqual({});
    expect(checkForm({ ...f, scienceCase: 'deep-imaging' }).value?.photometry).toBeUndefined();
  });

  test('editing a Custom photometry request shows the box ticked', async () => {
    handler = () => ({ request: { ...STORED, scienceCase: 'custom', photometry: true } });
    mount('/requests/r1/edit', <RequestWizard />, '/requests/:id/edit');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Basics' })).toBeTruthy());
    step(1);
    expect((screen.getByRole('checkbox', { name: 'Photometry' }) as HTMLInputElement).checked).toBe(true);
  });
});

describe('editing a published request', () => {
  test('asks for confirmation that commitments will be asked to re-check, then resends it confirmed', async () => {
    let first = true;
    handler = (c) => {
      if (c.method === 'GET') return { request: STORED };
      if (c.method === 'PUT' && first) {
        first = false;
        throw new ApiError(409, 'confirm_required', 'This changes what observers matched against.', false, { changed: ['requirements', 'targets'] });
      }
      return { request: { ...STORED, version: 4 } };
    };
    mount('/requests/r1/edit', <RequestWizard />, '/requests/:id/edit');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Basics' })).toBeTruthy());
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('WASP-12b transit');
    step(5);
    fireEvent.click(within(document.querySelectorAll('.group')[1] as HTMLElement).getByRole('radio', { name: 'Hard' }));
    step(6);
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    click('Save changes');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/requirements, targets/)).toBeTruthy();
    expect(within(dialog).getByText(/Everyone who committed will be asked to re-check/)).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ version: 3 });
    expect(calls.find((c) => c.method === 'PUT')!.body).not.toHaveProperty('confirm');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save and ask to re-check' }));
    await waitFor(() => expect(screen.getByText('MY REQUESTS PAGE')).toBeTruthy());
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(2);
    expect(puts[1].body).toMatchObject({ confirm: true, version: 3 });
    expect(calls.some((c) => c.path.endsWith('/publish'))).toBe(false);
  });

  test('cancelling the confirmation keeps editing and saves nothing more', async () => {
    handler = (c) => {
      if (c.method === 'GET') return { request: STORED };
      throw new ApiError(409, 'confirm_required', 'x', false, { changed: ['time'] });
    };
    mount('/requests/r1/edit', <RequestWizard />, '/requests/:id/edit');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Basics' })).toBeTruthy());
    step(6);
    click('Save changes');
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Review' })).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  test('a request that is no longer editable says so', async () => {
    handler = () => ({ request: { ...STORED, status: 'closed' } });
    mount('/requests/r1/edit', <RequestWizard />, '/requests/:id/edit');
    expect(await screen.findByText(/can no longer be edited/)).toBeTruthy();
  });
});

describe('My requests', () => {
  const req = (id: string, status: OwnerRequest['status'], extra: Partial<OwnerRequest> = {}): OwnerRequest => ({ ...STORED, id, status, title: `Request ${id}`, ...extra });
  test('lists each request with the actions its status allows, the count, and the moderation reason', async () => {
    handler = (c) => {
      if (c.path === '/requests/mine') {
        return {
          active: 2, limits: { active: 20 },
          requests: [
            req('d', 'draft', { moderation: { reason: 'Please name the program.', at: '2026-12-05T00:00:00Z' } }),
            req('p', 'published', { commitments: 2 }), req('c', 'closed'), req('x', 'cancelled'), req('e', 'expired'),
          ],
        };
      }
      return {};
    };
    mount('/requests/mine', <MyRequestsPage />, '/requests/mine');
    await screen.findByText('Request d');
    const names = (id: string) => within(screen.getByText(`Request ${id}`).closest('tr')!).queryAllByRole('button').map((b) => b.getAttribute('aria-label'));
    const links = (id: string) => within(screen.getByText(`Request ${id}`).closest('tr')!).queryAllByRole('link').map((b) => b.getAttribute('aria-label'));
    expect(names('d')).toEqual(['Publish Request d', 'Cancel Request d', 'Delete Request d']);
    expect(links('d')).toEqual(['Edit Request d']);
    expect(names('p')).toEqual(['Close Request p', 'Cancel Request p']);
    expect(links('p')).toEqual(['Edit Request p', 'Commitments to Request p']);
    for (const id of ['c', 'x', 'e']) {
      expect(names(id)).toEqual([]);
      expect(links(id)).toEqual([`Commitments to Request ${id}`]);
    }
    expect(screen.getByText(/Please name the program/)).toBeTruthy();
    expect(within(screen.getByText('Request p').closest('tr')!).getByText('2 / 5')).toBeTruthy();
    // One list call: no call per request.
    expect(calls.filter((c) => c.path.endsWith('/commitments'))).toEqual([]);
    expect(within(screen.getByText('Request d').closest('tr')!).getByText('—')).toBeTruthy();
  });

  test('deleting a draft asks first, then deletes', async () => {
    let list = [req('d', 'draft')];
    handler = (c) => {
      if (c.method === 'DELETE') {
        list = [];
        return { deleted: true };
      }
      return { active: list.length, limits: { active: 20 }, requests: list };
    };
    mount('/requests/mine', <MyRequestsPage />, '/requests/mine');
    await screen.findByText('Request d');
    click('Delete Request d');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Request d')).toBeNull());
    expect(calls.find((c) => c.method === 'DELETE')!.path).toBe('/requests/d');
  });

  test('deleting a draft that has responses shows why it was refused (T-124)', async () => {
    handler = (c) => {
      if (c.method === 'DELETE') throw new ApiError(409, 'has_responses', 'Observers have responded to this request, so it can’t be deleted. Cancel it instead.');
      return { active: 1, limits: { active: 20 }, requests: [req('d', 'draft')] };
    };
    mount('/requests/mine', <MyRequestsPage />, '/requests/mine');
    await screen.findByText('Request d');
    click('Delete Request d');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/Request d: Observers have responded to this request, so it can’t be deleted\. Cancel it instead\./)).toBeTruthy();
    expect(screen.getByText('Request d')).toBeTruthy();
  });

  test('publishing from the list needs no confirmation and shows a refusal', async () => {
    handler = (c) => {
      if (c.method === 'POST') throw new ApiError(409, 'past', 'The time has passed.');
      return { active: 1, limits: { active: 20 }, requests: [req('d', 'draft')] };
    };
    mount('/requests/mine', <MyRequestsPage />, '/requests/mine');
    await screen.findByText('Request d');
    click('Publish Request d');
    expect(await screen.findByText(/The time has passed/)).toBeTruthy();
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
  const shared = (over: Partial<SharedCommitment> = {}): SharedCommitment => ({
    displayName: 'Ada Lovelace', summary: computeCapabilities(TRAIN, ITEMS, SITE), location: { lat: 52, lon: 0 },
    window: { startUtc: '2027-03-04T21:00:00.000Z', endUtc: '2027-03-05T01:00:00.000Z' }, status: 'committed',
    committedAt: '2026-12-03T10:00:00.000Z', updatedAt: '2026-12-03T10:00:00.000Z', responses: 2, ...over,
  });

  test('shows name, train summary, rounded region, window, status and responses, and nothing else', async () => {
    handler = (c) => {
      if (c.path.endsWith('/commitments')) {
        return {
          observersWanted: 5,
          commitments: [
            // The API never sends these; the page must not show them even so.
            { ...shared(), trainId: 't1', siteId: 's1', observerSub: 'sub-123', exact: { latitude: 51.5, longitude: -0.12 } },
            shared({ displayName: 'Grace Hopper', status: 'needs-recheck', recheckSince: '2026-12-08T09:00:00.000Z', window: undefined, location: { lat: -34, lon: 151 }, responses: undefined }),
            shared({ displayName: 'Withdrawn Person', status: 'withdrawn' }),
          ],
        };
      }
      return { request: STORED };
    };
    mount('/requests/r1/commitments', <RequestCommitmentsPage />, '/requests/:id/commitments');
    await screen.findByText('Ada Lovelace');
    expect(screen.getByRole('columnheader', { name: 'Observer' })).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Observer', 'Equipment', 'Region', 'Window', 'Status', 'Responses']);
    const row = screen.getByText('Ada Lovelace').closest('tr')!;
    const cells = within(row).getAllByRole('cell').map((c) => c.textContent);
    expect(cells[0]).toMatch(/′×.*′ field.*″\/px.*mono/);
    expect(cells.slice(1)).toEqual(['52°N 0°E', '2027-03-04 21:00 to 2027-03-05 01:00 UTC', 'Committed', '2']);
    const second = within(screen.getByText('Grace Hopper').closest('tr')!).getAllByRole('cell').map((c) => c.textContent);
    expect(second.slice(1)).toEqual(['34°S 151°E', 'Any', 'Asked to re-check since 2026-12-08 09:00 UTC', '0']);
    const html = document.body.innerHTML;
    for (const secret of ['sub-123', 'Back garden', '51.5', '-0.12', 'Wide field', 'EQ mount']) expect(html, secret).not.toContain(secret);
    expect(screen.getByText('2 of 5 observers wanted.')).toBeTruthy();
  });

  test('says when nobody has committed, and when the request is not yours', async () => {
    handler = (c) => (c.path.endsWith('/commitments') ? { commitments: [], observersWanted: 5 } : { request: STORED });
    mount('/requests/r1/commitments', <RequestCommitmentsPage />, '/requests/:id/commitments');
    expect(await screen.findByText('Nobody has committed yet.')).toBeTruthy();
    cleanup();
    handler = () => {
      throw new ApiError(404, 'not_found', 'Not found.');
    };
    mount('/requests/zz/commitments', <RequestCommitmentsPage />, '/requests/:id/commitments');
    expect(await screen.findByText('Not found.')).toBeTruthy();
  });
});
