# Frame analysis and archiving of submitted responses

Status: **approved plan** (2026-12-09; formats, quality, calibration and request-fit added the same day). Tickets T-079–T-085, T-098–T-101; photometry in `docs/design/photometry.md`. Follows `docs/design/request-responses.md` (responses, uploads, the observations bucket); changes it as listed in §10.

## 1. Goal

When an observer **submits** a response, ObservatoryGrid analyzes every frame itself, by type, and attaches a **results table** that both the observer and the researcher see straight away (rows appear as frames finish). It then bundles the response into **one tar in S3 Glacier Instant Retrieval** and deletes the Standard-storage copies.

```
Submit ─► Step Functions (one execution per response)
   1. Analyze  ─ Fargate task (Spot, on-demand fallback): stream frames one at a time ─► per-frame rows + summary
   2. Archive  ─ Fargate task: stream every file into responses/…/archive.tar (Glacier IR, multipart, checksummed)
                 ─► delete the originals
   status: submitted ─► analyzing ─► analyzed | analysis-failed ─► archived
```

## 2. Decisions (2026-12-09)

1. **Our own analysis, not the headers.** Statistics and the plate solution come from the pixels. Header values (`DATE-OBS`, `EXPTIME`, `FILTER`, `IMAGETYP`, an existing WCS) are used only as **hints** and shown beside our measurements, never as results. Some facts exist **only** in metadata (capture time, exposure, filter, gain, sensor temperature): they are reported as "from header" and **checked for consistency** (§3.3), never presented as measured.
2. **Plate solving with ASTAP's command-line solver**, run as a separate program under the CLAUDE.md rule 1 exception (§5).
3. **Credit** to ASTAP (Han Kleijn, hnsky.org) and ESA/Gaia/DPAC is shown at the license step when the observer accepts the submission terms, and under every results table.
4. **One tar per response** in **Glacier Instant Retrieval** (millisecond access, about $0.004/GB-month, 90-day minimum, $0.03/GB to retrieve). Zip-mode responses keep their zip as the archive object instead of a tar.
5. **Private networking:** private subnets, no NAT gateway and no internet gateway; gateway endpoints for S3 and DynamoDB (free), interface endpoints for ECR (`ecr.api`, `ecr.dkr`) and CloudWatch Logs in **one Availability Zone** (about $22/month).
6. **Researchers see the response and its analysis immediately; they can't download files yet.** Downloads will be pay-per-use, in their own later design (`request-responses.md` §11).

## 3. Analysis

Each file is fetched from S3 to the task's disk one at a time (ephemeral storage 50 GiB; files over 40 GB are skipped with a reason), analyzed, written as a row, and deleted. In zip mode, entries are read one by one through ranged reads of the zip (uncompressed size ≤ 40 GB per entry; the T-070 ratio limits apply).

**Frame type:** in frames mode, the observer's category. In zip mode, from folder and file names (`light`, `bias`, `dark`, `flat`, `darkflat` and common variants), then the measured statistics (bias: low median and noise, flat: high median and smooth illumination), with `IMAGETYP` as a hint; the row shows how the type was decided.

| Type | Measured (photutils, astropy, numpy) |
| --- | --- |
| **science** | **plate solution** (field center RA/Dec, rotation, pixel scale, FOV, solved or not and why); star count; FWHM (median, px and ″), **HFR**, eccentricity; background median and noise; median star **SNR**; saturated fraction; target in field (from the request) |
| **bias** | median, mean, standard deviation (read-noise estimate, ADU), min, max |
| **dark**, **dark-flat** | median, standard deviation, hot-pixel count (> 5σ), and across the set, dark signal vs exposure |
| **flat** | median ADU as % of saturation, corner-to-center ratio (vignetting), clipped fraction |
| **SER video** | frame count, timestamps present, frame rate from timestamps, statistics of every 100th frame |
| every file | dimensions, bit depth, header hints (`DATE-OBS`, `EXPTIME`, `FILTER`, `IMAGETYP`) shown beside the measurements; mismatches flagged |

