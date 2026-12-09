---
id: T-047
title: Refuse admin for accounts that can't enrol MFA
milestone: M7 Follow-ups
status: todo
depends: [T-038, T-042]
size: S
model: sonnet
human_input: none
---
# T-047: Refuse admin for accounts that can't enrol MFA

## Goal
A social-only account (Google, Facebook or Apple sign-in, no password) can't be given admin, because it could never pass the admin MFA requirement. The admin API refuses with a clear reason, and the Users tab doesn't offer it.

## Background
T-009 follow-up; decided 2026-12-09: refuse (not warn). Admin routes require TOTP (`admin_needs_mfa` in the authorizer), which social-only accounts can't enrol. In T-009 a Facebook test account was put in `admin`, saw `/admin`, and had every admin call refused. Depends on T-042, which touches the same role-handling code.

## Scope
1. API (`api/src/handlers/admin.ts`): a user is **social-only** when Cognito reports `UserStatus` `EXTERNAL_PROVIDER`.
   - `PUT /api/admin/users/{sub}/roles`: 409 `social_only_admin` if the result would give the user `admin`, through role `admin` or any role whose grants include `admin`.
   - `PUT /api/admin/users/{sub}/permissions`: the same for a direct `admin` grant.
   - `PUT /api/admin/roles/{role}/permissions`: adding `admin` to a role with social-only members is 409, listing them (by email).
   - Message: "<email> signs in with <provider> only and can't set up two-factor authentication, which admin requires."
2. Users tab: for a social-only user, admin-granting roles and the `admin` grant are disabled, with that reason (the existing `locked` mechanism). Roles tab: the 409 is shown in the confirmation.
3. Tests: each refusal in Scope 1, a non-social user still allowed, the UI disables with the reason. Authorization changes need failure-path tests (CLAUDE.md rule 3).
4. `docs/design/authorization.md`: add the rule under "Rules that keep the system safe from its own data".

## Out of scope
- Users who already are social-only admins: list any in the log if a test fixture suggests it, but don't change accounts (no AWS).

## Acceptance criteria
- [ ] The three refusals and the UI behaviour exist, with tests; the design doc has the rule.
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
