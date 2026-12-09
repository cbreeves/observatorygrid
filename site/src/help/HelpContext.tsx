// SPDX-License-Identifier: Apache-2.0
// Help state: which article the side panel shows, which articles this visitor may see, and the
// element to give focus back to when the panel closes (docs/design/help.md §4).
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useAccessState } from '../features/access';
import { accessibleArticles, articlesForRoute, type HelpArticle } from '.';

interface HelpState {
  /** Articles the visitor may see (empty while help is off). */
  articles: HelpArticle[];
  /** Those that list the current page. */
  forPage: HelpArticle[];
  openId: string | null;
  anchor: string | null;
  open: (id: string, opts?: { anchor?: string; opener?: HTMLElement | null }) => void;
  close: () => void;
  /** Where focus returns on close. */
  opener: React.RefObject<HTMLElement | null>;
}

const Ctx = createContext<HelpState | null>(null);

/** Null outside a provider (primitives rendered on their own): no Help links, no panel. */
export const useHelp = () => useContext(Ctx);

export function HelpProvider({ children }: { children: ReactNode }) {
  const access = useAccessState();
  const { pathname } = useLocation();
  const articles = useMemo(() => accessibleArticles(access), [access.ready, access.signedIn, access.permissions, access.features]); // eslint-disable-line react-hooks/exhaustive-deps
  const forPage = useMemo(() => articlesForRoute(pathname, articles), [pathname, articles]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const open = useCallback<HelpState['open']>(
    (id, opts) => {
      if (!articles.some((a) => a.id === id)) return; // never render an article the visitor can't see
      if (opts?.opener !== undefined) opener.current = opts.opener;
      setAnchor(opts?.anchor ?? null);
      setOpenId(id);
    },
    [articles],
  );
  const close = useCallback(() => setOpenId(null), []);

  // An article that stops being accessible (sign-out, flag off) closes the panel.
  const shown = openId && articles.some((a) => a.id === openId) ? openId : null;
  const value = useMemo(() => ({ articles, forPage, openId: shown, anchor, open, close, opener }), [articles, forPage, shown, anchor, open, close]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
