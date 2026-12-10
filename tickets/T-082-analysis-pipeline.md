---
id: T-082
title: Analysis pipeline: submit starts the execution, live rows, status, emails, re-run, analysis API
milestone: M11 Frame analysis
status: done
depends: [T-080, T-081, T-072, T-073]
size: L
model: opus
human_input: none
---
# T-082: Analysis pipeline: submit starts the execution, live rows, status, emails, re-run, analysis API

## Goal
Submitting a response starts its analysis; rows appear in the table as frames finish; statuses, the analysis-ready email and admin re-run work; both parties read the results through the API.

## Background
Design: `docs/design/frame-analysis.md` §1, §3 (results), §6 (start, execution names), §7 (API, emails), §8 (failures). Tests stub AWS clients.

## Scope
1. Task entrypoint `analyze`: reads the response's file items, streams each file, writes `ANALYSIS#…` rows as they finish (skipping files that already have one, for retries), writes the summary and status `analyzed`; per-file failures become rows with reasons.
2. Submit (`ResponsesFunction`) starts the execution named after the response id (duplicate start is a no-op); status `analyzing`.
3. `GET /api/responses/{id}/analysis` (observer owner and request owner; paged, filter by type); summary on the response.
4. Email to the researcher when analysis is ready (T-073's path; link only).
5. Admin re-run (`requests:moderate`, audited) for `analysis-failed`; moderation removal stops a running execution.
6. Tests: access (third parties 403/404), idempotent retries, status transitions, email once, re-run audited.

## Out of scope
- The archive step (T-083); UI (T-084).

## Acceptance criteria
- [x] Scope 1–6.
- [x] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
- T-083 (archive): re-runs are allowed from `analysis-failed` (and `submitted`) only, because the analyze task reads
  the originals; once the archive deletes them, a re-run of an `archived` response needs the task to read the tar.
  The archive must also be idempotent for a re-run's second execution, and an admin can re-run while the first
  execution is still in `Archive`.
- An admin re-run skips every file or zip entry that already has rows, including `failed` ones (design §8 "skips
  files that already have a row"); a "re-analyze everything" option would have to delete the response's
  `ANALYSIS#` rows first.
- Moderation removal and account erasure leave the `ANALYSIS#` rows (they hold file and entry names); the design
  keeps rows until the request is deleted. Decide whether removal/erasure should delete them (T-074 / T-083).
- The image's pip install is pinned by version, not by hash (`--require-hashes`); generating hashes for
  `analysis/requirements.txt` would make the image build reproducible to the byte.
- T-085 (deploy check): confirm that `StopExecution` on an already finished execution succeeds (the code treats
  only `ExecutionDoesNotExist` as harmless), and that the Fargate task resolves the regional S3/DynamoDB endpoints
  through the gateway endpoints.
- local-infra has no state machine: locally, submitted responses stay `submitted` (the API treats an empty
  `ANALYSIS_STATE_MACHINE_ARN` as "not configured").

## Progress log

### 2026-12-10 — done
Started from a clean branch (the earlier run left no changes). Dependencies T-080, T-081, T-072, T-073 are done.

**What was done**
1. **Task entrypoint** `analysis/frame_analysis/task.py` (`python -m frame_analysis.task analyze|archive|check`).
   `analyze` reads the response (must be `submitted`/`analyzing`; it becomes `analyzing`) and its `FILE#` items
   through `Query` only (the task role has no GetItem), streams each file from S3 to scratch with its SHA-256 (3
   attempts, then an `unreadable` row; files over 40 GB get a `too-large` row unread), or a zip entry by entry
   through ranged reads (`analyze.zip_units`, new: `analyze_zip` now wraps it). Rows go to ResponsesTable per unit
   as `ANALYSIS#<key>#<fileId>#<unit:06>#<n:04>` (row JSON, rowStatus, frameType, `final` on the unit's last row);
   units with a final row are skipped on retry; progress is set on the response after each unit; the summary is
   computed from every row and written with status `analyzed` (conditional on `analyzing`, so a removed response
   is never overwritten). SIGTERM stops between units with exit 3 (Step Functions retries). Logs: counts and
   error class names only. `archive` is a placeholder for T-083 (logs, exits 0).
   **Image:** `analysis/Dockerfile` installs Debian's python3 3.14.8-1/python3-venv from the pinned snapshot, a
   venv with `requirements.txt` (binary wheels only), the package, and the commands `analyze`/`archive` on PATH
   (no entrypoint, so the smoke test's direct calls keep working); `.dockerignore` admits only those files.
   `requirements.txt` gains boto3 1.44.22 and its dependencies (Apache-2.0/MIT/BSD); `THIRD-PARTY.md` records
   Python (392 Debian packages, unchanged: Siril already pulled Python in).
2. **Submit** (`ResponsesFunction`): the transaction also stores the request's positioned targets
   (`analysisTargets`, solver hints), `analysisRuns = 1` and `analysisExecution = <requestId>.<key>`; after the
   email the execution is started (`lib/analysis-runner.ts`, `@aws-sdk/client-sfn` 3.x, Apache-2.0;
   `ExecutionAlreadyExists` = no-op) and `submitted → analyzing`. A failed start leaves `submitted` (logged by
   error name); submitting a `submitted` response again only retries the start (no second email or count).
   Without `ANALYSIS_STATE_MACHINE_ARN` nothing starts.
3. **API** `GET /api/responses/{id}/analysis?type=&cursor=`: observer owner and request owner (after submit);
   others 404, without observer/requests:create 403; 100 rows per page in key order, `type` = frame type or
   `unknown`, opaque cursor (base64url of the last sk, checked to belong to this response); with status and
   progress. `GET /api/responses/{id}` carries `response.analysis` {startedAt, analyzedAt, progress, summary, runs}.
4. **Email**: the tasks have no route to SES, so the state machine's new `NotifyReady` state (after `Analyze` or
   `AnalyzeOnDemand` succeeds; retried twice; failure goes on to `Archive`) invokes the new API-stack function
   `AnalysisReadyFunction` (`api/src/handlers/analysis-ready.ts`): only for an `analyzed` response, it claims
   `analysisNotifiedAt` conditionally, emails the request owner a link only (`analysisReadyEmail`), and gives the
   claim back if sending fails (then fails, so the retry sends). New role (GetItem/UpdateItem on ResponsesTable
   REQ#, GetItem on RequestsTable REQ# and ProfileTable, ses:SendEmail on the identity/configuration set), log
   group, export `observatorygrid-analysis-ready-function-arn`; `StateMachineRole` gets `lambda:InvokeFunction` on
   that ARN only. Listed in UsageReadFunction's FUNCTION_NAMES.
5. **Re-run** `POST /api/responses/{id}/analysis/rerun` (requests:moderate, reason required): from
   `analysis-failed` (or `submitted`, a start that never happened); `analyzing`, runs + 1 and the execution name
   `<id>.r<n>` in one transaction with the audit entry `response.analysis.rerun`; then the execution starts; if
   it cannot, the status goes back and the call answers 503. **Moderation removal** stops the response's
   execution first (`states:StopExecution` on `…:execution:observatorygrid-analysis:*`, added to
   `ResponsesStartAnalysis`); if stopping fails, nothing is removed (503).
6. **Tests**: `analysis/test/test_task.py` (21: rows/final/progress/summary, retry skips finished files and zip
   entries, nothing-to-do statuses, status change stops, unreadable after retries, >40 GB, SIGTERM and resume,
   text files, zip units, hints, DynamoStore request shapes and conditional failures); smoke check `task`;
   `api/test/responses.test.ts` (+9: execution named after the id, targets, duplicate start, failed start and
   retry, unconfigured, rows paged/by type/cursor refusals, third parties 403/404, re-run audited and refused
   from other statuses, failed re-run start reverts, moderation stops first); `api/test/analysis-ready.test.ts`
   (7: email once, link only, not unless analyzed, invalid input, failed send releases the claim, concurrent
   invocations send one, runner start/stop/no-op); template tests (NotifyReady, invoke permission, StopExecution,
   AnalysisReadyRole, imports/exports); bootstrap route requirements.
   Docs: `infrastructure/README.md` and `deploy.py` review checks (rule 6), `analysis/README.md`,
   `docs/design/frame-analysis.md` (row key, re-run route, email path), `request-responses.md` route table.

**Verification**
- `npm --prefix api test`: 804 pass, 0 fail.
- `tools/check.sh --area analysis`: OK (analysis tests 155, smoke OK incl. `task`); the full smoke test
  (solve, xisf, raw, avi, task) passes against the rebuilt image; all 155 analysis tests also pass inside the
  image (Python 3.14.10).
- `tools/ci.sh`: CI OK (python tests 218, cfn-lint, iac-security 343 passed, licenses 204 npm + 209 python OK).

**Deviations**
- Row sort key is `ANALYSIS#<key>#<fileId>#<unit>#<n>` rather than `ANALYSIS#<responseId>#<fileId>`: one file can
  hold many images and a zip many entries; the design doc now says so.
- The analysis-ready email goes through a new Lambda invoked by the state machine (the tasks cannot reach SES).
- Two existing assertions in `api/test/responses.test.ts` expected `submitted` after submit; with this ticket a
  submit starts the analysis, so they now expect `analyzing` (behaviour change required by scope 2, not a
  loosened check). The responses test fakes learned `REMOVE`, `FilterExpression`, `Limit` and sk start keys.
- `archive` is a placeholder that exits 0 until T-083, so executions complete.

**For the human (deployment, T-085):** `deploy.py api` first (new export, routes, function), then
`authz-bootstrap` (two new routes), `analysis-image` (the image now holds Python and the package), `analysis`,
and `api` again.

