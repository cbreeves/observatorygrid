// SPDX-License-Identifier: Apache-2.0
// Keyboard rules 2 and 3 (docs/design/ui.md "Keyboard and focus"): the skip link, and focus moving
// to the page's h1 when the route (path) changes.
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router';

export const MAIN_ID = 'main';

/** The first focusable element: jumps past the navigation to the page content. */
export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      className="skip-link"
      onClick={(e) => {
        const main = document.getElementById(MAIN_ID);
        if (!main) return;
        e.preventDefault();
        main.focus();
        main.scrollIntoView?.();
      }}
    >
      Skip to main content
    </a>
  );
}

/** Moves focus to the main region's h1 after a path change (not on first load). Pages that load lazily get it once the h1 appears. */
export function RouteFocus() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const focusHeading = () => {
      const h1 = document.querySelector<HTMLElement>(`#${MAIN_ID} h1`);
      if (!h1) return false;
      h1.tabIndex = -1;
      h1.focus();
      return true;
    };
    if (focusHeading()) return;
    const observer = new MutationObserver(() => {
      if (focusHeading()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const stop = setTimeout(() => observer.disconnect(), 3000);
    return () => {
      observer.disconnect();
      clearTimeout(stop);
    };
  }, [pathname]);
  return null;
}
