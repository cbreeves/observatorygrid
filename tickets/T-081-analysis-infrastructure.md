---
id: T-081
title: Analysis infrastructure: private VPC and endpoints, ECR, ECS, task roles, state machine, deploy steps
milestone: M11 Frame analysis
status: done
depends: [T-071]
size: L
model: opus
human_input: none
---
# T-081: Analysis infrastructure: private VPC and endpoints, ECR, ECS, task roles, state machine, deploy steps

## Goal
`infrastructure/analysis.yaml` defines the private network, ECR repository, ECS cluster and tasks, least-privilege roles and the Step Functions state machine, and `deploy.py` can build/push the image and deploy the stack (run by the human).

## Background
Design: `docs/design/frame-analysis.md` §2 decision 5 (private subnets, endpoints in one AZ), §6 (all resources, roles, retries, timeouts), §8. CLAUDE.md rules 2, 3, 6: no `*` actions or resources, no internet route, endpoint policies scoped; `deploy.py` and `infrastructure/README.md` change together.

## Scope
1. VPC with two private subnets and **no** internet or NAT gateway; S3 and DynamoDB gateway endpoints; `ecr.api`, `ecr.dkr`, `logs` interface endpoints in one AZ with private DNS; endpoint policies limited to the repository, the observations bucket and `ResponsesTable`; security group with no inbound and 443 outbound to the endpoints and prefix lists.
2. ECR repository (immutable tags, scan on push, lifecycle keep 5).
3. ECS cluster with `FARGATE` and `FARGATE_SPOT`; task definitions `analyze` and `archive` (§6 sizes, 50 GiB ephemeral, chosen architecture from T-079); execution role (ECR pull, logs) and task role (§6 permissions only); log group, 30-day retention.
4. Step Functions state machine (§6: Spot first, retries, on-demand fallback, timeouts, failure state writing `analysis-failed`, archive after analyze either way), alarm on failed executions to the existing operator topic; exported ARN for the API stack, which grants `ResponsesFunction` `states:StartExecution` on it only.
5. `deploy.py analysis-image` (docker build, ECR login, push with the git SHA tag) and `deploy.py analysis` (stack), with `--dry-run` and `--review`; README sections.
6. Template tests (like `api/test/iam-template.test.ts`): no `*`, no internet route, no inbound rules, roles scoped to `responses/*`.

## Out of scope
- The task code (T-080, T-082, T-083).

## Acceptance criteria
- [x] Scope 1–6; cfn-lint passes; `deploy.py lint` and `--dry-run` pass. (`ecr:GetAuthorizationToken` added under the approved exception, 2026-12-10.)
- [x] `tools/ci.sh` passes.

