---
id: T-081
title: Analysis infrastructure: private VPC and endpoints, ECR, ECS, task roles, state machine, deploy steps
milestone: M11 Frame analysis
status: todo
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
- [ ] Scope 1–6; cfn-lint passes; `deploy.py lint` and `--dry-run` pass.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
python3 infrastructure/deploy.py lint
tools/ci.sh
```

## Follow-ups
-

## Progress log
