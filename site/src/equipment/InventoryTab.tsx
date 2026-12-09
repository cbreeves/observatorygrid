// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { ApiError } from '../auth/api';
import { Cluster, ErrorNote, Field, Group, Stack, Toolbar } from '../ui';
import { ITEM_KINDS, validateItem, type FieldErrors, type Item, type ItemKind } from '../../../shared/equipment';
import { KIND_LABELS, draftToInput, errorText, fieldsFor, itemToDraft, newId, type Draft, type FieldDef } from './fields';
import type { Call, EquipmentData } from './types';

/** The few numbers worth showing in the table. */
function keyNumbers(item: Item): string {
  switch (item.kind) {
    case 'optics': return `${item.apertureMm} mm, f/${(item.focalLengthMm / item.apertureMm).toFixed(1)}, ${item.focalLengthMm} mm`;
    case 'corrector': return `${item.type}, ×${item.factor}`;
    case 'camera': return `${item.colour}, ${item.widthPx}×${item.heightPx}, ${item.pixelUm} µm`;
    case 'filter': return `${item.filterKind}, ${item.size}`;
    case 'filter-wheel': return `${item.slots} slots, ${item.size}`;
    case 'mount': return `${item.mountType}, ${item.payloadKg} kg`;
    case 'guider': return item.guiderType;
    case 'focuser': return `${item.motorised ? 'motorised' : 'manual'}${item.rotator ? ', rotator' : ''}`;
    case 'timing-device': return `${item.deviceType}, ${item.accuracyMs} ms`;
    case 'spectrograph': return `${item.specType}, R ${item.resolvingPower}`;
  }
}

