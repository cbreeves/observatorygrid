---
id: T-048
title: Harden the authorizer's MFA-status read policy
milestone: M7 Follow-ups
status: done
depends: []
size: S
model: sonnet
human_input: none
---
# T-048: Harden the authorizer's MFA-status read policy

## Goal
The authorizer's DynamoDB policy for reading MFA status can't be satisfied by a `GetItem` without a projection: `ForAllValues` on `dynamodb:Attributes` no longer matches vacuously.

## Background
T-003 follow-up; ticketing decided 2026-12-09. The `ReadMfaStatusOnly` statement in `infrastructure/api.yaml` limits the authorizer to reading the MFA attribute from the profile table with `ForAllValues:StringEquals` on `dynamodb:Attributes`. A `ForAllValues` condition is true when the key is absent, so a request with no projection could match. Adding `Null: {dynamodb:Attributes: false}` requires the key to be present. Only a deployed check can confirm AWS's behaviour (T-049).

## Scope
1. `infrastructure/api.yaml`: add `Null: { 'dynamodb:Attributes': 'false' }` (and `dynamodb:Select: SPECIFIC_ATTRIBUTES` if it applies to `GetItem`; check the DynamoDB condition key docs and record what you relied on) to `ReadMfaStatusOnly`, with a comment saying why. Check every other `dynamodb:Attributes` `ForAllValues` statement in the templates (T-010's erasure rights, for example) and apply the same pattern where it's missing.
2. The authorizer's read (`api/src/handlers/authorizer.ts`, `mfaEnabled`) already sends `ProjectionExpression`; add a test that pins it (a read without a projection would now be denied).
3. Template test (wherever the existing IAM template assertions live): each such statement has the `Null` condition.
4. `infrastructure/README.md`: the reason, briefly (rule 6 applies only if deploy steps change; they don't).
5. Write in the log exactly what T-049's human check must run.

## Out of scope
- Deploying or probing AWS (rule 2): that's T-049.

## Acceptance criteria
- [x] Every `ForAllValues` on `dynamodb:Attributes` also has a `Null` condition (template test); the authorizer read's projection is pinned by a test.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
- 2026-12-09: Added `'Null': {dynamodb:Attributes: 'false'}` (with a comment) to all five `ForAllValues` `dynamodb:Attributes` statements in `infrastructure/api.yaml`: `ErasureAuditRewrite`, `ReadMfaStatusOnly`, `AuthzTokensValidAfter`, `AuthzVersion`, `AuthzAuditEntries`. The key is quoted because bare `Null:` parses as YAML null (cfn-lint rejected it).
  - Condition key docs relied on: `dynamodb:Attributes` is a list of top-level attribute names the request reads or writes, and `ForAllValues` is true when the key is absent (IAM docs, multivalued condition keys), which is why `Null` is needed. Recalled from memory, not re-read, since no network or AWS access was used.
  - `dynamodb:Select` deviation: not made required. The `Select` parameter exists only on Query/Scan (and the like), not GetItem, so requiring it would deny every authorizer GetItem. The existing `StringEqualsIfExists` stays.
  - Tests: new `api/test/iam-template.test.ts` (every `dynamodb:Attributes` statement has the `Null` condition); `api/test/authorizer.test.ts` now also asserts every `readMfaEnabled` GetItem carries a non-empty `ProjectionExpression` (alongside the exact-input check). README note added under Design notes (deploy steps unchanged).
  - Verify: `npm --prefix api test` (339 pass), `tools/ci.sh` (CI OK).
  - **T-049 human check (do not run in a session):** after deploying the API stack, with credentials assumed as the authorizer role (or `aws iam simulate-principal-policy` against that role): (1) `dynamodb get-item` on the profile table with `--projection-expression "#s, #m" --expression-attribute-names '{"#s":"sub","#m":"mfaEnabled"}'` must succeed; (2) the same with no projection must return AccessDeniedException; (3) with a projection including another attribute (e.g. `email`) must be denied. Also confirm a real admin-route request through the authorizer still works. If (2) succeeds, the `Null` condition does not behave as assumed: report it.
