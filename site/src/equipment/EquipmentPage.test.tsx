// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ApiError } from '../auth/api';
import { visibleItems } from '../features/nav';
import {
  ITEM_KINDS, computeCapabilities, displayName, validateItem, type Item, type ItemKind, type Site, type Train,
} from '../../../shared/equipment';
import { expectNoAxeViolations, expectTabOrder } from '../test/helpers';
import { fieldsFor } from './fields';
import type { EquipmentData } from './types';

type Call = { path: string; method: string; body?: unknown };
let calls: Call[];
let data: EquipmentData;
let failDelete: ApiError | null;

vi.mock('../auth/AuthContext', () => ({
  useAuth: () => ({
    status: 'signedIn',
    call: async (path: string, init: { method?: string; body?: unknown } = {}) => {
      calls.push({ path, method: init.method ?? 'GET', body: init.body });
      if (init.method === 'DELETE' && failDelete) throw failDelete;
      return path === '/equipment' ? data : {};
    },
  }),
}));

import EquipmentPage from './EquipmentPage';

const ITEMS: Item[] = [
  { id: 'm1', kind: 'mount', name: 'EQ mount', brand: 'Acme', mountType: 'geq', payloadKg: 20 },
  { id: 'o1', kind: 'optics', name: 'Refractor', brand: 'Optix', model: 'R80', hwRevision: '2', design: 'refractor', apertureMm: 80, focalLengthMm: 400 },
  { id: 'c1', kind: 'camera', name: 'Mono cam', cameraKind: 'astro', colour: 'mono', pixelUm: 3.76, widthPx: 4144, heightPx: 2822, peakQePct: 80, readNoiseE: 1.5 },
  { id: 'w1', kind: 'filter-wheel', name: 'Wheel', slots: 2, size: '2in' },
  { id: 'f1', kind: 'filter', name: 'Ha filter', filterKind: 'Ha', size: '2in' },
  { id: 'f2', kind: 'filter', name: 'Small filter', filterKind: 'L', size: '1.25in' },
];
const SITE: Site = { id: 's1', name: 'Back garden', location: { latitude: 51.5, longitude: -0.12 }, permanent: true, bortle: 5, seeingArcsec: 2.5, timeZone: 'Europe/London' };
const TRAIN: Train = { id: 't1', name: 'Wide field', mountId: 'm1', opticsId: 'o1', cameraId: 'c1', siteId: 's1' };

const makeData = (): EquipmentData => ({
  items: ITEMS,
  sites: [SITE],
  trains: [{ ...TRAIN, summary: computeCapabilities(TRAIN, ITEMS, SITE) }],
  profile: {},
  limits: { items: 200, trains: 50, sites: 10 },
});

const open = async (tab?: string) => {
  render(<MemoryRouter><EquipmentPage /></MemoryRouter>);
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  if (tab) fireEvent.click(screen.getByRole('tab', { name: tab }));
};

beforeEach(() => {
  calls = [];
  failDelete = null;
  data = makeData();
});
afterEach(cleanup);

describe('navigation', () => {
  const state = (permissions: string[], features: string[]) => ({ signedIn: true, ready: true, permissions, features });
  test('the Equipment item needs the observers flag and the observer permission', () => {
    const ids = (s: ReturnType<typeof state>) => visibleItems('left', s).map((n) => n.id);
    expect(ids(state(['observer'], ['observers']))).toContain('equipment');
    expect(ids(state(['observer'], []))).not.toContain('equipment');
    expect(ids(state([], ['observers']))).not.toContain('equipment');
    expect(ids({ ...state(['observer'], ['observers']), ready: false })).not.toContain('equipment');
  });
});