function ItemControl({ def, id, draft, set, error }: { def: FieldDef; id: string; draft: Draft; set(k: string, v: string): void; error?: string }) {
  const value = draft[def.key] ?? '';
  let control;
  if (def.type === 'textarea') control = <textarea rows={3} value={value} onChange={(e) => set(def.key, e.target.value)} />;
  else if (def.type === 'enum' || def.type === 'bool') {
    const options = def.type === 'bool' ? ['yes', 'no'] : (def.options ?? []);
    control = (
      <select value={value} onChange={(e) => set(def.key, e.target.value)}>
        <option value="">{def.required ? 'Choose…' : 'Not entered'}</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  } else control = <input type="text" inputMode={def.type === 'num' ? 'decimal' : undefined} value={value} onChange={(e) => set(def.key, e.target.value)} />;
  return (
    <Field id={id} label={def.label} tip={def.tip} hint={def.unit ? <>{def.hint ? `${def.hint} ` : ''}<span className="unit">{def.unit}</span></> : def.hint} error={error}>
      {control}
    </Field>
  );
}

export function ItemForm({ kind, item, call, onSaved, onCancel }: {
  kind: ItemKind; item?: Item; call: Call; onSaved(): void; onCancel(): void;
}) {
  const [draft, setDraft] = useState<Draft>(item ? itemToDraft(item as unknown as Record<string, unknown>, kind) : {});
  const [id] = useState(item?.id ?? newId());
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [trains, setTrains] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setDraft((d) => ({ ...d, [k]: v }));

  const save = async () => {
    const result = validateItem(draftToInput(kind, id, draft));
    if (!result.ok) {
      setErrors(result.errors);
      setError(null);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await call(`/equipment/items/${id}`, { method: item ? 'PUT' : 'POST', body: result.value });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the item.');
      const body = err instanceof ApiError ? err.body : {};
      if (body.fields) setErrors(body.fields as FieldErrors);
      if (Array.isArray(body.trains)) setTrains(body.trains as { id: string; name: string }[]);
      setBusy(false);
    }
  };

  const defs = fieldsFor(kind).filter((f) => !f.showIf || f.showIf(draft));
  const groups = [...new Set(defs.map((f) => f.group))];
  return (
    <Stack gap={3}>
      {groups.map((g, i) => (
        <Group
          key={g}
          title={g}
          actions={i === groups.length - 1 ? (
            <>
              <button type="button" className="button" disabled={busy} onClick={save}>{item ? 'Save changes' : 'Add item'}</button>
              <button type="button" className="button button-secondary" onClick={onCancel}>Cancel</button>
            </>
          ) : undefined}
        >
          {defs.filter((f) => f.group === g).map((f) => (
            <ItemControl key={f.key} def={f} id={`item-${f.key}`} draft={draft} set={set} error={errorText(errors[f.key])} />
          ))}
        </Group>
      ))}
      {error && <ErrorNote>{error}</ErrorNote>}
      {trains.length > 0 && <TrainList trains={trains} />}
    </Stack>
  );
}

function TrainList({ trains }: { trains: { id: string; name: string }[] }) {
  return (
    <div className="notice" role="status">
      Trains affected:
      <ul>{trains.map((t) => <li key={t.id}>{t.name}</li>)}</ul>
    </div>
  );
}

export default function InventoryTab({ data, call, reload, editing, setEditing }: {
  data: EquipmentData; call: Call; reload(): Promise<void>;
  editing: { kind: ItemKind; id?: string } | null; setEditing(e: { kind: ItemKind; id?: string } | null): void;
}) {
  const [adding, setAdding] = useState<ItemKind | ''>('');
  const [deleteError, setDeleteError] = useState<{ message: string; trains: { id: string; name: string }[] } | null>(null);
  const done = async () => {
    setEditing(null);
    setAdding('');
    await reload();
  };
  const remove = async (item: Item) => {
    if (!window.confirm(`Delete ${item.name}?`)) return;
    try {
      await call(`/equipment/items/${item.id}`, { method: 'DELETE' });
      setDeleteError(null);
      await reload();
    } catch (err) {
      if (err instanceof ApiError) setDeleteError({ message: err.message, trains: Array.isArray(err.body.trains) ? (err.body.trains as { id: string; name: string }[]) : [] });
      else setDeleteError({ message: 'Could not delete the item.', trains: [] });
    }
  };

  const editingItem = editing?.id ? data.items.find((i) => i.id === editing.id) : undefined;
  if (editing) {
    return <ItemForm key={editing.id ?? 'new'} kind={editing.kind} item={editingItem} call={call} onSaved={done} onCancel={() => setEditing(null)} />;
  }
  if (adding) return <ItemForm kind={adding} call={call} onSaved={done} onCancel={() => setAdding('')} />;

  return (
    <Stack gap={4}>
      <Toolbar
        end={
          <Cluster gap={2}>
            <label htmlFor="add-kind">Add item</label>
            <select id="add-kind" value="" onChange={(e) => setAdding(e.target.value as ItemKind)} disabled={data.items.length >= data.limits.items}>
              <option value="">Choose a kind…</option>
              {ITEM_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
          </Cluster>
        }
      >
        <span className="muted">{data.items.length} of {data.limits.items} items</span>
      </Toolbar>
      {deleteError && (
        <div className="notice" role="alert">
          {deleteError.message}
          {deleteError.trains.length > 0 && <ul>{deleteError.trains.map((t) => <li key={t.id}>{t.name}</li>)}</ul>}
        </div>
      )}
      {data.items.length === 0 && <p className="muted">No equipment yet. Add your first item above.</p>}
      {ITEM_KINDS.filter((k) => data.items.some((i) => i.kind === k)).map((k) => (
        <table key={k} className="table">
          <caption>{KIND_LABELS[k]}</caption>
          <thead>
            <tr><th scope="col">Name</th><th scope="col">Brand and model</th><th scope="col">Revision</th><th scope="col">Key numbers</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
          </thead>
          <tbody>
            {data.items.filter((i) => i.kind === k).map((i) => (
              <tr key={i.id}>
                <th scope="row">{i.name}</th>
                <td>{[i.brand, i.model].filter(Boolean).join(' ')}</td>
                <td>{i.hwRevision ?? ''}</td>
                <td>{keyNumbers(i)}</td>
                <td>
                  <Cluster gap={1}>
                    <button type="button" className="button button-quiet button-sm" aria-label={`Edit ${i.name}`} onClick={() => setEditing({ kind: i.kind, id: i.id })}>Edit</button>
                    <button type="button" className="button button-danger button-sm" aria-label={`Delete ${i.name}`} onClick={() => remove(i)}>Delete</button>
                  </Cluster>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </Stack>
  );
}
