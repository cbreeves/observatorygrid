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
    expect(RESEARCHER_NOTICE.version.endsWith('-draft')).toBe(true);
    const { unmount } = view('2026-12-draft');
    expect(screen.getByText(/Draft, not yet in effect/)).toBeTruthy();
    unmount();
    view('2027-01');
    expect(screen.queryByText(/Draft, not yet in effect/)).toBeNull();
  });
});