describe('inventory forms', () => {
  test.each(ITEM_KINDS)('the %s form shows only its fields, starting with Identity, and the shared errors', (kind: ItemKind) => {
    return (async () => {
      await open();
      fireEvent.change(screen.getByLabelText('Add item'), { target: { value: kind } });
      const labels = fieldsFor(kind).filter((f) => !f.showIf).map((f) => f.label);
      const shown = [...document.querySelectorAll('.field-label')].map((l) => l.textContent ?? '');
      expect(shown).toEqual(labels);
      expect(screen.getAllByRole('heading', { level: 2 })[0].textContent).toBe('Identity');
      for (const other of ITEM_KINDS.filter((k) => k !== kind)) {
        const own = new Set(fieldsFor(kind).map((f) => f.key));
        for (const f of fieldsFor(other).filter((f) => !own.has(f.key))) expect(shown, `${other} field ${f.label}`).not.toContain(f.label);
      }
      fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
      const expected = validateItem({ id: 'x', kind });
      expect(expected.ok).toBe(false);
      const errorCount = Object.keys(expected.ok ? {} : expected.errors).length;  // the form supplies `id`
      expect(document.querySelectorAll('.field-error').length).toBe(errorCount);
      expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    })();
  });

  test('a colour camera also asks for the Bayer pattern', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('Add item'), { target: { value: 'camera' } });
    expect(screen.queryByLabelText('Bayer pattern')).toBeNull();
    fireEvent.change(screen.getByLabelText('Colour'), { target: { value: 'osc' } });
    expect(screen.getByLabelText('Bayer pattern')).toBeTruthy();
  });

  test('saves a valid item and the table shows brand, model and revision', async () => {
    await open();
    expect(screen.getByRole('cell', { name: 'Optix R80' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: '2' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Add item'), { target: { value: 'focuser' } });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Focus motor' } });
    fireEvent.change(screen.getByLabelText('Motorised'), { target: { value: 'yes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.path).toMatch(/^\/equipment\/items\//);
    expect(post.body).toMatchObject({ kind: 'focuser', name: 'Focus motor', motorised: true });
  });

  test('deleting an item in use lists the trains', async () => {
    failDelete = new ApiError(409, 'in_use', 'This item is used by imaging trains. Remove it from them first.', false, { trains: [{ id: 't1', name: 'Wide field' }] });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Refractor' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('used by imaging trains');
    expect(within(alert).getByText('Wide field')).toBeTruthy();
  });
});

describe('imaging trains', () => {
  test('the list shows the key numbers, a sampling badge and unknown values with a link', async () => {
    await open('Imaging trains');
    const s = data.trains[0].summary;
    const row = screen.getByRole('row', { name: /Wide field/ });
    expect(within(row).getByText(`${s.focalRatio.toFixed(1)}`)).toBeTruthy();
    expect(within(row).getByText(/sampling: (under|good|over)/)).toBeTruthy();
    expect(within(row).getByText(/timing: not entered/)).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'Enter timing: not entered' }));
    // The link opens the camera's form on the Inventory tab.
    expect(await screen.findByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Mono cam');
  });

  test('each select offers only its kind, with displayName, and the panel matches computeCapabilities', async () => {
    await open('Imaging trains');
    fireEvent.click(screen.getByRole('button', { name: 'Add train' }));
    const options = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((o) => o.textContent);
    expect(options('Optics')).toEqual(['Choose…', displayName(ITEMS[1])]);
    expect(options('Mount')).toEqual(['Choose…', displayName(ITEMS[0])]);
    expect(options('Camera')).toEqual(['Choose…', displayName(ITEMS[2])]);

    fireEvent.change(screen.getByLabelText('Mount'), { target: { value: 'm1' } });
    fireEvent.change(screen.getByLabelText('Optics'), { target: { value: 'o1' } });
    fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText('Default site'), { target: { value: 's1' } });
    const want = computeCapabilities({ ...TRAIN, id: 'x', name: '' } as Train, ITEMS, SITE);
    const text = document.querySelector('.capability')!.textContent ?? '';
    expect(text).toContain(`f/${want.focalRatio.toFixed(1)}`);
    expect(text).toContain(`${want.imageScaleArcsecPerPx.toFixed(2)} ″/px`);
    expect(text).toContain(`${want.fovArcmin.width.toFixed(1)} × ${want.fovArcmin.height.toFixed(1)}`);
    expect(text).toContain(`${want.sampling.state} (${want.sampling.pixelsPerFwhm} px per FWHM)`);
  });

  test('the slots and the capability rows each have a tip, right after their label', async () => {
    await open('Imaging trains');
    fireEvent.click(screen.getByRole('button', { name: 'Add train' }));
    for (const label of ['Mount', 'Optics', 'Corrector', 'Camera', 'Filter wheel', 'Fixed filter', 'Guider', 'Focuser', 'Timing device', 'Spectrograph', 'Default site']) {
      expect(screen.getByRole('button', { name: `About ${label}` }), label).toBeTruthy();
    }
    fireEvent.change(screen.getByLabelText('Mount'), { target: { value: 'm1' } });
    fireEvent.change(screen.getByLabelText('Optics'), { target: { value: 'o1' } });
    fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'c1' } });
    const panel = screen.getByLabelText('Capability summary');
    for (const name of [/^About Focal length$/, /^About f-ratio$/, /^About Image scale$/, /^About Field of view/, /^About Sampling$/, /^About Limiting magnitude$/, /^About Resolving power/]) {
      expect(within(panel).getByRole('button', { name }), String(name)).toBeTruthy();
    }
    // The tip opens from the keyboard focus and is described by its text.
    const tip = screen.getByRole('button', { name: 'About Mount' });
    tip.focus();
    fireEvent.focus(tip);
    expect(screen.getAllByRole('tooltip').some((t) => /carries and points/.test(t.textContent ?? ''))).toBe(true);
  });

  test("a filter wheel's slots each offer the filters of the wheel's size", async () => {
    await open('Imaging trains');
    fireEvent.click(screen.getByRole('button', { name: 'Add train' }));
    fireEvent.change(screen.getByLabelText('Filter wheel'), { target: { value: 'w1' } });
    for (const n of [1, 2]) {
      const names = within(screen.getByLabelText(`Wheel slot ${n}`)).getAllByRole('option').map((o) => o.textContent);
      expect(names).toEqual(['None', 'Ha filter']);
    }
    expect(screen.queryByLabelText('Wheel slot 3')).toBeNull();
    expect(screen.queryByLabelText('Fixed filter')).toBeNull();
  });
});

