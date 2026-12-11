# Backlog: follow-ups not yet ticketed

Kept by the human. Written 2026-12-10 from a triage of every ticket's `## Follow-ups` (T-001 to T-121). Of 226 items, most were already done, covered by an existing ticket, or obsolete. The rest became T-122 to T-149, or checks added to T-024, T-078, T-085 and T-092, or are listed here. Each entry names its source (`T-XXX #n` = the n-th item in that ticket's Follow-ups); read it there for the full text. When an entry becomes a ticket, move it out of this file and name the ticket.

The ticket runner only reads `tickets/T-*.md`, so this file is never run.

## Decisions for the human

Each needs a decision before it can become a ticket.

| Decision | Source | Notes |
|---|---|---|
| Cap commitments at the number of observers wanted? Block committing to your own request? | T-064 #2 | `request-observers.ts` enforces neither. |
| S3 access logs (a log bucket) and WAF on CloudFront | T-053 #2 | Cost and architecture. Checkov skips CKV_AWS_18/68 carry the reasons today. |
| VPC flow logs for the analysis VPC | T-081 #5 | Cost and retention choice. |
| ADV QuickLZ and Lagarith16 compression, and ROI layouts | T-098 #1 | QuickLZ needs a licence check under rule 1. If admitted, pair with the ADV CALIBRATION stream and multi-image XISF below. |
| New requirement keys: FWHM, SNR, photometric precision, total integration; or an any-of requirement group | T-100 #1, T-062 #2 | Researchers' needs. The templates put these in help text today. |
| Partial drafts in the request wizard (a lenient save between steps) | T-063 #4, T-065 #3 | Is it wanted? |

## Analysis features (not yet wanted)

| Item | Source |
|---|---|
| Analyze the ADV CALIBRATION stream as bias, dark and flat rows | T-098 #2 |
| Multi-image XISF: analyze every image, not only the first | T-098 #3 |
| Per-frame checks inside videos (clouds during an occultation) | T-099 #3 |
| Decide `pc-ntp` / `pc-gps-pps` timing from an uploaded capture log | T-100 #3 |
| Colour transformation (TRANS=YES) from catalogue colours | T-104 #6 |

## Needs real data or hardware

| Item | Source | What's needed |
|---|---|---|
| SER 16-bit byte order against real capture files | T-098 #4 | Real SER files the human may use (never committed). |
| Tune the CFA detection threshold (2 %) | T-098 #5 | Real OSC data. |
| Trail detection in very crowded fields | T-099 #2 | Globular-cluster frames, with permission. |
| "Bias subtracted" uploader option for ambiguous masters | T-103 #2 | Real observers' masters. |
| Closest-exposure or interpolated darks (amp glow) | T-103 #3 | Real darks. |
| ARM64 (Graviton) analysis tasks; prove ASTAP's aarch64 CLI | T-079 #2, T-081 #4 | An arm64 machine (qemu needs sudo, rule 4). |
| Move the analysis image to a stable Debian base | T-079 #4 | A stable Debian with Siril 1.4.5 or later. |

## Only if measurements show a need

| Item | Source |
|---|---|
| Denormalize role grants into one item (fewer queries per permission) | T-001 #1 |
| `writeWithAudit` skips the version bump for user-only changes | T-001 #2 |
| Lock item so concurrent "last admin" removals are atomic | T-006 #3 |
| Delayed second pass of erasure for audit entries the index missed | T-010 #4 |
| Strict per-owner active-request counter | T-063 #3 |
| Cache visibility across requests for search | T-062 #3, T-064 #1 |
| Server-side sorting of analysis rows for very large responses | T-084 #2 |

## Later, or waiting on another feature

| Item | Source | Waits on |
|---|---|---|
| Hide researcher details when someone gives up researcher status | T-064 #3 | A "give up researcher status" action (by email today). |
| Ranged GETs into the archive for downloads | T-083 #2 | The pay-per-use download design (`request-responses.md` decision 7), itself waiting on ESA and AAVSO (T-120, T-119). |
| Unsaved-changes warning in equipment editing | T-058 #1 | Optional. |
| A local dev mode with relaxed CSP and hot reload | T-034 #2 | Optional. |
| Per-day hover on the platform-costs chart | T-116 #1 | Optional (the table gives exact figures). |
| The Cognito post's empty `<th>` (axe) | T-088 #1 | The post's author (rule 7). |