## Verify
```bash
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
- The analysis image needs an entrypoint that takes the task name (`analyze` / `archive`) as its command and reads `REQUEST_ID`, `RESPONSE_ID`, `OBSERVATIONS_BUCKET`, `RESPONSES_TABLE` from the environment (T-080/T-082/T-083).
- T-082: moderation removal stops the execution (§8), so `ResponsesFunction` (or the requests function) will need `states:StopExecution` on `execution:observatorygrid-analysis:*`; the admin re-run needs `StartExecution` with a new name.
- Read-only root filesystem for the tasks (Checkov CKV_AWS_336 doesn't flag it today): needs `VOLUME /work /home/analysis /tmp` in `analysis/Dockerfile` so Fargate's bind mounts carry the image's ownership.
- ARM64 tasks (Graviton, cheaper) once ASTAP's aarch64 CLI is proven (T-079 follow-up).
- VPC flow logs for the analysis VPC (with T-053's logging review).

## Progress log

### 2026-12-10 — partial; blocked on a `*`-resource permission (CLAUDE.md rule 3)
The earlier run had left no changes; started from the ticket.

**Done**
- `infrastructure/analysis.yaml` (new):
  - **Network.** VPC (`VpcCidr`, default `10.80.0.0/16`, DNS support and hostnames on), two private subnets, one route table (no internet, NAT or egress-only gateway, no `Route`).
  - **Endpoints.** S3 and DynamoDB gateway endpoints; `ecr.api`, `ecr.dkr` and `logs` interface endpoints in `PrivateSubnetA` only, with private DNS. Each endpoint policy names its principal (task or execution role) and only the repository, the log group, `<bucket>/responses/*` or `ResponsesTable`. The S3 endpoint also allows `s3:GetObject` on `prod-<region>-starport-layer-bucket/*`, for any principal, because ECR serves image layers from there through URLs it presigns itself.
  - **Security groups.** `TaskSecurityGroup` has no inbound rule and allows TCP 443 out only to the S3 and DynamoDB prefix lists and to `EndpointSecurityGroup`. `EndpointSecurityGroup` accepts 443 from the tasks and has a loopback placeholder instead of the default allow-all egress.
  - **ECR.** Repository `observatorygrid-analysis`: immutable tags, scan on push, KMS (AWS-managed key), lifecycle keeps 5 images.
  - **ECS.** Cluster with `FARGATE` and `FARGATE_SPOT`. Task definitions `analyze` and `archive`: same image, command `analyze` or `archive`, X86_64 (T-079), 2048 CPU units / 8192 MB, 50 GiB, user 10001. Log group with 30-day retention.
  - **Roles.** `ExecutionRole`: repository pull and log writes. `TaskRole` (§6): S3 Get/Put/Delete and multipart on `responses/*`; the observations key via S3 for this bucket; `UpdateItem`/`PutItem`/`Query` on `ResponsesTable` with `LeadingKeys REQ#*`; the data key via DynamoDB. `StateMachineRole`: `RunTask` on the two families in this cluster, `DescribeTasks`/`StopTask` on its tasks, `PassRole` to `ecs-tasks`, the managed `StepFunctionsGetEventsForECSTaskRule`, and `UpdateItem` in `REQ#` partitions.
  - **State machine** `observatorygrid-analysis` (standard):
    - Analyze runs on Spot, is retried once on Spot, then runs once on demand (each try limited to 6 h). After a timeout it is not tried again.
    - On failure, `MarkAnalysisFailed` sets `status = analysis-failed`, only from `submitted`/`analyzing`. Archive runs either way, with the same Spot-then-on-demand pattern.
    - The execution ends failed if analysis or archive failed.
  - **Alarm.** `FailedExecutionsAlarm` (failed + timed out + aborted) notifies `OperatorTopic`.
  - **Outputs.** `StateMachineArn` (exported) and `RepositoryUri`.
- `infrastructure/api.yaml`:
  - Exports for the analysis stack: observations bucket, observations key ARN, `ResponsesTable` ARN and name, data key ARN.
  - Parameter `AnalysisStateMachineArn` (default empty; pattern pinned to `stateMachine:observatorygrid-analysis`) and the conditional policy `ResponsesStartAnalysis`, which allows `states:StartExecution` on that ARN only.
  - `ANALYSIS_STATE_MACHINE_ARN` in `ResponsesFunction`'s environment.
- `infrastructure/deploy.py`:
  - `analysis` looks up the S3/DynamoDB managed prefix lists (read-only). It passes `ImageTag=<git SHA>` when that image is in ECR, or `--image-tag` (which must exist). `--operator-email` subscribes an address to the alarm topic. It deploys with `CAPABILITY_IAM` and prints `ANALYSIS_REVIEW_CHECKS` with `--review`/`--dry-run`.
  - `analysis-image` refuses while `analysis/` has uncommitted changes and skips a tag that is already pushed. Otherwise it runs `docker build --platform linux/amd64`, then `get-login-password | docker login --password-stdin` (the password is never printed), then `docker push <uri>:<sha>`. `--review` builds without pushing.
  - `api` passes `AnalysisStateMachineArn` once the analysis stack exists.
  - `infrastructure/README.md`: the table row, both options, the api-step paragraph and review item, and the new section "8. Frame analysis" (deploy order, contents, review checks, the blocker).
- Tests:
  - `tests/python/test_analysis_template.py` (21): no `*` in any Allow; only the layer-bucket statement is open to any principal; no internet route; no inbound rule on the tasks; egress limited to 443 and the endpoints; endpoint placement and policies; roles limited to `responses/*` and `REQ#`; ECR and task settings; the state machine graph; the alarm; the API's single `StartExecution` and the import/export match.
  - `tests/python/test_deploy_analysis.py` (14): commands, modes and README.
  - `test_deploy_api_review.py` now also requires `ResponsesStartAnalysis`.

**Deviations**
- **Operator topic.** The ticket says to alarm "the existing operator topic", but no SNS topic exists in any template. `analysis.yaml` creates `observatorygrid-operator` with an optional email subscription (`OperatorEmail`, `deploy.py analysis --operator-email`). It is not KMS-encrypted (inline Checkov skip CKV_AWS_26 with its reason): CloudWatch alarms can't publish to a topic under the AWS-managed SNS key.
- **Container Insights** off (inline skip CKV_AWS_65 with its reason: cost per batch task).
- **No execution logging or X-Ray** on the state machine: both need actions on `*`.
- **Retries.** Read "retried twice (on interruption, once more on-demand)" as: one retry on Spot, then one try on demand.
- **Cross-stack wiring.** The API stack gets the state machine ARN as a parameter that `deploy.py` fills in, not through `!ImportValue`, so the two stacks don't import from each other. Deploy order: `api` → `analysis` → `analysis-image` → `analysis` → `api`.

**Verification**
- `python3 infrastructure/deploy.py lint`: OK.
- `deploy.py analysis analysis-image --dry-run`: OK. It ran with a nonexistent profile and `AWS_CONFIG_FILE=/dev/null`, so the read-only lookups failed to placeholders and nothing reached AWS.
- `tools/check.sh`: OK.
- `tools/ci.sh`: **CI OK** (200 Python tests, cfn-lint, Checkov 300 passed / 0 failed, licenses).

**Blocker (human)**

ECS can't pull the image from the private repository without `ecr:GetAuthorizationToken`, and IAM supports only `Resource: '*'` for that action. Rule 3 allows a `*` resource only when a design document names the exception, and none does, so the template doesn't grant it. As committed, tasks fail at image pull. To unblock:
1. If you approve, add to `docs/design/frame-analysis.md` §6, and to CLAUDE.md rule 3's list of exceptions: "`ecr:GetAuthorizationToken` on `*` for the analysis `ExecutionRole` (the action has no resource-level permissions; needed to pull from the private ECR repository), and the same action in the `ecr.api` endpoint policy, principal `ExecutionRole`."
2. Set this ticket back to `todo`. The next run adds:
   ```yaml
   # ecr:GetAuthorizationToken has no resource-level permissions (docs/design/frame-analysis.md §6 exception).
   - Sid: EcrAuthToken
     Effect: Allow
     Action: ecr:GetAuthorizationToken
     Resource: '*'
   ```
   to `ExecutionRole` and to `EcrApiEndpoint`'s policy (with `Principal: {AWS: !GetAtt ExecutionRole.Arn}`), and updates the test that requires its absence.

Nothing was deployed. No `aws` command reached the account.

### 2026-12-10 — human decision: `ecr:GetAuthorizationToken` exception approved (unblocks the run)
The human approved the exception requested above. It is now named in `docs/design/frame-analysis.md` §6 and in CLAUDE.md rule 3's list (this interactive session added both): **`ecr:GetAuthorizationToken` on `*` for the analysis `ExecutionRole`, and the same action in the `ecr.api` endpoint policy with the principal `ExecutionRole`** (the action has no resource-level permissions; needed to pull from the private ECR repository). The same session merged `react-site-and-cloudformation` into this branch: in `deploy.py` and `infrastructure/README.md` the `costs-fetch` step comes before `analysis` and `analysis-image`, and the README's "Frame analysis" section is now **step 9** (step 8 is the platform costs fetch).

The next run:
1. Adds the `EcrAuthToken` statement to `ExecutionRole` with the comment citing the §6 exception, and the same action to `EcrApiEndpoint`'s policy (`Principal: {AWS: !GetAtt ExecutionRole.Arn}`).
2. Replaces the test that requires the action's absence with one that allows exactly this action on `*`, only on `ExecutionRole` and the `ecr.api` endpoint policy, and still refuses any other `*` action or resource in `analysis.yaml`.
3. Updates the README's change-set review items for the `analysis` step (and `deploy.py`'s matching list, rule 6) to name the exception.
4. Runs `deploy.py lint`, `deploy.py analysis analysis-image --dry-run` (no AWS), the Verify commands and `tools/ci.sh`; marks the ticket done.

### 2026-12-10 — done: `ecr:GetAuthorizationToken` under the approved exception
Continued from the committed partial work (`9086552`); the worktree had no other changes.

**Done**
- `infrastructure/analysis.yaml`: statement `EcrAuthToken` (`ecr:GetAuthorizationToken` on `*`, nothing else) on `ExecutionRole`, and the same in `EcrApiEndpoint`'s policy with `Principal: {AWS: !GetAtt ExecutionRole.Arn}`. Each carries a comment citing CLAUDE.md rule 3 and `docs/design/frame-analysis.md` §6 and saying why.
- `tests/python/test_analysis_template.py`: `test_get_authorization_token_waits_for_a_named_exception` replaced by `test_get_authorization_token_is_the_one_named_exception`. It requires exactly those two statements (action alone, resource `*`, no condition, endpoint principal `ExecutionRole`) and both "why" comments. The no-`*` test exempts only those two (by location and Sid) and still checks every other statement. The execution-role and endpoint-policy tests now expect `EcrAuthToken` next to `PullAnalysisImage`.
- `infrastructure/deploy.py` (`ANALYSIS_REVIEW_CHECKS`) and `infrastructure/README.md` (step 9's review list) name the exception (rule 6). The README's "blocked" paragraph is replaced by one describing the exception, and the endpoints paragraph mentions the auth token. `test_deploy_analysis.py` also requires `EcrAuthToken` in the README.
- Removed the follow-up for this change.

**Verification**
- `python3 infrastructure/deploy.py lint`: OK.
- `deploy.py analysis analysis-image --dry-run` with `AWS_CONFIG_FILE=/dev/null`, `AWS_SHARED_CREDENTIALS_FILE=/dev/null` and a nonexistent profile: OK (lookups fell back to placeholders; nothing reached AWS).
- `tools/check.sh --all`: OK.
- `tools/ci.sh`: **CI OK** (216 Python tests, 134 analysis tests, cfn-lint, Checkov 330 passed / 0 failed / 12 skipped, licenses).

Nothing was deployed. No `aws` command reached the account. To deploy, the human follows `infrastructure/README.md` step 9 (order: `api` → `analysis` → `analysis-image` → `analysis` → `api`).
