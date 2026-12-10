// SPDX-License-Identifier: Apache-2.0
// /help (areas and search) and /help/:id (one article). Only articles the visitor may see exist here.
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import ContactLink from '../features/ContactLink';
import { Field, PageHeader, Stack } from '../ui';
import { usePageTitle } from '../usePageTitle';
import { useHelp } from './HelpContext';
import { AREAS, renderableHtml, searchArticles } from '.';
import NotFound from '../components/NotFound';

export function HelpCenter() {
  usePageTitle('Help');
  const help = useHelp();
  const [query, setQuery] = useState('');
  const articles = help?.articles ?? [];
  const found = searchArticles(query, articles);
  const searching = query.trim() !== '';
  return (
    <Stack gap={4}>
      <PageHeader title="Help" description="Guides for ObservatoryGrid." />
      <Field id="help-search" label="Search help">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
      </Field>
      {searching && found.length === 0 && <p className="muted" role="status">No articles match “{query.trim()}”.</p>}
      <p className="muted">Can't find what you need? <ContactLink label="Contact us" /></p>
      {AREAS.map((area) => {
        const list = found.filter((a) => a.area === area);
        if (list.length === 0) return null;
        return (
          <section key={area} aria-labelledby={`area-${AREAS.indexOf(area)}`}>
            <h2 id={`area-${AREAS.indexOf(area)}`}>{area}</h2>
            <ul>
              {list.map((a) => (
                <li key={a.id}>
                  <Link to={`/help/${a.id}`}>{a.title}</Link>
                  <span className="muted"> – {a.summary}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </Stack>
  );
}

export function HelpArticlePage() {
  const { id } = useParams();
  const help = useHelp();
  const article = help?.articles.find((a) => a.id === id);
  usePageTitle(article?.title ?? '');
  if (!help || !article) return <NotFound />;
  const html = renderableHtml(article, new Set(help.articles.map((a) => a.id)));
  return (
    <Stack gap={4}>
      <PageHeader title={article.title} description={article.summary} actions={<Link to="/help">All help</Link>} />
      {/* Trusted HTML fragment authored in this repository. */}
      <div className="help-article" dangerouslySetInnerHTML={{ __html: html }} />
    </Stack>
  );
}
