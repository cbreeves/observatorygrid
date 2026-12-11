# Science requests and matching

Status: **approved** (2026-12-09), except the Privacy Policy and Terms text in `docs/design/equipment.md` §8, which T-059 approves. Tickets T-062–T-068. Builds on `docs/design/equipment.md` (trains, capability summaries, sites, observer profile), `docs/design/researcher-applications.md` §9.1 (the access rule for researcher details) and `docs/design/authorization.md` (permissions, exclusions).

## 1. Goal

Approved researchers publish **science requests**, choosing a science case whose template asks only for what matters. Observers **search** published requests and see, for each one, whether their equipment and sites can do it, and if not, exactly why, or what they'd need to add. They can **commit** to a request with a chosen train and site, and then **respond** with licensed imagery (`docs/design/request-responses.md`). The researcher sees who committed and with what.

## 2. Decisions (2026-12-09)

1. **Science-case templates**, all in v1: exoplanet transit, variable-star photometry, occultation, astrometry, transient follow-up, spectroscopy, high-speed/lucky imaging, deep imaging, and Custom.
2. **Search shows every published request**, ranked: matches first, then "matches if you add or confirm X", then not possible (with reasons). Researcher details (the 👁 fields) appear only on requests the observer **matches**, per the access rule (§7).
3. **On commit, the researcher sees** the observer's display name, the committed train's capability summary, and the site's location **rounded to 1°**. The observer sees exactly this before confirming. The exact location and the equipment list are never shared.
4. **Notifications** of new matching requests come later, as their own design (the observer profile already stores preferences, unused).
5. ~~**Data isn't hosted**~~ **Superseded (2026-12-09)** by `docs/design/request-responses.md`: ObservatoryGrid hosts submitted imagery under one standard Observation License, and the per-request data terms are removed. Requests may still name an external destination for reports that aren't imagery. The repository never holds observations (CLAUDE.md rule 7).

## 3. A request

### 3.1 Common fields

| Field | Notes |
| --- | --- |
| **title** | ≤ 120 |
| **scienceCase** | one of §4 |
| **summary** | ≤ 2000; what and why, for observers |
| `program` | name and link (e.g. "AAVSO Alert Notice 900", "ExoClock") |
| **credit** | `co-authorship`, `acknowledgement`, `none`, plus optional detail |
| **delivery** | imagery is always submitted as a response on the platform (`request-responses.md`) under the Observation License; plus optional `externalReport` (`aavso`, `mpc`, `exoclock`, `url` with a link) for reports that aren't imagery, and format notes (e.g. "calibrated FITS with DATE-OBS, EXPTIME, FILTER in headers") |
| `reportBy` | date data is wanted by |
| **observersWanted** | how many commitments are useful (1–200; occultations want many chords) |
| `priority` | `normal`, `high`, `urgent` (shown, used in ranking) |

### 3.2 Targets (1–50)

`name`; `raDeg`, `decDeg` (J2000; for a moving object, its position at the middle of the window); `magMin`/`magMax` (brightness range, band noted); `motionArcsecPerMin` (moving objects); `notes`; optional links (finder chart, ephemeris such as the MPC or JPL Horizons page). For occultations, the target is the **star**, and the event has a path (§3.4).

### 3.3 Time: one of three modes

- **windows**: one or more fixed UTC intervals (a transit, with baseline before and after; an occultation's event time ± margin). Optional `minContinuousMin` (continuous coverage needed).
- **campaign**: a date range with a **cadence** (e.g. one series per night, or one point every 15 min while observable) and `minNights`.
- **asap**: start within `withinHours` of publishing, until `untilUtc`.

Observing constraints (all modes): `minAltitudeDeg` (or max airmass), `darkness` (`astronomical`, `nautical`, `any`), `moonMinSepDeg`, `moonMaxIllumPct`.

### 3.4 Location constraints (optional)

- **occultation path:** a centre line (lat/lon points, ≤ 500) plus a half-width in km, and an optional uncertainty in km. An observer matches if a site is within the path, or within the path plus their profile's `travelKm` when they have a portable mount (they'd travel).
- **region:** a latitude/longitude box, for requests that need a region (e.g. southern observers for a far-southern target beyond what the altitude check already implies).

### 3.5 Requirements

