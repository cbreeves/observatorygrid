// SPDX-License-Identifier: Apache-2.0
// The help side panel: a non-modal complementary region. Focus moves to its heading on open and
// back to the opener on close (Escape or ✕). The page and its forms stay intact beside it.
import { useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { Link } from 'react-router';
import ContactLink from '../features/ContactLink';
import { Stack } from '../ui';
import { useHelp } from './HelpContext';
import { renderableHtml } from '.';

export function HelpPanel() {
  const help = useHelp();
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const openId = help?.openId ?? null;
  const article = help?.articles.find((a) => a.id === openId);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (article) {
      wasOpen.current = true;
      heading.current?.focus();
      const a = help?.anchor;
      if (a) body.current?.querySelector(`[id="${CSS.escape(a)}"]`)?.scrollIntoView?.();
    } else if (wasOpen.current) {
      wasOpen.current = false;
      help?.opener.current?.focus();
    }
  }, [article?.id, help?.anchor]); // eslint-disable-line react-hooks/exhaustive-deps

  const html = useMemo(
    () => (help && article ? renderableHtml(article, new Set(help.articles.map((a) => a.id))) : ''),
    [help, article],
  );
  if (!help || !article) return null;
  const others = help.forPage.filter((a) => a.id !== article.id);

  const onBodyClick = (e: MouseEvent<HTMLDivElement>) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-help]');
    if (!link) return;
    e.preventDefault();
    help.open(link.dataset.help!, { opener: undefined });
  };

  return (
    <aside
      id="help-panel"
      className="help-panel"
      aria-labelledby="help-panel-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          help.close();
        }
      }}
    >
      <Stack gap={3}>
        <div className="help-panel-head">
          <h2 id="help-panel-title" ref={heading} tabIndex={-1}>{article.title}</h2>
          <button type="button" className="button button-quiet button-sm" onClick={help.close} aria-label="Close help">✕</button>
        </div>
        {/* The fragment is trusted HTML authored in this repository, like site/src/posts. */}
        {/* eslint-disable-next-line */}
        <div ref={body} className="help-article" onClick={onBodyClick} dangerouslySetInnerHTML={{ __html: html }} />
        {others.length > 0 && (
          <nav aria-label="Related help">
            <ul>
              {others.map((a) => (
                <li key={a.id}><button type="button" className="link-button" onClick={() => help.open(a.id)}>{a.title}</button></li>
              ))}
            </ul>
          </nav>
        )}
        <Link to={`/help/${article.id}`} onClick={help.close}>Open in help center</Link>
        <p className="muted">Still stuck? <ContactLink onNavigate={help.close} label="Contact us" /></p>
      </Stack>
    </aside>
  );
}
