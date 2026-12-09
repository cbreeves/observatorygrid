// SPDX-License-Identifier: Apache-2.0
// An ⓘ button after a label or term (docs/design/help.md §3). Opens on hover and on keyboard focus or
// tap, closes with Escape and on blur, stays open while the pointer is over it or its text
// (WCAG 1.4.13), and is linked with aria-describedby. Text comes from the glossary.
import { useId, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { glossaryEntry, type GlossaryKey } from '../help/glossary';
import { useHelp } from '../help/HelpContext';

export function Tip({ term }: { term: GlossaryKey }) {
  const entry = glossaryEntry(term);
  const id = useId();
  const help = useHelp();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = (hover || focus || pinned) && !dismissed;
  const more = entry.article && help?.articles.some((a) => a.id === entry.article) ? entry.article : null;

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || !open) return;
    e.stopPropagation();
    setDismissed(true);
    setPinned(false);
    // Focus inside the text goes back to the button.
    if (e.target !== e.currentTarget.querySelector('button')) e.currentTarget.querySelector('button')?.focus();
  };
  const onBlur = (e: FocusEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setFocus(false);
    setPinned(false);
    setDismissed(false);
  };

  return (
    <span
      className="tip"
      onMouseEnter={() => { setHover(true); setDismissed(false); }}
      onMouseLeave={() => { setHover(false); setDismissed(false); }}
      onFocus={() => setFocus(true)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        className="tip-button"
        aria-describedby={id}
        onClick={() => { setDismissed(false); setPinned(true); }}
      >
        <span aria-hidden="true">ⓘ</span>
        <span className="visually-hidden">About {entry.term}</span>
      </button>
      <span id={id} role="tooltip" className="tip-text" hidden={!open}>
        <strong>{entry.term}.</strong> {entry.definition}
        {more && (
          <>
            {' '}
            <button type="button" className="link-button" onClick={(e) => help?.open(more, { anchor: entry.anchor, opener: e.currentTarget.closest('.tip')?.querySelector('button') })}>
              More in Help
            </button>
          </>
        )}
      </span>
    </span>
  );
}
