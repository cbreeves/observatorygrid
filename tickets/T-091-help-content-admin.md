---
id: T-091
title: Help content and tips: administration
milestone: M12 Help and keyboard
status: done
depends: [T-089]
size: M
model: sonnet
human_input: none
---
# T-091: Help content and tips: administration

## Goal
Admins can learn each Admin tab from tips and articles visible only to them.

## Background
Design: `docs/design/help.md` §4 (admin articles carry an admin access rule). Facts from `docs/design/authorization.md`, `feature-flags.md`, `usage-counting.md`, `researcher-applications.md`.

## Scope
1. Articles (admin-only): Users and roles, Permissions and exclusions, Routes, Feature flags (and propagation delay), Audit log (including pseudonymized entries), Usage, Reviewing researcher applications.
2. Glossary entries and tips on Admin fields and column headers.
3. Tests: a non-admin never sees, searches or opens these articles; tips keys exist; no axe violations.

## Out of scope
- Non-admin articles.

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
-

## Progress log
- 2026-12-09: Added seven admin-only articles in `site/src/help/articles/` (Users and roles, Permissions and exclusions, Routes, Feature flags with the ~10 s propagation delay, Audit log with pseudonymized entries, Usage, Reviewing researcher applications), registered in `help/index.ts` under Administration for `/admin`. Access: `admin` for five; `usage:read` for Usage; `researchers` flag + `researchers:review` for the review article. Added 20 glossary entries (and links from 5 existing ones) and tips on Admin column headers and fields (Permissions "Used by", Usage Views/Visits/Signed-in/4xx, Researchers Waiting, Routes Unmapped, Features state and delay, role exclusions, decision message/note/resubmission). New `help/admin-help.test.tsx`: non-admins, visitors and unready sessions never see, search or open them (not-found by URL); per-tab access; glossary articles/anchors exist. Existing tip-key and axe tests cover the new tips and articles.
  - Deviation: expected tab orders in `admin/keyboard.test.tsx` (5 tests) now include the new tip buttons (a stated consequence of adding tips, not a loosened check). Tips were not put on headings/legends, to keep their accessible names stable.
  - Verified: `npm --prefix site test` (272 passed), `npm --prefix site run lint:css`, `tools/ci.sh` (CI OK).
