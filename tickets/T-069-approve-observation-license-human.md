---
id: T-069
title: Approve the Observation License, Terms and Privacy text for responses (human)
milestone: M10 Request responses
status: todo
depends: []
size: S
human_input: required
---
# T-069: Approve the Observation License, Terms and Privacy text for responses (human)

## Goal
The Observation License that observers grant on submitting imagery, and the Terms and Privacy Policy text describing hosting, are approved before responses are turned on.

## Background
Design: `docs/design/request-responses.md` §9 (draft license, Terms section, Privacy Policy row, `LICENSING.md` addition) and §2 (decisions: two grants, warn-only headers, deletion keeps files anonymized, one-year retention, quotas). The license is a legal instrument: legal review is recommended before approving. T-077 applies the approved text. Also approve the analysis credit line shown at the license step (`docs/design/frame-analysis.md` §7, credits in §5) and the Privacy Policy sentence about measuring frames (§9.3).

## Scope
1. Read `docs/design/request-responses.md` §2, §8 (retention, erasure) and §9.
2. Have the license reviewed if you can (non-commercial definition, transferability, the institution as grantee, the ObservatoryGrid grant, the warranty disclaimer, governing law if wanted).
3. Edit the wording in §9 if needed (bump the license version if the text changes after any build used it), and commit it.
4. Record the approval below, then `tools/tickets/tickets.py set T-069 done`.

## Out of scope
- Changing the feature's design (record changes as follow-ups).

## Acceptance criteria
- [ ] §9.1–§9.4 and the analysis credit line approved (as is, or edited).

## Verify
```bash
# review docs/design/request-responses.md §9
```

## Follow-ups
-

## Progress log
