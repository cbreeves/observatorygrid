---
id: T-042
title: Hide Cognito's provider groups from role editing
milestone: M7 Follow-ups
status: done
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
- [x] Provider groups never appear as roles and can't be removed through the admin API (tests).
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
npm --prefix site test
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-09: Added `providerOf` helper in `api/src/handlers/admin.ts` (pool id from the configured `userPoolId` dependency, i.e. `lib/config.ts`; matches `<pool id>_<anything>`). `GET roles` omits provider groups; `GET users/{sub}` returns `providerGroups` separately; `PUT users/{sub}/roles` ignores provider groups the user already has, never removes them (omission included), and answers 400 `provider_group` when asked to add one; role create/describe/delete/permissions answer 400 for provider-group names; audit before/after contain roles only. Users tab shows "Signs in with <Provider>" read-only. Tests added in `api/test/admin.test.ts` and `site/src/admin/admin.test.tsx`.
  - Verify: `npm --prefix api test` (379 pass), `npm --prefix site test` (171 pass), `tools/ci.sh` (CI OK).
  - Deviation/interpretation: "asking to remove" can only happen by omission in a roles list, which is treated as "leave alone"; listing an already-held provider group is ignored rather than 400.
