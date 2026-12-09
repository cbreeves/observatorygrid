// SPDX-License-Identifier: Apache-2.0
// Form error messages for keyboard users (docs/design/ui.md "Keyboard and focus", rule 8).
import { useEffect, useRef, type ReactNode } from 'react';

/**
 * An error shown after a submit: announced as an alert, and focused when it appears so keyboard and
 * screen-reader users land on it (it is not a tab stop; `tabIndex={-1}`).
 */
export function ErrorNote({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <p ref={ref} className="error" role="alert" tabIndex={-1}>
      {children}
    </p>
  );
}

export interface ErrorSummaryItem {
  /** The invalid control's id (or, for a group of checkboxes, the group's id as given to FieldGroup). */
  id: string;
  message: ReactNode;
  /** The field's label, shown before the message. */
  label: ReactNode;
}

function target(id: string): HTMLElement | null {
  const el = document.getElementById(id);
  if (el) return el;
  // A FieldGroup has no element with its id: its error span is `${id}-error`; go to the first input in that fieldset.
  return document.getElementById(`${id}-error`)?.closest('fieldset')?.querySelector<HTMLElement>('input') ?? null;
}

/** A list of the form's problems at the top, each linking to its field. Does not take focus itself (the first invalid field does). */
export function ErrorSummary({ items }: { items: ErrorSummaryItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="error-summary" aria-labelledby="error-summary-title">
      <h2 id="error-summary-title">There {items.length === 1 ? 'is a problem' : 'are problems'} with your answers</h2>
      <ul>
        {items.map((it) => (
          <li key={it.id}>
            <a
              href={`#${it.id}`}
              onClick={(e) => {
                const el = target(it.id);
                if (!el) return;
                e.preventDefault();
                el.focus();
              }}
            >
              {it.label}
            </a>
            : {it.message}
          </li>
        ))}
      </ul>
    </section>
  );
}
