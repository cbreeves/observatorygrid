# Observers and their equipment

Status: **approved** (2026-12-09), except the policy text in §8, which T-059 approves. Tickets T-055–T-061. Extended the same day with what request matching needs (`docs/design/science-requests.md`): camera timing and speed, timing devices, spectrographs, mount tracking and portability, unattended trains, MPC codes, and an observer profile.

## 1. Goal

Every signed-in user except admins is an observer. Observers record their equipment once, as an inventory, and compose **imaging trains** from it, along with their observing **sites**. Each train gets a computed **capability summary** (image scale, field of view, filters, sampling, payload, automation). Request matching will use these summaries later; this plan only stores and shows them.

## 2. Who is an observer

Observer is a **permission**, not a Cognito group, so nobody has to be added to anything:

- **Default grant:** permission `observer` is granted to *everyone signed in*.
- **Role exclusion:** role `admin` *excludes* `observer` (and `researcher`). An exclusion beats every grant, direct grants included. Making someone an admin suspends their observer and researcher access while they are an admin; removing admin restores it.

This needs two additions to the authorization model (`docs/design/authorization.md`; T-055 updates it):

```
effective = ({authenticated} ∪ defaults ∪ direct ∪ grants(roles)) − exclusions(roles)
```

| pk | sk | Meaning |
| --- | --- | --- |
| `DEFAULTS` | `PERM#<name>` | every signed-in user holds `<name>` |
| `ROLE#<group>` | `EXCL#<name>` | members of `<group>` never hold `<name>` |

Rules (added to "Rules that keep the system safe from its own data"):
- `admin` and `authenticated` can't be excluded or default-granted.
- A role can't both grant and exclude the same permission.
- Defaults and exclusions count as uses of a permission (the `uses` counter from T-052).
- Changes go through the same snapshot, audit and version bump as grants, so they take effect on the next request.

Effects elsewhere:
- The Users tab shows excluded permissions struck through, with the role responsible.
- Assigning a role shows "will lose `observer` (excluded by `admin`)" in the confirmation.
- The Roles tab gains an **Everyone (signed in)** entry (default grants) and an **Excludes** list on each role.
- The review API refuses to approve an application from someone in a role that excludes `researcher` (409 `excluded`), since approval would grant nothing usable.

Bootstrap seeds:
- `PERM#observer`;
- `DEFAULTS/PERM#observer`;
- `ROLE#admin/EXCL#observer` and `ROLE#admin/EXCL#researcher`.

## 3. Inventory items

All in metric units. Every item has `id`, `kind`, `name` (required, ≤ 80), the identity fields `brand` (≤ 60), `model` (≤ 80) and `hwRevision` (hardware revision or version, ≤ 40), all optional, plus optional `notes` (≤ 500) and `weightKg`. The identity fields are for the observer, to tell units apart and keep records. They're shown wherever an item is listed or picked (as "Brand Model (rev X)" after the name), aren't part of the capability summary, and so are never shared with researchers on a commitment (`science-requests.md` §6). They're also the natural key for a future equipment catalog (§9).

| Kind | Fields (required in **bold**) |
| --- | --- |
| `optics` (OTA or lens) | **design** (`refractor`, `newtonian`, `sct`, `rc`, `maksutov`, `astrograph`, `camera-lens`, `other`), **apertureMm**, **focalLengthMm**, `obstructionPct`. Focal ratio is computed. |
| `corrector` | **type** (`reducer`, `flattener`, `reducer-flattener`, `barlow`, `coma-corrector`), **factor** (e.g. 0.8, 1.0, 2.0), `backFocusMm` |
| `camera` | **cameraKind** (`astro`, `dslr`, `mirrorless`, `planetary`), **colour** (`mono`, `osc`), `bayer` (`RGGB`, `BGGR`, `GRBG`, `GBRG`, required when `osc`), **pixelUm**, **widthPx**, **heightPx**, `cooled` (Δ °C below ambient), `bitDepth`, `readNoiseE`, `fullWellE`, `peakQePct`. Speed and timing: `shutter` (`rolling`, `global`), `minExposureS`, `maxFps` (full frame), `maxFpsRoi`, `video` (records SER/AVI), `timing` (`none`, `pc-ntp`, `pc-gps-pps`, `gps-frames`: frames timestamped by an on-board GPS) with `timingAccuracyMs`. Sensor size is computed. |
| `filter` | **filterKind** (`L`, `R`, `G`, `B`, `Ha`, `OIII`, `SII`, `dual-band`, `tri-band`, `uv-ir-cut`, `light-pollution`, `johnson-U/B/V/R/I`, `sloan-u/g/r/i/z`, `other`), `centreNm`, `bandwidthNm`, **size** (`1.25in`, `2in`, `31mm`, `36mm`, `50mm`, `other`) |
| `filter-wheel` | **slots** (1–12), **size** (as filter) |
| `mount` | **mountType** (`geq`, `fork`, `alt-az`, `harmonic`, `tracker`), **payloadKg**, `goto`, `guidedRmsArcsec`, `nonSidereal` (can track comets and asteroids at their own rate), `portable` |
| `guider` | **guiderType** (`guide-scope`, `oag`); `apertureMm`, `focalLengthMm` (guide scope) |
| `focuser` | **motorised**, `rotator` |
| `timing-device` | **deviceType** (`video-time-inserter`, `gps-pps-receiver`, `ntp-server`), **accuracyMs** |
| `spectrograph` | **specType** (`slitless-grating`, `slit`, `echelle`, `fibre`), **resolvingPower** (R), **minNm**, **maxNm**, `linesPerMm` |