describe('sites', () => {
  test('editing a site sends the same site back, and the note about privacy is shown', async () => {
    await open('Sites');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Back garden' }));
    expect(screen.getByText("Only you can see this. It's stored encrypted.")).toBeTruthy();
    expect((screen.getByLabelText('Latitude') as HTMLInputElement).value).toBe('51.5');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/equipment/sites/s1');
    expect(put.body).toEqual(SITE);
  });

  test('shared errors show for a bad location and a missing time zone', async () => {
    await open('Sites');
    fireEvent.click(screen.getByRole('button', { name: 'Add site' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Field' } });
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '95' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add site' })[0]);
    expect(await screen.findByText('Too high.')).toBeTruthy();
    expect(document.getElementById('site-tz-error')).toBeTruthy();
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
  });
});

describe('profile', () => {
  test('saves the profile with the optional fields explained', async () => {
    await open('Profile');
    expect(screen.getByText(/Some occultation requests need you to travel to the path/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('AAVSO observer code'), { target: { value: 'abcd' } });
    fireEvent.click(screen.getByLabelText('ExoClock'));
    fireEvent.click(screen.getByLabelText('Friday'));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      aavsoCode: 'ABCD', programs: ['exoclock'], availability: { weekdays: [5], blackouts: [] },
    });
  });
});

describe('accessibility', () => {
  test.each(['Inventory', 'Imaging trains', 'Sites', 'Profile'])('%s tab has no axe violations', async (tab) => {
    await open(tab);
    await expectNoAxeViolations(document.body);
  });

  test('the train builder and an item form have no axe violations', async () => {
    await open('Imaging trains');
    fireEvent.click(screen.getByRole('button', { name: 'Add train' }));
    await expectNoAxeViolations(document.body);
    cleanup();
    await open();
    fireEvent.change(screen.getByLabelText('Add item'), { target: { value: 'camera' } });
    await expectNoAxeViolations(document.body);
  });
});

describe('keyboard order', () => {
  // One tab stop for the tab list (the selected tab), then the panel in reading order; tips come right after their labels.
  test.each([
    ['Inventory', ['Inventory', 'Add item', 'Edit Refractor', 'Delete Refractor', 'Edit Mono cam', 'Delete Mono cam']],
    ['Imaging trains', ['Imaging trains', 'Add train', /^Enter timing/, /^Enter speed/, /^Enter payload/, /^Enter go-to/, /^Enter non-sidereal/, /^Enter portable/, 'Edit Wide field', 'Delete Wide field']],
    ['Sites', ['Sites', 'Add site', 'Edit Back garden', 'Delete Back garden']],
    ['Profile', ['Profile', /AAVSO observer code$/, 'AAVSO observer code', 'ExoClock', 'AAVSO', 'IOTA', 'Minor Planet Center', 'Other', /Travel distance$/, 'Travel distance', 'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Add dates', 'Save profile']],
  ] as [string, (string | RegExp)[]][])('%s tab', async (tab, order) => {
    await open(tab);
    await expectTabOrder(document.body, order);
  });
});

describe('fix links from a request (T-066)', () => {
  test('?edit=site opens that site and offers the way back', async () => {
    render(<MemoryRouter initialEntries={['/equipment?edit=site&id=s1&field=bortle&return=%2Frequests%2Fr1']}><EquipmentPage /></MemoryRouter>);
    await waitFor(() => expect(screen.queryByLabelText('Time zone')).not.toBeNull());
    expect(screen.getByRole('link', { name: /Back to the request/ }).getAttribute('href')).toBe('/requests/r1');
  });
  test('a return path outside /requests is ignored', async () => {
    render(<MemoryRouter initialEntries={['/equipment?return=https%3A%2F%2Fevil.example']}><EquipmentPage /></MemoryRouter>);
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
    expect(screen.queryByRole('link', { name: /Back to the request/ })).toBeNull();
  });
});
