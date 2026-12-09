---
id: T-017
title: Researcher applications: table, validation and applicant API
milestone: M3 Researchers
status: todo
depends: [T-002, T-003, T-004, T-010]
size: L
model: opus
human_input: none
---
# T-017: Researcher applications: table, validation and applicant API

## Goal
Signed-in users can submit, view, withdraw and (when a rejection allows it) edit and resubmit a researcher application. Each submission records the Researcher Privacy Notice version accepted.

## Background
Design: `docs/design/researcher-applications.md` §2 (fields, limits, which are 👁), §3 (lifecycle, rejection options), §5 (applicant routes and rules), §6 (table), §9 (notice versioning). Middleware is from T-002, the authorizer from T-003, bootstrap from T-004, and `eraseUser` from T-010.

## Scope
1. `infrastructure/api.yaml`:
   - `ApplicationsTable` as in §6 (GSIs `queue` and by-id; data key, PITR, Retain, deletion protection);
   - `ResearcherFunction` (`api/dist/researcher`, added to `api/build.mjs`), log group, integration, invoke permission;
   - the four applicant routes with `JweAuthorizer`, and tight throttles on `POST` and `PUT` in the stage's `RouteSettings`;
   - role: `ApplicationsTable` read/write, `GetItem` on `ProfileTable`, and the usage counter;
   - env: `APPLICATIONS_TABLE`, `PROFILE_TABLE`, `USAGE_TABLE` if present, `RESEARCHER_NOTICE_VERSION` (a template parameter, default the first version id from T-020, or `2026-12-draft` if T-020 hasn't merged).
2. `api/src/lib/researcher-application.ts`: field validation exactly as §2 (lengths, enumerations, the independent-researcher rule, `https://` URLs, ORCID checksum ISO 7064 11,2, at most 3 links, at least one research area), exported so T-021 can copy its rules into the form's tests. Also the state rules of §3 (`canSubmitNew`, `canEdit`, `canSubmitAfter`, ban), as pure functions.
3. `api/src/handlers/researcher.ts`, the applicant routes of §5:
   - one pending application at most;
   - submit is refused when banned (taken from the latest rejection, so withdrawing can't avoid it), during a waiting period, or when the user is already in `researcher` (from the authorizer's permissions);
   - `PUT` only when the last rejection is `edit`. It writes a new version and keeps the old one as `APP#…#V#<n>`;
   - `noticeVersion` must equal `RESEARCHER_NOTICE_VERSION` (409 otherwise), and is stored with `noticeAcceptedAt` per version;
   - `GET` returns the current application, any message to the applicant (never internal notes), the next-step flags, and the user's history;
   - usage events `researcher.applied` and `researcher.resubmitted`.
4. **Erasure:** an eraser in `eraseUser` that deletes all `USER#<sub>` items in `ApplicationsTable`, with its test. `AuthRole` gets `Query` and `DeleteItem` on the table for it.
5. **Bootstrap** (`deploy.py authz-bootstrap`), with its tests and README updated:
   - create the Cognito group `researcher`;
   - create `PERM#researcher` and `PERM#researchers:review`;
   - grant `researcher → researcher` and `admin → researchers:review`;
   - map the applicant routes to `authenticated`.
6. Tests:
   - every validation rule;
   - every lifecycle rule (one pending; ban survives withdrawal; waiting period; edit only when allowed; already a researcher);
   - notice version mismatch;
   - versions kept on resubmit;
   - internal notes never returned to the applicant;
   - erasure.

## Out of scope
The review API (T-018), emails (T-019) and the site (T-020, T-021).

## Acceptance criteria
- [ ] Table, function, routes, throttles and IAM as above; cfn-lint clean.
- [ ] Applicant API and rules as above, with the tests in Scope 6.
- [ ] Eraser and bootstrap seeds, with tests.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'
tools/ci.sh
```

## Follow-ups
-

## Progress log
