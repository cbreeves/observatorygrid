// SPDX-License-Identifier: Apache-2.0
// /equipment (docs/design/equipment.md §7): inventory, imaging trains, sites and the observer profile.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { usePageTitle } from '../usePageTitle';
import { ErrorNote, PageHeader, Tabs, tabDomId } from '../ui';
import type { ItemKind } from '../../../shared/equipment';
import InventoryTab from './InventoryTab';
import ProfileTab from './ProfileTab';
import SitesTab from './SitesTab';
import { safeReturn } from '../requests/format';
import TrainsTab from './TrainsTab';
import type { EquipmentData, Nav, Target } from './types';

const TABS = [
  { id: 'inventory', label: 'Inventory' },
  { id: 'trains', label: 'Imaging trains' },
  { id: 'sites', label: 'Sites' },
  { id: 'profile', label: 'Profile' },
];

export default function EquipmentPage() {
  usePageTitle('Equipment');
  const { call } = useAuth();
  const [tab, setTab] = useState('inventory');
  const [data, setData] = useState<EquipmentData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<{ kind: ItemKind; id?: string } | null>(null);
  const [editingSite, setEditingSite] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await call<EquipmentData>('/equipment'));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Could not load your equipment.');
    }
  }, [call]);
  useEffect(() => {
    void reload();
  }, [reload]);

  // A fix link from a request's checklist (T-066): ?edit=item|site|train|profile|add&id=…&kind=…&return=/requests/…
  const [params] = useSearchParams();
  const returnTo = safeReturn(params.get('return'));
  const applied = useRef(false);
  useEffect(() => {
    if (!data || applied.current) return;
    const what = params.get('edit');
    if (!what) return;
    applied.current = true;
    const id = params.get('id');
    if (what === 'item' && id) {
      const item = data.items.find((i) => i.id === id);
      if (item) { setEditingItem({ kind: item.kind, id }); setTab('inventory'); }
    } else if (what === 'add') {
      const kind = params.get('kind') as ItemKind | null;
      if (kind) { setEditingItem({ kind }); setTab('inventory'); }
    } else if (what === 'site' && id) {
      setEditingSite(id);
      setTab('sites');
    } else if (what === 'train') {
      setTab('trains');
    } else if (what === 'profile') {
      setTab('profile');
    }
  }, [data, params]);

  const nav: Nav = {
    edit(target: Target) {
      if (target.tab === 'inventory') {
        const item = data?.items.find((i) => i.id === target.itemId);
        if (!item) return;
        setEditingItem({ kind: item.kind, id: item.id });
        setTab('inventory');
      } else {
        setEditingSite(target.siteId);
        setTab('sites');
      }
    },
  };

  return (
    <>
      {returnTo && <p><Link to={returnTo}>← Back to the request</Link></p>}
      <PageHeader title="Equipment" description="Your equipment, imaging trains and observing sites. Only you can see them." />
      <Tabs tabs={TABS} selected={tab} onSelect={setTab} label="Equipment sections" idPrefix="equipment-tab" panelId="equipment-panel" />
      <div id="equipment-panel" role="tabpanel" aria-labelledby={tabDomId('equipment-tab', tab)} className="tab-panel">
        {loadError && <ErrorNote>{loadError}</ErrorNote>}
        {!data && !loadError && <p className="muted">Loading…</p>}
        {data && tab === 'inventory' && <InventoryTab data={data} call={call} reload={reload} editing={editingItem} setEditing={setEditingItem} />}
        {data && tab === 'trains' && <TrainsTab data={data} call={call} reload={reload} nav={nav} />}
        {data && tab === 'sites' && <SitesTab data={data} call={call} reload={reload} editingId={editingSite} setEditingId={setEditingSite} />}
        {data && tab === 'profile' && <ProfileTab profile={data.profile} call={call} reload={reload} />}
      </div>
    </>
  );
}
