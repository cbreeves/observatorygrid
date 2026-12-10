---
id: T-090
title: Help content and tips: getting started, your data and privacy, becoming a researcher
milestone: M12 Help and keyboard
status: done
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
- [x] Scope 1–4.
- [x] `npm --prefix site run lint:css` passes.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
npm --prefix site run lint:css
tools/ci.sh
```

## Follow-ups
- Help content states there is no self-service recovery for a lost authenticator app (email the privacy contact); a recovery feature would need its own ticket and an article update.
- `/terms` and `/privacy` pages use a plain `h1`, so they have no Help link; moving them to `PageHeader` would give them one.

## Progress log

- 2026-12-09: Added four articles (`getting-started`, `securing-your-account`, `your-data-and-privacy`, `becoming-a-researcher`, the last behind the `researchers` feature) in `site/src/help/articles/`, registered with routes `/register`, `/signin`, `/profile` (two articles; the first opens) and `/researcher`. Added 17 glossary entries and `tip` props on Register, Sign-in, Profile, MFA, Delete account and the researcher application (`FieldGroup` gained `tip`). Register and Sign-in now use `PageHeader` and Profile shows `HelpLink`, so each page has its Help link. New `site/src/help/content.test.tsx`: routes have articles, glossary definitions ≤ 200 characters with existing articles/anchors, every `tip`/`term` key used in source exists, article links resolve, each article has no axe violations. Tab-order expectations in `pages/keyboard.test.tsx` and `researcher/keyboard.test.tsx` now include the ⓘ buttons (tip before its control).
- Deviation: `help/index.ts` added to the `ALLOWED` list in `features/access.test.tsx`: the article registry declares each article's `access` feature by name (design `help.md` §4), enforced by `canSee()`; not a visibility check of its own.
- Verification: `npm --prefix site test` 230 passed; `npm --prefix site run lint:css` clean; `tools/ci.sh` CI OK.
