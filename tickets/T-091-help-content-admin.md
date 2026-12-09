---
id: T-091
title: Help content and tips: administration
milestone: M12 Help and keyboard
status: todo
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
