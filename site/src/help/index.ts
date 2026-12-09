// SPDX-License-Identifier: Apache-2.0
// The help article registry (docs/design/help.md §4). An article the visitor can't access is never
// listed, searched, linked or rendered: every consumer goes through accessibleArticles().
import { canSee, type Access, type AccessState } from '../features/access';
import { isHelpOn } from '../features/help';
import aboutHelp from './articles/about-help.html?raw';

export const AREAS = [
  'Getting started',
  'Your data and privacy',
  'Becoming a researcher',
  'Equipment',
  'Finding and committing to requests',
  'Creating requests',
  'Responding and uploading',
  'Reading the analysis',
  'Administration',
] as const;

export type HelpArea = (typeof AREAS)[number];

export interface HelpArticle {
  id: string;
  title: string;
  area: HelpArea;
  summary: string;
  keywords: string[];
  /** The pages (exact paths) this article helps with: they get a Help link. */
  routes: string[];
  /** The same rule as navigation items: feature flag and permission. */
  access?: Access;
  /** A trusted HTML fragment authored in this repository (CC BY 4.0). */
  html: string;
}

export const ARTICLES: HelpArticle[] = [
  {
    id: 'about-help',
    title: 'About help',
    area: 'Getting started',
    summary: 'How tips, the Help link and the help center work.',
    keywords: ['tips', 'help center', 'tooltip'],
    routes: ['/help'],
    html: aboutHelp,
  },
];

type State = AccessState & { ready: boolean };

/** The articles this visitor may see: none while the help flag is off or the visitor isn't known yet. */
export function accessibleArticles(state: State, articles: HelpArticle[] = ARTICLES): HelpArticle[] {
  if (!state.ready || !isHelpOn(state)) return [];
  return articles.filter((a) => canSee(a.access, state));
}

export function articlesForRoute(path: string, list: HelpArticle[]): HelpArticle[] {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return list.filter((a) => a.routes.includes(p));
}

const plain = (html: string) => html.replace(/<[^>]*>/g, ' ');

/** Client-side search over title, summary, keywords and text; every word must match somewhere. */
export function searchArticles(query: string, list: HelpArticle[]): HelpArticle[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return list;
  return list.filter((a) => {
    const hay = [a.title, a.summary, a.keywords.join(' '), plain(a.html)].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Turns links to articles the visitor can't see into plain text, and returns the HTML to render. */
export function renderableHtml(article: HelpArticle, visibleIds: ReadonlySet<string>): string {
  return article.html.replace(/<a\b[^>]*\bdata-help="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (all, id: string, text: string) =>
    visibleIds.has(id) ? all : text,
  );
}
