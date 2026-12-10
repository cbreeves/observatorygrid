// SPDX-License-Identifier: Apache-2.0
// Tabs with a roving tabIndex (docs/design/ui.md "Keyboard and focus", rule 5): the tab list is one
// tab stop; arrow keys, Home and End move between tabs and select them. The caller renders the
// panel with id `panelId` and `aria-labelledby={tabDomId(idPrefix, selected)}`.
import type { KeyboardEvent } from 'react';

export interface TabItem {
  id: string;
  label: string;
  /** A count shown after the label (read as "N new"); hidden when 0 or absent. */
  badge?: number;
}

export const tabDomId = (idPrefix: string, id: string) => `${idPrefix}-${id}`;

export function Tabs({ tabs, selected, onSelect, label, idPrefix, panelId, className }: {
  tabs: TabItem[];
  selected: string;
  onSelect(id: string): void;
  /** Accessible name of the tab list. */
  label: string;
  idPrefix: string;
  panelId: string;
  className?: string;
}) {
  const onKeyDown = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === selected);
    if (i < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onSelect(tabs[next].id);
    document.getElementById(tabDomId(idPrefix, tabs[next].id))?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className={className ? `tabs ${className}` : 'tabs'} onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t.id}
          id={tabDomId(idPrefix, t.id)}
          role="tab"
          type="button"
          aria-selected={t.id === selected}
          aria-controls={panelId}
          tabIndex={t.id === selected ? 0 : -1}
          onClick={() => onSelect(t.id)}
        >
          {t.label}
          {t.badge ? (
            <span className="tab-badge">
              <span aria-hidden="true">{t.badge}</span>
              <span className="visually-hidden"> ({t.badge} new)</span>
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
