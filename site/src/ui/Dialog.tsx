// SPDX-License-Identifier: Apache-2.0
// The modal dialog primitive (docs/design/ui.md "Keyboard and focus", rule 4): traps focus,
// starts on `initialFocus` (default: the first focusable element), closes with Escape and
// returns focus to the element that opened it.
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

/** Focusable elements inside `root`, in DOM order (disabled, hidden and tabindex=-1 ones left out). */
export function focusableIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !el.hasAttribute('disabled') && el.tabIndex >= 0 && !el.closest('[hidden]'),
  );
}

export interface DialogProps {
  title: ReactNode;
  onClose(): void;
  /** Element to focus first; for destructive dialogs pass the safest button (Cancel). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** False while the dialog is busy: Escape then does nothing. */
  dismissible?: boolean;
  /** Buttons, shown in the footer. */
  footer?: ReactNode;
  children?: ReactNode;
  /** Class for the body wrapper. */
  bodyClassName?: string;
}

export function Dialog({ title, onClose, initialFocus, dismissible = true, footer, children, bodyClassName = 'dialog-body' }: DialogProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const target = initialFocus?.current ?? (box.current ? focusableIn(box.current)[0] : undefined) ?? box.current;
    target?.focus();
    return () => opener?.focus?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- runs once, on open

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (dismissible) onClose();
    } else if (e.key === 'Tab' && box.current) {
      const items = focusableIn(box.current);
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!first || !box.current.contains(active)) {
        e.preventDefault();
        (first ?? box.current).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div className="dialog-backdrop">
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id={titleId} className="dialog-title">{title}</h2>
        <div className={bodyClassName}>{children}</div>
        {footer && <div className="dialog-footer">{footer}</div>}
      </div>
    </div>
  );
}
