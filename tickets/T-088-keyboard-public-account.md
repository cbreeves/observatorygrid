---
id: T-088
title: Keyboard and axe fixes with tests: public pages, sign-in, register, profile, MFA, account deletion, researcher application
milestone: M12 Help and keyboard
status: todo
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
- [ ] Scope 1–3.
- [ ] `npm --prefix site run lint:css` passes.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
-

## Progress log
