---
id: T-085
title: Deploy frame analysis and check (human)
milestone: M11 Frame analysis
status: todo
depends: [T-083, T-084, T-078, T-101]
size: S
human_input: required
---
# T-085: Deploy frame analysis and check (human)

## Goal
Frame analysis and archiving run in AWS on a real response, privately and cheaply.

## Background
Design: `docs/design/frame-analysis.md`. Use your own frames (a few lights of a known field, plus bias, dark and flat), never committed.

## Scope
1. `python3 infrastructure/deploy.py analysis --review` (check: no internet or NAT gateway, endpoints in one AZ, security group without inbound, roles scoped to `responses/*`), then `analysis-image`, `analysis`, `api`, `site`.
2. As the observer (T-078 accounts): submit a frames-mode response; then a zip-mode one.
   - [ ] The license step shows the ASTAP, ESA/Gaia, Siril and FFmpeg credit line.
   - [ ] An XISF upload is analyzed (via conversion) and archived as the original XISF; a DSLR raw file and a short AVI/ADV are analyzed.
   - [ ] A color (OSC) set reports CFA-aware FWHM; a master flat is flagged as master.
   - [ ] Quality flags appear for a cloudy or trailed frame; calibration completeness lists a missing flat filter; the request-fit report shows integration and window coverage.
   - [ ] Rows appear while analyzing, for both observer and researcher.
   - [ ] Lights solve; field center matches the known target; FWHM/HFR/star count look plausible; bias/dark/flat stats look plausible.
   - [ ] A frame you mislabel (a dark in Flats) is flagged.
   - [ ] The researcher gets the analysis-ready email.
   - [ ] After archiving: one `archive.tar` (zip mode: the zip) with storage class `GLACIER_IR`, the originals gone, `manifest.json` and `LICENSE.txt` inside.
   - [ ] CloudWatch Logs contain no file names, header values or coordinates.
   - [ ] Interrupt test: stop the analyze task mid-run; the execution retries and completes without duplicate rows.
   - [ ] Moderation removal of a response whose execution has already finished succeeds (`StopExecution` on a finished execution; the code treats only `ExecutionDoesNotExist` as harmless, T-082).
   - [ ] The tasks reach S3 and DynamoDB through the gateway endpoints (no NAT): no connection or endpoint errors in the task logs.
3. After a week, check Cost Explorer: endpoints about $0.73/day each; Fargate cents.
4. Record results below, then `tools/tickets/tickets.py set T-085 done`.

## Out of scope
- Downloads.

## Acceptance criteria
- [ ] All checks pass.

## Verify
```bash
# see Scope
```

## Follow-ups
-

## Progress log
