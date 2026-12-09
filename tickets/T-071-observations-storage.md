---
id: T-071
title: Observations storage: bucket, KMS key, CORS, lifecycle, ResponsesTable, IAM, deploy docs
milestone: M10 Request responses
status: todo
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
- [ ] Scope 1–6; cfn-lint and the IAM tests pass.
- [ ] `python3 infrastructure/deploy.py lint` and `--dry-run` pass.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
-

## Progress log
