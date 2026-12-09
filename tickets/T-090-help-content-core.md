---
id: T-090
title: Help content and tips: getting started, your data and privacy, becoming a researcher
milestone: M12 Help and keyboard
status: todo
depends: [T-088]
size: M
model: sonnet
human_input: none
---
# T-090: Help content and tips: getting started, your data and privacy, becoming a researcher

## Goal
Users can learn how to sign up, sign in, secure their account, manage or delete their data, and apply to become a researcher, from tips on each field and articles linked from each page.

## Background
Design: `docs/design/help.md` §3, §4. Facts must match the app and the published Privacy Policy, Terms and Researcher Privacy Notice (`site/src/legal/`); link to them rather than restating legal text. Plain, short sentences; desktop screenshots are not needed. CC BY 4.0 (original documentation).

## Scope
1. Articles: Getting started (creating an account, social sign-in, email verification, signing in), Securing your account (MFA, recovery), Your data and privacy (what's stored, usage counting, deleting your account and what it removes), Becoming a researcher (who should apply, what reviewers check, what observers see, after a decision).
2. Glossary entries and `tip` props on the fields of Register, Sign-in, Profile, MFA, Delete account and the researcher application.
3. `routes` set so each page's Help link opens its article.
4. Tests: every listed route has an accessible article; every `tip` key exists; articles render without axe violations.

## Out of scope
- Admin articles (T-091); feature articles (T-093–T-097).

## Acceptance criteria
- [ ] Scope 1–4.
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
