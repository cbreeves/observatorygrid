---
id: T-042
title: Hide Cognito's provider groups from role editing
milestone: M7 Follow-ups
status: todo
depends: [T-038]
size: S
model: sonnet
human_input: none
---
# T-042: Hide Cognito's provider groups from role editing

## Goal
Cognito's automatic provider groups (`<pool-id>_Facebook`, `_Google`, `_SignInWithApple`) are not shown or editable as roles, and saving a user's roles never removes them.

## Background
T-009 follow-up. Cognito puts every federated user in a group named `<user-pool-id>_<Provider>`. They show up in the Users tab as roles an admin can untick, in the Roles list, and in audit `before`/`after` role lists. Removing one has unclear effects on federated sign-in.

## Scope
1. API (`api/src/handlers/admin.ts`): one helper recognises provider groups (`^<pool id>_(Facebook|Google|SignInWithApple|.+)$` using the configured pool id from `lib/config.ts`, not a hard-coded id).
   - `GET /api/admin/roles` leaves them out.
   - `GET /api/admin/users/{sub}` returns them separately (`providerGroups`), not in `roles`.
   - `PUT /api/admin/users/{sub}/roles` ignores them in the request and **never removes** a user's provider groups; asking to add or remove one is 400.
   - Role create/delete refuses provider-group names.
   - Audit `before`/`after` role lists exclude them.
2. Site Users tab: show provider groups as read-only text ("Signs in with Facebook"), not as role checkboxes.
3. Tests for each rule in Scope 1 (including a save that would have dropped `…_Facebook`), and the UI test.

## Out of scope
- Changing how federated users are created.

## Acceptance criteria
- [ ] Provider groups never appear as roles and can't be removed through the admin API (tests).
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log
