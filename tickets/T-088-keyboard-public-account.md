---
id: T-088
title: Keyboard and axe fixes with tests: public pages, sign-in, register, profile, MFA, account deletion, researcher application
milestone: M12 Help and keyboard
status: done
depends: [T-087]
size: M
model: sonnet
human_input: none
---
# T-088: Keyboard and axe fixes with tests: public pages, sign-in, register, profile, MFA, account deletion, researcher application

## Goal
Every non-admin screen has a sensible tab order and no axe violations, proven by tests.

## Background
Rules: `docs/design/help.md` §5 (now in `ui.md`). Screens: `site/src/pages/`, `site/src/components/` (Header, Footer, BlogNav, PostPage, MfaPanel, DeleteAccountPanel), `site/src/researcher/`.

## Scope
1. For each screen and its main states (empty, filled, errors, dialog open): fix DOM order, labels, focus on errors (error summary), and dialogs.
2. Tests: `expectTabOrder` with the intended order written out, and `expectNoAxeViolations`, per screen state.
3. List anything that needs a real browser to judge (focus ring visibility, sticky header overlap) in the progress log for T-092.

## Out of scope
- Admin (T-089); help content (T-090).

## Acceptance criteria
- [x] Scope 1–3.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
- `site/src/posts/federating-cognito-with-social-providers.html` has a table with an empty `<th></th>` (axe `empty-table-header`, minor). Posts are not ours to edit here (rule 7); that post's axe test allows that one rule for that one post. The author could add header text or use `<td>`.

## Progress log

- 2026-12-09: Reviewed the worktree (no earlier changes were present). Added `site/src/pages/keyboard.test.tsx` (landing, shell with skip link/header/footer signed in and out, every blog post, not-found, sign-in incl. forgot/reset/social error, register details/confirm, profile, MFA idle/enrol/disable/social, account deletion closed/open/MFA) and `site/src/researcher/keyboard.test.tsx` (empty form with the full tab order, empty submit with summary and focus, server error, pending and withdraw confirm, approved, rejected, load error), each with `expectTabOrder` and `expectNoAxeViolations`.
  Fixes: new `ErrorNote` (alert that takes focus when shown; not a tab stop) and `ErrorSummary` (links to each invalid field) in `site/src/ui/ErrorNote.tsx`, with CSS; used in SignIn, Register, Profile, MfaPanel, DeleteAccountPanel, ResearcherPage and ApplicationForm (summary at the top of the form; the first invalid field keeps focus). DeleteAccountPanel: opening moves focus to the confirm field, Cancel returns it to the opener. `expectNoAxeViolations` takes an optional list of accepted rule ids (used once, see Follow-ups).
  Verify: `npm --prefix site test` 203 passed; `npm --prefix site run lint:css` clean; `tools/ci.sh` passed.
  Needs a real browser (for T-092): focus ring visibility on every control and on Group backgrounds; the sticky header covering a focused field or the error summary when scrolled into view; the skip link's visible position on focus; colour contrast of `.error-summary` and `.error` text (axe contrast is off in jsdom); whether focusing the error note after a failed submit scrolls it into view; Tab scrolling through the long researcher form.
