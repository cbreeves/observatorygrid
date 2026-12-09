---
id: T-102
title: Comparison-star sources spike: AAVSO VSP and Gaia DR3 terms, access outside the VPC, storage with the request
milestone: M13 Photometry
status: todo
depends: [T-079, T-063]
size: M
model: opus
human_input: none
---
# T-102: Comparison-star sources spike: AAVSO VSP and Gaia DR3 terms, access outside the VPC, storage with the request

## Goal
We know which comparison-star sources we may use, under what terms and credit, and how their data reaches the private analysis task.

## Background
Design: `docs/design/photometry.md` decision 3. The analysis network has no internet; the API Lambdas do. CLAUDE.md rule 1: third-party data needs a recorded license.

## Scope
1. Find and quote the terms of use of the AAVSO Variable Star Plotter (VSP) API and its comparison sequences, and of Gaia DR3 photometry ("open and free to use, provided credit is given to 'ESA/Gaia/DPAC'"); record them in `analysis/THIRD-PARTY.md` and `LICENSING.md`'s third-party section. If a source's terms are unclear or non-commercial, mark it not usable and say why.
2. Design and implement the access path for usable sources: e.g. when a request with a photometry science case is published, the requests API fetches comparison stars for each target (bounded radius and magnitude) and stores them with the request (`RequestsTable` item `COMP#<targetIndex>`), refreshed on edit; the analysis task reads them from DynamoDB. Least-privilege IAM; outbound only to the source host from the Lambda.
3. Tests with stubbed HTTP; credits strings for the UI.
4. Update `docs/design/photometry.md` §2–§4 with the outcome.

## Out of scope
- Photometry itself (T-104).

## Acceptance criteria
- [ ] Terms recorded or sources rejected with reasons.
- [ ] Access path implemented and tested, or the ticket blocked with the question for the human.
- [ ] `tools/ci.sh` passes.

## Verify
```bash
npm --prefix api test
tools/ci.sh
```

## Follow-ups
-

## Progress log
