---
id: T-126
title: Close the execute-api bypass of CloudFront (per-IP limits and forged X-Forwarded-For)
milestone: M17 Follow-ups and hardening
status: todo
depends: []
size: M
model: opus
human_input: none
---
# T-126: Close the execute-api bypass of CloudFront (per-IP limits and forged X-Forwarded-For)

## Goal
Requests that skip CloudFront and call the default `execute-api` endpoint directly can't forge the client address used by the per-IP limits.

## Background
Source: T-109 #1. The per-IP limit (contact form and others) reads the address CloudFront appends to `X-Forwarded-For`. A client calling `https://<api-id>.execute-api…` directly can forge that header. Options named there: a secret origin header added by CloudFront and checked by the API, or a custom domain with the default endpoint disabled. Security (rule 3). Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Write the decision into a design doc (`docs/design/contact-inbox.md` or `authorization.md`): compare the two options on cost, rotation, deployment and failure modes, and pick one. Prefer the option that needs no new paid resource; if the choice needs the human (cost, a custom domain), set `blocked` with the comparison.
2. Implement it in the templates and the API (e.g. the authorizer or middleware rejects requests without the valid origin header), with the secret never in the repository or logs (rule 3).
3. Tests for the failure paths: missing header, wrong header, header from a rotated-out secret.
4. `deploy.py` and `infrastructure/README.md` describe the new steps (rule 6), including any secret creation and rotation the human runs.

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [ ] A direct `execute-api` call is refused.
- [ ] Design decision recorded; deploy docs updated.
- [ ] Failure-path tests; `tools/ci.sh` passes.

## Verify
```bash
python3 infrastructure/deploy.py lint
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
