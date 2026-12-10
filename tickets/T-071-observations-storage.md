---
id: T-071
title: Observations storage: bucket, KMS key, CORS, lifecycle, ResponsesTable, IAM, deploy docs
milestone: M10 Request responses
status: done
depends: [T-063]
size: M
model: opus
human_input: none
---
# T-071: Observations storage: bucket, KMS key, CORS, lifecycle, ResponsesTable, IAM, deploy docs

## Goal
The private, encrypted observations bucket and the responses table exist in the templates, with least-privilege roles for the three response functions, and the deploy docs know about them.

## Background
Design: `docs/design/request-responses.md` §8 (bucket, CORS, lifecycle, table, functions' permissions), §4 (presigning signs with the function role). CLAUDE.md rules 2, 3, 6: no `*` actions or resources, no public access, CORS limited to the site origin; `deploy.py` and `infrastructure/README.md` change together. Read how existing templates handle the data key and tables (T-063's `RequestsTable`).

## Scope
1. `ObservationsKey` (KMS, rotation on, alias `alias/observatorygrid-observations`, key policy: account root admin and the three function roles for the actions in §8 only, with `kms:ViaService` S3 where possible).
2. `ObservationsBucket`: block all public access, `BucketOwnerEnforced`, SSE-KMS with the key and bucket key on, TLS-only bucket policy (no deny-unencrypted statement: default SSE-KMS covers presigned PUTs, which would otherwise need the header signed), no Intelligent-Tiering (objects stay Standard until the archive task moves each response to one Glacier IR object, T-083), lifecycle `AbortIncompleteMultipartUpload` 7 days, CORS (`PUT`, origin = `https://${DomainName}` (the existing `DomainName` parameter), headers `Content-Type`/`Content-Length`, expose `ETag`, max age 3600), S3 event notification to `ObservationInspectFunction` for `responses/` (the function may be a stub handler here; T-074 implements it).
3. `ResponsesTable` (§8 keys, GSIs `by-observer`, `by-retention`), data-key encryption, PITR.
4. Roles for `ResponsesFunction`, `ObservationInspectFunction`, `ResponsesSweepFunction` scoped to `arn:…:ObservationsBucket/responses/*`, the key, and the table (and `RequestsTable` read for the API; SES send as other functions do); the daily schedule for the sweep.
5. Extend `api/test/iam-template.test.ts`: no `*`, the bucket's public-access block and TLS policy, CORS origin is built from `DomainName`, roles limited to `responses/*`.
6. `deploy.py` and `infrastructure/README.md` (rule 6): the new resources, anything the human must check on `--review`.

## Out of scope
- Handler logic (T-072–T-074).

## Acceptance criteria
- [x] Scope 1–6; cfn-lint and the IAM tests pass.
- [x] `python3 infrastructure/deploy.py lint` and `--dry-run` pass.
- [x] `tools/ci.sh` passes.