A list of `{ key, value, strength }`, where `strength` is `hard` (the request can't be done without it) or `preferred` (ranking only). The keys are §5's registry; templates (§4) choose which appear and their defaults.

### 3.6 Lifecycle

`draft` → `published` → `closed` (by the researcher: enough data) | `cancelled` | `expired` (automatically, when every window, the campaign range or the asap deadline has passed). Researchers edit drafts freely. Editing a published request's requirements, targets or time asks for confirmation, and marks existing commitments "request changed: please re-check". Admins can **unpublish** a request (back to draft, with a reason the researcher sees). Limit: 20 active (draft + published) requests per researcher.

## 4. Templates

A template is a list of the §5 requirements shown (and their defaults and strengths), the time mode it suggests, and help text. Researchers can toggle any shown requirement between hard and preferred, or add any other requirement.

| Science case | Time mode | Requirements shown (defaults) |
| --- | --- | --- |
| **Exoplanet transit** | windows (with 30 min baseline before and after; `minContinuousMin`) | filters any-of (R, V, I, clear; preferred), max exposure (120 s), timing (pc-ntp, ≤ 1000 ms; hard), photometric precision (preferred), FOV min (20′, for comparison stars), mono (preferred), visibility (always) |
| **Variable stars** | campaign (nightly) | filters (Johnson V, B; hard), mono (preferred), magnitude range, limiting magnitude, AAVSO code (preferred), sky quality (preferred), unattended (preferred) |
| **Occultation** | windows (event ± 2 min) | timing (gps-pps or gps-frames, ≤ 10 ms; hard), exposure ≤ 0.1 s or frame rate ≥ 10 fps, video (preferred), global shutter (preferred), occultation path (hard), observers wanted (e.g. 20), limiting magnitude (star mag + 1) |
| **Astrometry** | asap or windows | MPC code (hard), image scale 0.5–3 "/px (preferred), timing (pc-ntp ≤ 500 ms; hard), limiting magnitude, non-sidereal tracking (preferred, hard for fast movers) |
| **Transient follow-up** | asap (within 24 h) | limiting magnitude (hard), filters any-of, unattended (preferred) |
| **Spectroscopy** | windows or campaign | spectrograph R min (hard) and wavelength coverage (hard), limiting magnitude (for the spectrograph; preferred), autoguiding (hard for slit) |
| **High-speed / lucky** | windows | frame rate (≥ 30 fps), max exposure (≤ 0.05 s), image scale max (fine), aperture min |
| **Deep imaging** | campaign | sky quality (Bortle ≤ 4 or SQM ≥ 21), FOV min, filters, total integration (h; preferred), autoguiding (hard) |
| **Custom** | any | none pre-selected |

## 5. Requirement registry (in `shared/requests/`)

Each requirement is an evaluator `(value, train summary, site, profile) → { outcome: pass | fail | unknown, reason, fix? }`. `unknown` means a fact the observer hasn't entered; `fix` names the item, field or section to complete, and the UI links to it. **Unknown is never treated as pass.** Reasons are user-facing sentences ("Your camera records GPS-timestamped frames (±1 ms).", "Needs a spectrograph with R ≥ 1000; this train has none.", "Needs GPS timing; your camera's timing isn't recorded: add it.").

| Key | Value | Uses |
| --- | --- | --- |
| `filters` | any-of / all-of a list of filter kinds | summary filters |
| `mono` | required | summary colour |
| `imageScale` | min/max "/px | summary |
| `fovMin` | arcmin (shorter side) | summary |
| `apertureMin` | mm | optics |
| `limitingMag` | V mag | summary estimate; within ±0.5 of the estimate → `unknown` ("borderline, estimated") |
| `timing` | minimum class and max ms | summary timing |
| `maxExposure` | s (the request needs exposures this short) | camera `minExposureS` ≤ value |
| `frameRate` | fps | camera `maxFps` or `maxFpsRoi` |
| `globalShutter` | required | camera |
| `video` | required | camera |
| `spectroscopy` | R min, wavelength range to cover | summary spectroscopy |
| `nonSidereal` | required | mount |
| `autoguiding` | required | train guider |
| `unattended` | required | train |
| `skyQuality` | Bortle max or SQM min | site |
| `mpcCode` | required | site |
| `aavsoCode` | required | profile |
| `occultationPath` | (from §3.4) | site distance to the path, profile `travelKm`, mount `portable` |
| `region` | (from §3.4) | site |
| `visibility` | always present, not removable | per target and window, from the site: the target reaches `minAltitudeDeg` during `darkness` with the Moon constraints met, for at least `minContinuousMin` (windows), on at least `minNights` (campaign), or within the asap period. Uses **astronomy-engine** (MIT; check and record its license). |
| `availability` | preferred only | profile weekdays and blackout dates vs. the windows |

A **train–site pair** matches a request when every hard requirement passes. The observer **matches** the request when at least one of their pairs does. A pair is **"matches if"** when no hard requirement fails but some are `unknown`.

## 6. Search and commitments

- **Search** `GET /api/requests/search` (permission `observer`, flag `requests`): loads published requests (from a `status` index; fine at hundreds) and evaluates each against every train–site pair of the caller. That means decrypting the caller's own site locations in memory, which is allowed since it's their own data and never returned. The response lists each request with its best outcome (`match`, `match-if`, `no`), the pairs that match, and the requirement results of the best pair (reasons and fixes). Filters: science case, outcome, train, text. Ranking: outcome, then priority, then preferred requirements passed, then soonest window.
- **Request detail** `GET /api/requests/{id}` for observers: the request plus the per-pair checklist.
- **Commit** `POST /api/requests/{id}/commitments` with `{ trainId, siteId, window? }`: allowed only for a pair that matches (re-evaluated server-side). Stored: the observer's display name, a **snapshot** of the train's capability summary at the chosen site (the commit dialog previews exactly this), the site's latitude and longitude **rounded to 1°** (computed at commit; exact values never stored here), the window, the time, and a status (`committed`, `withdrawn`, `needs-recheck` after the request changes; while it needs a re-check it keeps what the researcher changed since, with the old and new values where they are small: `shared/requests/changes.ts`, T-132), plus a count of submitted responses (`request-responses.md`). One commitment per observer per request (they may change it).
- **Researchers** see their requests' commitments (all fields above) at `GET /api/requests/{id}/commitments` (owner only).

## 7. Access rule for researcher details

`researcher-applications.md` §9.1 applies as written: researcher details (the 👁 fields of their approved application) come only from `GET /api/requests/{id}/researcher`, which returns them only to an observer who **matches** that request (§5), recomputed on each call, and only while it is published or they hold a commitment. No listing or search of researchers. Tests must show that a non-matching observer, another researcher, and a signed-out visitor get 403/404. Search results include the researcher's **display name only** for matched requests; otherwise "a verified researcher".

## 8. Privacy and Terms

The policy and Terms text is in `docs/design/equipment.md` §8 (one approval, T-059; applied by T-060): the commitment-sharing row in the Privacy Policy and a "Science requests and your data" section in the Terms. Request content is written by researchers to be read by observers; it is not personal data beyond the researcher's display name, governed by §7 and the Researcher Privacy Notice (whose "shown to observers matched to your requests" wording already covers it).

Erasure: deleting a **researcher** account deletes their requests and the commitments to them. Deleting an **observer** account deletes their commitments. Both are new erasers in `eraseUser`.

## 9. Storage, permissions, flag

- **`RequestsTable`:**
  - `pk = REQ#<id>`, `sk = META` for the request; `sk = COMMIT#<observerSub>` for commitments.
  - GSI `by-status` (`status`, `publishedAt`), for search and expiry.
  - GSI `by-owner` (`ownerSub`, `updatedAt`), for "my requests".
  - GSI `by-observer` (`observerSub`, `committedAt`, on commitment items), for "my commitments".
  - Encrypted with the data key, PITR.
  - Expiry runs on read (search and owner views mark and skip expired requests) and in a daily scheduled sweep.
- **Permissions:**
  - `requests:create`, granted to role `researcher` by bootstrap;
  - `requests:moderate`, granted to `admin`;
  - search and commit need `observer`.
- **Flag:** `requests` (`removeWith: 'T-068'`).
- **Function:** `RequestsFunction`, least-privilege IAM, with KMS decrypt only for the `site-location` context, for search.
- **UI:**
  - left-nav **Find requests** (`observer`), listing requests with outcome badges; detail with the checklist per train–site pair, fix links into `/equipment`, the researcher popup when matched, and a commit dialog that shows exactly what will be shared;
  - **My commitments** (`observer`);
  - **My requests** (`requests:create`): a template-driven wizard (science case → basics → targets → time → requirements → review → publish), and each request's commitments;
  - Admin → **Requests** tab (`requests:moderate`): list and unpublish.

## 10. Not in this plan

- Notifications of new matching requests (decision 4).
- Hosting and uploading data: `docs/design/request-responses.md`.
- An equipment catalog; importing ephemerides automatically (researchers paste coordinates and links).
- Ratings or reputation; messaging between researchers and observers.

## 11. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-062 | `shared/requests`: model, templates, requirement registry, visibility (astronomy-engine), path distance | T-056 | opus |
| T-063 | Requests API: table, researcher CRUD and lifecycle, moderation, expiry, erasers, flag, bootstrap | T-062, T-055 | opus |
| T-064 | Search, commitments and the researcher-details endpoint | T-063, T-057 | opus |
| T-065 | Researcher UI: My requests and the template wizard, commitments view | T-064 | sonnet |
| T-066 | Observer UI: Find requests, checklist with fixes, researcher popup, commit, My commitments | T-064, T-058 | sonnet |
| T-067 | Admin Requests tab (moderation) | T-063 | sonnet |
| T-068 | Deploy science requests and check (human) | T-065, T-066, T-067, T-060, T-061 | — |