**Readers and conversion** (2026-12-09):

| Input | How it's read | Archived |
| --- | --- | --- |
| FITS, `.fz`, multi-extension FITS, data cubes (`NAXIS3`) | astropy; each image HDU or plane is analyzed as its own row | original |
| **XISF** (incl. compressed, multi-image) | **`siril-cli`** converts to a temporary FITS in the task's scratch directory; analysis runs on that; the temporary file is deleted | original XISF only |
| **DSLR raw** (CR2, CR3, NEF, ARW, DNG, ORF, RAF) | `siril-cli` (libraw) converts to a temporary CFA FITS | original |
| SER | our own reader (frames, timestamp trailer) | original |
| **ADV** (IOTA occultation video, v2) | our own reader written from the published ADV specification: frames, GPS/NTP timestamps, status channel | original |
| **AVI** | **`ffmpeg`** decodes to raw frames on a pipe (no timestamps: AVI timing is flagged "none"; time-inserter overlays aren't read) | original |

`siril-cli` and `ffmpeg` run as subprocesses under the §5 exception; their conversion is verified in T-079 on synthetic files (mono and color, compressed and not). The Python `xisf` package and libxisf are **not** used from our code (they're GPL libraries; linking is outside the exception).

### 3.1 Color (one-shot color) and Bayer data

CFA data is detected from the conversion (DSLR raw), a `BAYERPAT` hint, or a statistical test (2×2 periodic pattern in flat-field-like regions). Star measurements on CFA frames use the **2×2 superpixel** (binned) image, and on RGB cubes the green plane; statistics are reported per CFA channel for calibration frames (bias, dark, flat channel balance). Rows record `cfa` and the method.

### 3.2 Masters and stacked frames

A file is flagged **master** (bias/dark/flat/dark-flat) or **stacked** (light) from: the observer's category option "master" (new in the uploader), header hints (`IMAGETYP` containing "master", `NCOMBINE`, `STACKCNT`), or statistics (non-integer values in integer-ADU data, noise far below a single frame's for the measured level). Masters get calibration statistics without per-frame expectations (e.g. no read-noise estimate from a master bias, but its residual pattern); stacked lights get star statistics and a solve, and are excluded from the time-series checks.

### 3.3 Quality flags (per frame) and consistency checks

Thresholds and the checks themselves: `analysis/frame_analysis/quality.py` (flags, set on every row by the analyze task before the summary, T-122) and `trails.py` (the trail finder).

- **Clouds/transparency:** star count and median star flux drop against the set's median while the background rises.
- **Satellite and aircraft trails:** linear features found by a Hough transform on the background-subtracted, star-masked image.
- **Tracking and guiding:** star elongation (eccentricity and its direction), and **drift** between consecutive frames from the plate solutions.
- **Focus:** FWHM/HFR against the set's best.
- **Duplicates:** identical SHA-256 (computed while streaming), or identical pixel statistics with different names.
- **Header consistency:** dark signal rises with the header exposure; capture times are in the response's night, in order, and spaced at least by their exposure; filter hints are consistent with the flats' groups; header WCS (if any) agrees with our solve.

### 3.4 Calibration completeness (per response)

Implemented in `analysis/frame_analysis/quality.py` (`completeness`, `match_darks`, `match_flats`).

For each science group (target, filter, binning, exposure, temperature, CFA): darks with the same exposure (±1 %), temperature (±2 °C) and binning, or a bias plus darks to scale; flats for the filter and binning (and dark-flats or bias for them); masters count. Missing or mismatched calibration is listed with what would fix it.

### 3.5 Request-fit report

Against the request (`shared/requests` evaluators and the request's targets, time and requirements): frames and **total integration per target and filter**; **window coverage** (the share of each window or campaign night covered by usable frames, and the gaps); measured FWHM, SNR and limiting magnitude against the request's thresholds where it has them; exposure against `maxExposure`; timing class (ADV/SER timestamps present) against `timing`; frames flagged by §3.3 excluded and counted. The report is a short checklist like the matching checklist (pass, fail, unknown, with reasons), shown to both parties. **Where (T-100):** `shared/responses/fit.ts` computes it, with the header-consistency findings of §3.3's last bullet, in `AnalysisReadyFunction` once the analysis has finished (the TypeScript request model and evaluators live there, and the night and request are the API's); it is stored on the response as `analysisReport` and returned on `GET /api/responses/{id}` (`analysis.report`). Its rules and thresholds are in that module's header comment. The request model has no FWHM or SNR thresholds, so measured medians are reported without a verdict; limiting magnitude is `unknown` until photometry measures it.

**Plate solving:** `astap_cli` with hints: center from the request's target (or a header WCS), scale from the committed train's summary, search radius 2× the FOV, timeout 60 s per frame. Frames that don't solve get "not solved" and the reason; science stats are reported regardless.

**Summary** (on the response): counts per type; per target and filter: frames, total integration, median FWHM/HFR/SNR, solved fraction; calibration overview. Values that could identify the observer's site are never recorded (`request-responses.md` §6).

**Results:** each row is written to `ResponsesTable` as it finishes (`ANALYSIS#<responseId>#<fileId>#<unit>#<n>`: a file can hold several images and a zip many entries, so unit 0 is a file, unit N + 1 a zip's Nth entry, and the unit's last row is marked final for retries; T-082), so the UI fills in live. At the end, `analysis.csv` and `analysis.json` (schema in `shared/responses/analysis.ts`, shared with the API and site) go into the archive. Rows stay in the table until the request is deleted.

## 4. Archive

- After analysis, a second task streams every file into `responses/<requestId>/<responseId>/archive.tar` in the same category/group layout, with `analysis.csv`, `analysis.json`, `LICENSE.txt` (the accepted license with its version and grantees) and `manifest.json` (each member's name, size, SHA-256 and offset in the tar). It's written by **multipart upload with `StorageClass: GLACIER_IR`**, 128 MB parts, each with a checksum that S3 verifies.
- Zip mode: the zip is copied in place to `GLACIER_IR` (`UploadPartCopy` for large objects); the analysis files and manifest are stored beside it as small objects.
- Only after `CompleteMultipartUpload` succeeds are the originals deleted; the response's file items keep their metadata and point at the manifest entry.
- Retention, moderation removal and erasure (`request-responses.md` §8) delete the archive object (and its side files) instead of individual files.

## 5. Third-party programs and data (CLAUDE.md rule 1 exception)

| Item | Use | License (as found 2026-12-09) | Credit |
| --- | --- | --- | --- |
| **ASTAP command-line solver** (`astap_cli`, Han Kleijn; v2025.07.16, amd64, T-079) | separate executable in the analysis image; our code runs it as a subprocess | MPL-2.0 per the program's help text and its SourceForge page; GPL in older Debian records; treated as GPL under this exception | "Plate solving by ASTAP, Han Kleijn, hnsky.org" |
| **ASTAP star database** (D50, chosen in T-079: fields 0.2°–6°) | data file read only by `astap_cli` | no license file; an extract of Gaia DR3, so the Gaia terms below apply; installed by default (`WITH_D50=1`) under the Gaia decision below | "Star data: ESA/Gaia/DPAC (Gaia DR3), compiled for ASTAP by Han Kleijn" |
| **Siril** (`siril-cli`, Debian package `siril` 1.4.5 from Debian unstable, with libxisf 0.2.15 GPL-3+ and libraw 0.22 LGPL-2.1-or-CDDL-1.0) | separate executable: XISF and DSLR raw → temporary FITS | GPL-3+ | "File conversion by Siril (siril.org)" |
| **FFmpeg** (`ffmpeg`, Debian package 7:9.1-3) | separate executable: AVI → raw frames on a pipe | GPL-2+ as built by Debian | "Video decoding by FFmpeg (ffmpeg.org)" |
| Gaia DR3 (inside the database; the test extract `analysis/test/fixtures/gaia_dr3_m67.csv`, 500 stars) | data read by `astap_cli`; test fixture | **CC BY-NC 3.0 IGO** per the Gaia license page (found 2026-12-09); ESA's archive terms require authorisation (data.licences@esa.int) before commercial use, "including any use or application that directly or indirectly generates a financial gain". The DR3 documentation (and ASTAP's database readme) still says "open and free to use, provided credit is given to 'ESA/Gaia/DPAC'". **Admitted for non-commercial use** as the single non-commercially licensed item under this exception (human decision, 2026-12-09, T-079): **before ObservatoryGrid charges for anything** (pay-per-use downloads, `request-responses.md` decision 7, or any other fee), ESA's written authorisation must be recorded in `analysis/THIRD-PARTY.md`; the human requested it on 2026-12-09. If ESA declines, the human reassesses (another catalogue, or no charging). | "ESA/Gaia/DPAC" |

Versions, sources, checksums and the licenses as found: `analysis/THIRD-PARTY.md`. Conditions of the exception: installed only in the `analysis/` image at build time (pinned version and SHA-256), never committed, never imported or linked by our code, never in the site or API bundles; the image stays in the account's private ECR repository and is never distributed. The HyperLEDA galaxy files that ASTAP offers are **not** installed (non-commercial terms; Gaia DR3 is the only non-commercially licensed item admitted). If the image is ever distributed, the GPL's source obligations apply first. Astrometry.net is not used (its index files have no stated license).

Python dependencies of `analysis/` (astropy, photutils, numpy, scipy, boto3, lz4, zstandard) are checked against the normal allow-list like npm packages.

## 6. Pipeline and infrastructure (`infrastructure/analysis.yaml`)

- **Network:** a VPC with two private subnets (no route to the internet), security group with **no inbound** and outbound 443 only to the endpoints and prefix lists; endpoints as in decision 5; endpoint policies limited to the account's ECR repository, the observations bucket and `ResponsesTable`.
- **ECR:** repository `observatorygrid-analysis`, immutable tags, scan on push, keep the last 5 images.
- **ECS:** a cluster with `FARGATE` and `FARGATE_SPOT` capacity providers; task definitions `analyze` and `archive` (same image, different command; ARM64 if ASTAP's ARM build works, else x86_64; 2 vCPU / 8 GB; 50 GiB ephemeral). Task roles: `GetObject`/`PutObject`/`DeleteObject` and multipart on `responses/*` of the observations bucket, KMS on the observations key, `UpdateItem`/`PutItem`/`Query` on `ResponsesTable`. Logs to a log group with 30-day retention; no file names, header values or coordinates in logs.
- **Step Functions** (standard workflow): `ecs:runTask.sync` on Spot, retried twice (on interruption, once more on-demand), timeouts (analyze 6 h, archive 6 h); failure → status `analysis-failed`, alarm to the existing operator topic. Archive runs only after analysis finishes or fails (files are archived either way). For a response with a `photometryCase` (T-104, `photometry.md` decision 1) a `photometry` task runs between them (Spot, then on-demand); its failure marks only `photometryStatus = failed`, and the archive runs either way. Executions are named after the response id, so a double submit can't start two.
- **IAM exception (approved by the human, 2026-12-10; CLAUDE.md rule 3):** `ecr:GetAuthorizationToken` on `*` for the analysis tasks' `ExecutionRole`, and the same action in the `ecr.api` interface endpoint's policy with the principal `ExecutionRole`. The action has no resource-level permissions, and ECS needs it to pull the image from the private `observatorygrid-analysis` repository; the token grants nothing beyond the role's repository-scoped pull permissions. Nothing else in the analysis stack is on `*`.
- **Start:** `POST /api/responses/{id}/submit` starts the execution (the API's role gets `states:StartExecution` on this one state machine).
- **Image build:** `deploy.py analysis-image` builds and pushes (the human runs it; sessions never touch AWS); `deploy.py analysis` deploys the stack. `infrastructure/README.md` documents both (rule 6).
- **Local:** `analysis/` has its own tests (synthetic star fields rendered with astropy and a small credited Gaia extract under `analysis/test/fixtures/`, with its terms recorded); a container smoke test runs `astap_cli` on a synthetic frame when Docker is available.

**Costs (approximate):** endpoints about $22/month; Fargate Spot about $0.05–0.15 per 1,000 frames; Glacier IR 1 TB for a year about $48 (vs about $276 in Standard); Step Functions negligible.

## 7. API and UI

- `GET /api/responses/{id}/analysis?type=&cursor=` (observer owner and request owner): rows, paged; the summary is on `GET /api/responses/{id}`. `POST /api/responses/{id}/analysis/rerun` (`requests:moderate`, a reason, audited) re-runs a failed analysis in a new execution `<id>.r<n>` (§8; T-082).
- **Results table** on the response page for both parties: a tab per type, sortable columns, the summary row, a progress bar while analyzing, "not solved" reasons, flags where header hints disagree with measurements, and the credit lines (§5) beneath. A CSV export of the table (our analysis, not imagery).
- **License step** (T-075): beneath the license, "Your submission will be analyzed with ASTAP (Han Kleijn, hnsky.org) using star data from ESA/Gaia/DPAC (Gaia DR3); files are converted with Siril (siril.org) and FFmpeg (ffmpeg.org) where needed."
- **Emails:** the researcher on submit (as before) and when the analysis is ready. The tasks cannot reach SES, so the state machine invokes the API stack's `AnalysisReadyFunction` after a finished analysis; it sends once per response (T-082).

## 8. Failure and edge cases

- Spot interruption: Step Functions retries the task; analysis skips files that already have a row; archive restarts its multipart upload.
- A file that can't be read gets a row with the reason; the response still completes.
- `analysis-failed` responses are still archived; an admin can re-run the execution (`requests:moderate`, audited).
- Moderation removal during analysis stops the execution first.

## 9. Not in this plan

- Researcher downloads (pay-per-use, later design).
- Stacking; delivering calibrated frames (photometry calibrates in memory only, `photometry.md`); occultation timing analysis (disappearance/reappearance times).
- Blind solving without hints; Astrometry.net.

## 10. Changes to `request-responses.md`

- §2: decision 6 (researcher downloads) deferred; storage class: Standard until archived, then Glacier IR (no Intelligent-Tiering).
- §3: status `submitted → analyzing → analyzed | analysis-failed → archived`; `receivedAt` is a separate field.
- §5: no download links or script for now.
- §7: the "analysis ready" email.

## 11. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-079 | Analysis image spike: ASTAP CLI and star database pinned, credits recorded, headless solve on a synthetic frame | T-053 | opus |
| T-080 | `analysis/` package: readers (FITS, XISF, SER), per-type statistics, zip streaming and type detection, ASTAP wrapper, results schema | T-079, T-070 | opus |
| T-081 | Analysis infrastructure: private VPC and endpoints, ECR, ECS, task roles, state machine, deploy steps | T-071 | opus |
| T-082 | Pipeline wiring: submit starts the execution, live rows, status, emails, re-run, analysis API | T-080, T-081, T-072, T-073 | opus |
| T-083 | Archive task: one tar per response in Glacier IR, manifest, delete originals; retention, removal and erasure use the archive | T-082, T-074 | opus |
| T-084 | Results table UI for observer and researcher, credits | T-082, T-075, T-076 | sonnet |
| T-098 | Formats: siril-cli and ffmpeg conversion, ADV and SER readers, multi-extension FITS and cubes, Bayer handling, masters and stacks | T-080 | opus |
| T-099 | Quality flags and calibration completeness | T-098 | opus |
| T-100 | Request-fit report and header-consistency checks; API | T-099, T-082 | opus |
| T-101 | UI: quality flags, calibration completeness and request-fit report | T-100, T-084 | sonnet |
| T-085 | Deploy analysis and check (human) | T-083, T-084, T-078, T-101 | — |
