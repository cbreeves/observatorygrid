---
id: T-017
title: Researcher applications: table, validation and applicant API
milestone: M3 Researchers
status: done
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
- [x] Table, function, routes, throttles and IAM as above; cfn-lint clean.
- [x] Applicant API and rules as above, with the tests in Scope 6.
- [x] Eraser and bootstrap seeds, with tests.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/.venv/bin/python -I -m unittest discover -s tests/python -t tests/python -p 'test_deploy_bootstrap.py'
tools/ci.sh
```

## Follow-ups
- **T-018 must follow the storage contract** in `api/src/handlers/researcher.ts` (header comment): decisions go in `APP#…#D#<at>` items (`at`, `decision` = `approve` | `reject` | `resubmission`, `resubmission`, `message`, `note`, `reviewerSub`); the application item gets `status`/`statusKey`, `resubmission` (`{option:'edit'}` | `{option:'after', after}` | `{option:'banned'}`) and `decidedAt`; and a decision on a pending application deletes the `OPEN` marker in the same transaction (otherwise the user stays "pending" for new submissions).
- T-018: erasing a *reviewer* must pseudonymize `reviewerSub` in other users' `D#` items (design §6); it needs a sparse index on `reviewerSub` or similar, and `AuthRole` a matching rewrite permission.
- `readJson` in `api/src/lib/http.ts` caps bodies at 8192 characters. A form with every long field at its maximum is about 5,600 characters of JSON, so it fits, but heavy quoting/escaping could approach the cap. Consider a per-route limit if T-021 sees 413s.
- `UsageReadFunction`'s `FUNCTION_NAMES` doesn't list `ResearcherFunction` yet, so its Lambda metrics aren't shown on the usage page.
- `deploy.py api` has no option for `ResearcherNoticeVersion`; when T-023 approves the notice (a version without `-draft`), the parameter's default or a `--researcher-notice-version` option needs updating along with the README.

## Progress log

### 2026-12-09
- The earlier interrupted run left no changes on the branch; implemented from scratch. Dependencies T-002, T-003, T-004 and T-010 are `done`; T-020 is not merged, so `ResearcherNoticeVersion` defaults to `2026-12-draft`.
- `api/src/lib/researcher-application.ts`: the form's validation (§2): lengths, enumerations (stable ids with their labels, exported for T-021), ISO 3166-1 alpha-2 countries, the independent-researcher rule, `https://` URLs, ORCID ISO 7064 11,2, ≤ 3 links, ≥ 1 research area, no control characters. All field errors are returned at once. Also the lifecycle rules (§3) as pure functions: `canSubmitNew`, `canEdit`, `canSubmitAfter`, `isBanned`, `nextSteps`. Bans and waiting periods come from the latest *rejected* application.
- `api/src/handlers/researcher.ts`: the four applicant routes (`authenticated`). "One pending at most" is made atomic with an `OPEN` marker item, written in the same transaction as the application. `PUT` writes version n+1 and keeps the old one as `APP#…#V#<n>`, conditional on the rejected version that was read still allowing edits. Withdraw is conditional on status and version. Submissions also need `noticeVersion` = `RESEARCHER_NOTICE_VERSION` (409 `notice_changed` otherwise; stored with `noticeAcceptedAt` per version) and `confirmAccurate: true` (the second checkbox of §2). The applicant's name from the profile is kept on the application for the reviewers' queue. `GET` returns the applicant's name and email, the current application with the reviewer's message if rejected, the next-step flags and history. It returns decisions as `{at, decision, resubmission, message}` only, never `note` or `reviewerSub`. Usage events `researcher.applied` and `researcher.resubmitted`.
- `infrastructure/api.yaml`: `ApplicationsTable` (pk/sk; sparse GSIs `queue` on statusKey+submittedAt and `by-id` on id; data key, PITR 30 days, Retain, deletion protection), `ResearcherFunction`, its log group, role (applications read/write and index Query, profile `GetItem`, usage counter, KMS via DynamoDB), integration, invoke permission, the four routes with `JweAuthorizer`, and stage throttles (burst 5, rate 1) on POST, PUT and withdraw. The `ResearcherNoticeVersion` parameter and the `ApplicationsTableName` output. `AuthRole` gets `Query` and `DeleteItem` on `ApplicationsTable`, limited to `USER#*` leading keys, and `AuthFunction` gets `APPLICATIONS_TABLE`. No wildcard actions or resources.
- Erasure: a new `researcher-applications` eraser (before `cognito-user`) deletes every `USER#<sub>` item. `test/erasure.test.ts` now covers its order, the end state, that another user's application is untouched, and a retry after a failure part-way.
- Bootstrap: creates the Cognito groups `admin` and `researcher`, `PERM#researcher`, `PERM#researchers:review`, the grants `researcher → researcher` and `admin → researchers:review`, and maps the applicant routes to `authenticated`. Tests and `infrastructure/README.md` updated (rule 6).
- Verification: `npm --prefix api test`: 240 pass, 0 fail (new: `researcher-application.test.ts` with 35 tests and `researcher.test.ts` with 29). `python -I -m unittest … test_deploy_bootstrap.py`: 11 tests OK. `tools/ci.sh`: CI OK (typecheck, tests, bundle with `dist/researcher`, site build and tests, cfn-lint, Python tests).
- Deviations: none from the scope. Two small additions that follow the design: the throttle also covers `POST …/withdraw`, and `ResearcherRole` already has `Query` on the two GSIs for T-018. Nothing was deployed. After deploying, the human runs `deploy.py api`, then `deploy.py authz-bootstrap --admin-email …` (planned in T-024).