## Verify
```bash
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
- `.checkov.yaml` skips CKV_AWS_116 (Lambda DLQ) because "every function is invoked synchronously". The S3 notification (inspect) and the two schedules invoke asynchronously; T-074 should decide on an on-failure destination or DLQ for `ObservationInspectFunction`/`ResponsesSweepFunction` and correct that reason.
- T-072: `ResponsesRole` has no `AuthzAuditEntries`/`AuthzVersion` yet (moderation removal is audited, §5) and `AuthRole` has no access to `ResponsesTable` or the bucket (the erasers, §8); add them with the handlers that use them. `ResponsesFunction` has no `s3:ListBucket`, so `HeadObject` on a missing key answers 403, not 404.
- T-072/T-074: `local-infra/generate.py` ignores the S3 bucket (no S3 emulator); uploads and inspection need one locally.
- T-074: the sweep's warning email needs the researcher's address; its role reads only `ResponsesTable` and `RequestsTable`.
- T-083 (archive): its function will need its own key and Glacier IR permissions; the key policy names only the API and inspect roles today.

## Progress log

### 2026-12-10 — done
- Previous run had left no changes on the branch; work started from the T-063 merge.
- `infrastructure/api.yaml`: `ObservationsKey` (rotation, retained) + `alias/observatorygrid-observations`; key policy: account root, `ResponsesRole` (`GenerateDataKey`, `Decrypt`) and `ObservationInspectRole` (`Decrypt`), each with `kms:ViaService` s3 and `kms:EncryptionContext:aws:s3:arn` limited to the bucket / `responses/*`. `ObservationsBucket` (`observatorygrid-observations-${AccountId}-${Region}`, retained): public access block, `BucketOwnerEnforced`, SSE-KMS + bucket key, no versioning/tiering, abort incomplete multipart 7 days, CORS (PUT, `https://${DomainName}`, `Content-Type`/`Content-Length`, expose `ETag`, 3600), notification to `ObservationInspectFunction` for `responses/`; `ObservationsBucketPolicy` TLS-only. `ResponsesTable` (pk/sk, GSIs `by-observer` (observerSub, createdAt), `by-retention` (retainBucket, retainUntil), data key, PITR 30 days, deletion protection, retained). Log groups, `ResponsesRole`, `ObservationInspectRole`, `ResponsesSweepRole`, `ResponsesKeyAccess`, `ObservationInspectKeyAccess`, the three functions, `ResponsesSweepSchedule` (`cron(45 0 * * ? *)`), invoke permissions (events → sweep; s3 → inspect, `SourceArn` the bucket), `FUNCTION_NAMES` entries, outputs `ResponsesTableName`, `ObservationsBucketName`; `DataKey` metadata names the table.
- Placeholder handlers `api/src/handlers/responses.ts` (no routes: 404), `observation-inspect.ts` (counts records, logs no key), `responses-sweep.ts` (no-op), added to `build.mjs` and `routes.test.ts`; `config.ts` gains `responsesTable`, `observationsBucket`. Test `api/test/responses-stubs.test.ts`.
- `api/test/iam-template.test.ts`: new tests (no `*` action/resource in the response roles and key policies; S3 only on `responses/*`, ListBucket by prefix; key use only via S3 for this bucket, sweep without key; table partitions, read-only RequestsTable, indexes; ResponsesTable keys/GSIs/SSE/PITR; bucket public-access block, encryption, lifecycle, notification, TLS-only policy; CORS from `DomainName`; S3/EventBridge invoke permissions). The schedule test now expects both EventBridge permissions (extended, not loosened); mutation-checked (a `'*'` CORS origin and a bucket-wide `GetObject` each fail it). `tests/python/test_api_iam.py`: the same change to its schedule test, plus the sweep's rule and permission.
- `deploy.py`: `API_REVIEW_CHECKS`, printed by `api --review`/`--dry-run`; `infrastructure/README.md`: api.yaml row, "Observations storage" under step 5 with the same checklist, design note on the deterministic bucket name. New `tests/python/test_deploy_api_review.py`.
- `local-infra/generate.py`: `AWS::IAM::Policy`, `AWS::S3::Bucket`, `AWS::S3::BucketPolicy` added to the ignored types, with reasons (no S3 emulator yet).
- Deviations: (1) the roles' key access is in separate `AWS::IAM::Policy` resources (the key policy names the roles; inline statements would be circular), and the functions `DependsOn` them; (2) the bucket is named, not referenced, in roles, env and the invoke permission (the bucket depends on the inspect function); (3) the inspect role also has `GetItem` on `ResponsesTable` and `RequestsTable` (`REQ#*`), since its checks are computed against the request (§6); (4) the sweep has no key access (deletes and aborts need none), so the key policy names two roles; (5) checkov inline skips on the bucket: CKV_AWS_18 (access logs, as the other buckets; T-053) and CKV_AWS_21 (versioning off by design §8).
- Verify: `python3 infrastructure/deploy.py lint` → Done (clean); `python3 infrastructure/deploy.py api --dry-run` → prints the commands and the checklist; `npm --prefix api test` → 673 pass; `tools/ci.sh` → CI OK (iac-security 249 passed, 0 failed; python tests 165; licenses OK).
- No new dependency; nothing deployed. The human reviews the change set with `deploy.py api --review` when deploying (T-078).

