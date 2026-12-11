---
id: T-092
title: Review help content and walk the app by keyboard; turn on help (human)
milestone: M12 Help and keyboard
status: todo
depends: [T-090, T-091]
size: S
human_input: required
---
# T-092: Review help content and walk the app by keyboard; turn on help (human)

## Goal
The help text is accurate and approved, the app is usable by keyboard alone, and help is turned on.

## Background
Design: `docs/design/help.md`. Also read the browser-only notes in T-088's and T-089's progress logs.

## Scope
1. Deploy the site (`python3 infrastructure/deploy.py site`), with `help` on for your test accounts only.
2. Read every article (as a user and as an admin), including the feature help: equipment, imaging trains, sites and profile (T-093); finding and committing to requests (T-094); creating requests and the admin Requests tab (T-095); responding, the Observation License and uploading (T-096), with its wording checked against the final license; reading the analysis (T-097); photometry and light curves (T-107, once done); contacting us and the admin Inbox (T-113); platform costs (T-117). Edit wording if needed and commit, or note changes below for a follow-up ticket.
3. Keyboard-only walkthrough (no mouse): register/sign in, profile, MFA, researcher application, every Admin tab and dialog, help panel and center.
   - [ ] Skip link works; focus lands on the heading after navigation.
   - [ ] Tab order matches reading order everywhere; focus ring always visible.
   - [ ] Tips open on focus, close with Escape.
   - [ ] Dialogs trap focus and return it.
4. Turn `help` on for everyone; record results below; `tools/tickets/tickets.py set T-092 done`.

## Out of scope
- Changing features: note problems below for follow-up tickets.

## Acceptance criteria
- [ ] Content approved; walkthrough passes; flag on.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