Validation (in `shared/`, used by both the API and the form): numbers positive and within plausible bounds (for example aperture 10–2000 mm, focal length 10–20000 mm, pixel 1–30 µm, 100–20000 px per side, factor 0.3–5), `bayer` required only for `osc`.

## 4. Imaging trains

A train has `id`, `name`, and slots that refer to items **by id**:

| Slot | Kind | |
| --- | --- | --- |
| mount | `mount` | required |
| optics | `optics` | required |
| corrector | `corrector` | optional |
| camera | `camera` | required |
| filters | either `filter-wheel` plus `wheelSlots` (slot number → `filter` id), or one fixed `filter`, or none | optional |
| guiding | `guider` plus a guide `camera` | optional |
| focuser | `focuser` | optional |
| timing | `timing-device` | optional (a camera with `timing: gps-frames` counts as its own timing source) |
| spectrograph | `spectrograph` | optional |
| site | a site id | optional (the default site for this train) |

A train also has `unattended` (true when it can run a night without the observer present: scheduler, roof control, safety monitor).

The API refuses a train that refers to a missing item or an item of the wrong kind, a filter whose size differs from its wheel's, or more wheel slots than the wheel has.

### 4.1 Capability summary (computed, stored on the train)

| Value | Formula / rule |
| --- | --- |
| effective focal length | focalLengthMm × corrector factor (1 if none) |
| focal ratio | effective focal length ÷ apertureMm |
| image scale ("/px) | 206.265 × pixelUm ÷ effective focal length |
| sensor size (mm) | widthPx × pixelUm ÷ 1000, heightPx × pixelUm ÷ 1000 |
| field of view (arcmin) | 3437.75 × sensor side ÷ effective focal length, per side |
| resolving power (") | Dawes: 116 ÷ apertureMm |
| sampling | with the train's site seeing (FWHM "): pixels per FWHM = seeing ÷ scale; `under` < 2, `good` 2–3.5, `over` > 3.5; `unknown` without a site or seeing. For `osc` cameras, the note "colour sensor: effective sampling is about half". |
| filters | the filter kinds available (all wheel slots, or the fixed filter); `none` for an unfiltered train |
| colour | `mono` or `osc` (from the camera) |
| payload | the sum of `weightKg` of every item except the mount; `ok` ≤ 70% of the mount's payloadKg, `caution` 70–100%, `over` > 100%, `unknown` if any weight is missing |
| automation | `autofocus` (motorised focuser), `rotator`, `guided` (a guider present), `goto` (mount), `nonSidereal` (mount), `unattended` (train), `portable` (mount) |
| timing | the best of the camera's timing and the timing device: class (`none` < `pc-ntp` < `pc-gps-pps` < `gps-frames`) and accuracy in ms; `unknown` if the camera's timing isn't entered |
| speed | camera `minExposureS`, `maxFps`, `maxFpsRoi`, `shutter`, `video` (each `unknown` if not entered) |
| spectroscopy | from the spectrograph: R and wavelength range; `none` without one |
| limiting magnitude (estimate) | V magnitude reaching SNR 10 in 60 s, from aperture and obstruction, camera QE and read noise, pixel scale, the site's sky brightness (SQM, or Bortle converted with the table in `shared/`) and seeing (aperture photometry radius = 1.5 × FWHM). Constants are documented in code and tested on a worked example. Labelled *estimate*; `unknown` if QE, read noise or sky brightness are missing. |

The summary is recomputed whenever the train or any item it uses changes, in the same transaction. Matching (later) reads only summaries.

## 5. Sites

`id`, **name**, **location** (exact latitude and longitude, kept private: §6), `permanent` (a fixed observatory, as opposed to a temporary or travel site), `mpcCode` (Minor Planet Center observatory code, 3 characters), `elevationM`, sky quality (`bortle` 1–9 or `sqm` 16–22.5), `seeingArcsec` (typical FWHM), `horizonMinAltDeg` (0–60; optionally a per-direction horizon of 8 or 16 compass points), **timeZone** (IANA name).

## 5.1 Observer profile

One per observer: `aavsoCode` (AAVSO observer code), `programs` (programs they take part in, e.g. ExoClock, AAVSO, IOTA, MPC; a fixed list plus other), `travelKm` (how far they'll travel for an event such as an occultation; 0 = only from their sites), `availability` (weekdays they usually observe, and blackout date ranges), and `notifications` (reserved for the later notification feature; stored, unused for now).

## 6. Privacy and security

- **Visibility:** only the observer reads or changes their equipment and sites. Admins don't browse them, and there is no admin endpoint for them. What a researcher may see is decided with the request design; matching reads summaries only.
- **Exact locations, encrypted:** latitude and longitude are stored **encrypted with the API data key** (`alias/observatorygrid-api-data`), with encryption context `{ purpose: 'site-location', sub }`. Anyone reading the table, in the console or a backup, sees only ciphertext. The equipment function's IAM allows `kms:Encrypt`/`kms:Decrypt` on that key only with that `purpose` in the context. Locations are never logged, never sent to usage counting, and never included in errors.
- **Erasure:** account deletion deletes the user's whole `EquipmentTable` partition (a new eraser in `eraseUser`).
- **Privacy Policy:** a new row (§8), approved before the flag is turned on for everyone.

## 7. API, storage and UI

- **Table** `EquipmentTable`: `pk = USER#<sub>`, `sk = ITEM#<id>` | `TRAIN#<id>` | `SITE#<id>` | `PROFILE`, encrypted at rest with the data key, point-in-time recovery like the other tables. One `Query` loads an observer's everything. Limits: 200 items, 50 trains, 10 sites.
- **Function** `EquipmentFunction`, routes under `/api/equipment`, all `auth: 'observer'`, `flag: 'observers'`:
  - `GET /api/equipment`: items, trains with summaries, and sites with decrypted locations;
  - `POST`/`PUT`/`DELETE /api/equipment/items/{id}`, `/trains/{id}`, `/sites/{id}`; `PUT /api/equipment/profile`.
  - Deleting an item a train uses, or a site a train uses, is refused with 409 listing the trains.
  - Editing an item recomputes the summaries of every train using it (one `TransactWriteItems`, at most 100 items).
- **Flag** `observers` (declared in `api/src/lib/flags.ts`, `removeWith: 'T-061'`). Bootstrap seeds the routes' requirement (`observer`).
- **UI** `/equipment`, a left-nav item **Equipment** (`access: { feature: 'observers', permission: 'observer' }`), built from the `site/src/ui` primitives (`docs/design/ui.md`), with four tabs (Inventory, Imaging trains, Sites, **Profile**: the §5.1 fields):
  - **Inventory:** a compact table grouped by kind; add or edit in a label-left form showing only the chosen kind's fields; units shown beside the controls.
  - **Imaging trains:** a list of trains with their key numbers (focal length, f/, "/px, FOV, filters, sampling badge). The builder has one select per slot, filtered by kind, beside a live capability panel that recomputes as you choose, using the same `shared/` math as the API.
  - **Sites:** name, location (latitude and longitude inputs), sky, seeing, horizon, time zone.
- **Usage:** `/equipment` is counted like other app pages (page pattern only).

## 8. Privacy Policy and Terms additions (proposed; T-059 approves)

In "What we collect":

> **Equipment and observing sites**, if you add them. Your equipment list, imaging trains, and observing sites, including their exact location. Used to show you your setup's capabilities and, when research requests arrive, to match you with requests your equipment and sky suit. Only you can see them; site locations are stored encrypted. Deleted with your account.

And, for science requests (`docs/design/science-requests.md` §8):

> **Request commitments**, if you commit to a researcher's request. The researcher who published it sees your display name, the capability summary of the equipment you chose (for example focal length, image scale and filters), and your site's location rounded to about 1° (roughly 100 km). Your exact location and your equipment list are never shared. Withdrawing a commitment removes it from their view; deleting your account removes all your commitments.

In the Terms, a section **Science requests and your data**:

> Each request states its credit policy (co-authorship, acknowledgement, or none). Committing to a request shares the details shown when you commit; it doesn't license any data. Data you submit in response to a request is licensed only when you submit it, under the terms shown at that point.

(Revised 2026-12-09: the earlier draft said ObservatoryGrid doesn't host observations. Hosting, the Observation License and their Terms and Privacy text are in `docs/design/request-responses.md` §9, approved separately by T-069.)

The effective dates of both documents are bumped.

## 9. Not in this plan

- Request matching and what researchers see (the requests design).
- An equipment catalog to pick items from (every candidate dataset needs a recorded license, CLAUDE.md rule 1).
- Importing N.I.N.A. equipment profiles.
- Back-focus and spacing calculations across the train.

## 10. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-055 | Role exclusions and default grants (§2) | — | opus |
| T-056 | `shared/` equipment schemas, validation and optics math (§3–§5, §4.1) | — | sonnet |
| T-057 | Equipment API, table, encrypted locations, eraser, flag (§6, §7) | T-055, T-056 | opus |
| T-058 | Equipment UI: inventory, train builder, sites (§7) | T-057 | sonnet |
| T-059 | Approve the Privacy Policy addition (human) | — | — |
| T-060 | Apply the approved Privacy Policy addition | T-059 | sonnet |
| T-061 | Deploy observers and equipment, and check (human) | T-058, T-060 | — |
