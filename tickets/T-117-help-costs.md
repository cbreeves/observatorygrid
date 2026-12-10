---
id: T-117
title: Help: platform costs
milestone: M15 Platform costs
status: done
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
- [x] Scope 1–3.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
- 2026-12-10: Added article `site/src/help/articles/platform-costs.html` (area Getting started; access `costs` flag + `authenticated`, matching the nav item; routes `/costs`), registered in `help/index.ts`. Added glossary tips `cost-net-billed`, `cost-credits`, `cost-estimated`, `cost-per-thousand-visits` and placed them on `CostsPage`. New `help/costs-help.test.tsx` (access, tip keys/anchors, tab order, axe); updated the existing tab-order expectation in `costs/costs.test.tsx` for the new tip buttons. `npm --prefix site test`: 394 passed. `tools/ci.sh`: CI OK.
- Note: the article is reviewed by the human with the other help content before the `help` flag goes on (T-092). No new area was added to help.md's list; the article sits under Getting started.
