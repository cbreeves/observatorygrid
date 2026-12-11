---
id: T-144
title: Moderation removal and account erasure delete analysis rows
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-144: Moderation removal and account erasure delete analysis rows

## Goal
When a response's files are removed by moderation, or the observer's account is erased, its `ANALYSIS#` rows (which contain file and entry names) are deleted too.

## Background
Source: T-082 #3. Decided by the human (2026-12-10): yes, delete them. Today `docs/design/frame-analysis.md` ("Results") says "Rows stay in the table until the request is deleted." Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Moderation removal stops any running execution (as now), then deletes the response's `ANALYSIS#` rows and any photometry results that name files.
2. The erasers delete the same for an erased observer's responses (submitted ones included), with the roles' IAM least privilege (rule 3).
3. Check the Privacy Policy and Terms (`site/src/legal/`) still describe what's kept accurately; if the legal text needs a change, set `blocked` with the proposed wording for the human.
4. Update `frame-analysis.md` and `request-responses.md`; tests including failure paths.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] Rows deleted on removal and erasure; docs updated; tests; `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
