import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, test } from 'vitest';
import ResearcherPrivacy from './ResearcherPrivacy';
import { OBSERVER_VISIBLE_FIELDS, REVIEWER_ONLY_FIELDS, RESEARCHER_NOTICE } from './researcherNotice';

const view = (version?: string) =>
  render(
    <MemoryRouter>
      <ResearcherPrivacy version={version} />
    </MemoryRouter>,
  );

describe('ResearcherPrivacy', () => {
  afterEach(cleanup);
  test('renders and lists every observer-visible and reviewers-only field', () => {
    view();
    expect(screen.getByRole('heading', { level: 1, name: 'Researcher Privacy Notice' })).toBeTruthy();
    const observer = screen.getByRole('list', { name: 'Fields shown to observers' });
    for (const f of OBSERVER_VISIBLE_FIELDS) expect(observer.textContent).toContain(f);
    const reviewers = screen.getByRole('list', { name: 'Fields shown to reviewers only' });
    for (const f of REVIEWER_ONLY_FIELDS) expect(reviewers.textContent).toContain(f);
    expect(OBSERVER_VISIBLE_FIELDS).toHaveLength(13);
    expect(screen.getByText(/no directory or search of researchers/)).toBeTruthy();
  });

  test('shows the draft banner for a -draft version, not otherwise', () => {
    // The shipped notice is approved (T-023): not a draft, and dated.
    expect(RESEARCHER_NOTICE.version.endsWith('-draft')).toBe(false);
    expect(RESEARCHER_NOTICE.effective).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const { unmount } = view('2026-12-draft');
    expect(screen.getByText(/Draft, not yet in effect/)).toBeTruthy();
    unmount();
    view('2027-01');
    expect(screen.queryByText(/Draft, not yet in effect/)).toBeNull();
  });
});

test('the API template defaults to the same notice version as the site', () => {
  // The API refuses applications that accepted another version, so a mismatch rejects every application.
  // Vitest runs from site/ (npm --prefix site test); jsdom's import.meta.url is not a file URL.
  const template = readFileSync(resolve(process.cwd(), '../infrastructure/api.yaml'), 'utf8');
  const param = /^  ResearcherNoticeVersion:\n(?:    .*\n)*?    Default: (\S+)$/m.exec(template);
  expect(param?.[1]).toBe(RESEARCHER_NOTICE.version);
});
