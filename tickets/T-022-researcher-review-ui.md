---
id: T-022
title: Admin UI Researchers tab
milestone: M3 Researchers
status: todo
depends: [T-018, T-008, T-026]
size: M
model: sonnet
human_input: none
---
# T-022: Admin UI Researchers tab

## Goal
Reviewers work through researcher applications in the admin UI: a queue, a detail view, and approve or reject with a resubmission option and optional messages.

## Background
Design: `docs/design/researcher-applications.md` §8 (Researchers tab) and §3. Register the tab in the navigation registry (T-026, `docs/design/feature-flags.md` §5) with `access: { feature: 'researchers', permission: 'researchers:review' }`, and the header's pending count with the same access. No direct permission or flag checks. API from T-018; admin shell and tab pattern from T-008. The tab is shown to users with `researchers:review`, with or without `admin`.

## Scope
1. **Header:** a pending count for users with `researchers:review` (fetched on load, and after each decision).
2. **Queue:** status filter, oldest pending first; name, institution, position and waiting time; paginated.
3. **Detail:**
   - every answer, grouped as the form is, with 👁 / reviewers-only marked;
   - ORCID and links as links (new tab, `rel="noopener noreferrer"`);
   - account facts;
   - the notice version accepted;
   - version history, with what changed since the last rejection highlighted;
   - earlier applications and decisions with messages and internal notes.
4. **Decide:**
   - **Approve**, or **Reject** with the resubmission option (edit / after N days, default 30 / banned);
   - an optional message to the applicant, with a preview of the email it goes into (from T-019's template);
   - an optional internal note;
   - a confirmation dialog naming the effect ("Alice will become a researcher", "Bob can apply again from 8 January");
   - on a rejected application, **Change resubmission terms**;
   - your own application shows no decision buttons;
   - a 409 (someone else decided first, or a new version) reloads the application and says why.
5. **Tests (Vitest):**
   - tab and count visibility by permission;
   - each decision's request body and confirmation text;
   - no buttons on your own application;
   - the 409 path;
   - links opening safely.

## Acceptance criteria
- [ ] Tab as above, with the tests in Scope 5.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
