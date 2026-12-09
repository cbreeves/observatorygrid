---
id: T-117
title: Help: platform costs
milestone: M15 Platform costs
status: todo
depends: [T-116, T-087]
size: S
model: sonnet
human_input: none
---
# T-117: Help: platform costs

## Goal
The costs page explains itself with tips and an article.

## Background
Help design: `docs/design/help.md`. Feature design: `docs/design/platform-costs.md`. The article carries the `costs` flag in `access`.

## Scope
1. Article: Platform costs (where the numbers come from, why this month is an estimate, credits and tax, what each common service does for the platform, what per-user and per-visit mean).
2. Tips: net billed, credits, estimated, per 1,000 visits; `routes` for `/costs`.
3. Tests: access, tip keys, tab order and axe.

## Out of scope
- Changing the feature.

## Acceptance criteria
- [ ] Scope 1–3.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
