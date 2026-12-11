# Responses to science requests: licensed imagery, uploads and comments

Status: **approved plan** (2026-12-09). The license, Terms and Privacy Policy text in §9 is a **draft** that T-069 approves (legal review recommended). Tickets T-069–T-078. **Amended by `docs/design/frame-analysis.md`** (analysis, archiving to Glacier IR, no researcher downloads yet): where they differ, that document wins. Builds on `docs/design/science-requests.md` (requests, commitments), `docs/design/equipment.md` (trains, sites) and `docs/design/researcher-applications.md` (the researcher's institution).

## 1. Goal

An observer who committed to a request **responds** to it:

```
Commitment ─► New response (night, train, site)
           ─► Accept the Observation License (full text shown; version recorded)
           ─► Upload: one zip, or organized frames (science by target and filter, bias, dark, flat, dark-flat, other)
           ─► Review (inspection warnings) ─► Submit (files frozen)
           ─► Comments between observer and researcher, before and after submitting
Researcher ─► browse the response and its analysis (frame-analysis.md), comment, mark received
           (downloads come later, pay-per-use)
```

This reverses `science-requests.md` decision 5 ("data isn't hosted"): ObservatoryGrid now hosts submitted imagery, under one platform-standard license, for a bounded time.

## 2. Decisions (2026-12-09)

1. **One standard license** for every request (§9.1); the per-request `dataTerms` field is removed. Requests keep their **credit** policy, and may still name an external destination (AAVSO, MPC, ExoClock) for reports that aren't imagery.
2. **Two grants** on submission: to the **researcher and the institution** on their approved application, a perpetual, worldwide, non-exclusive, royalty-free, transferable, **non-commercial** license; and to **ObservatoryGrid**, a perpetual, worldwide, non-exclusive, royalty-free license to host, process and provide the imagery to them. The observer keeps copyright.
3. **FITS location: warn only.** Headers often carry exact coordinates (`SITELAT`, `SITELONG`, `OBSGEO-*`) and the observer's name. The license step says so, and inspection (§6) flags files that contain them; nothing is rewritten. This is the one way an exact location can reach a researcher, by the observer's own upload.
4. **Account deletion keeps submitted files, anonymized.** The observer's identity on responses and comments is pseudonymized like audit entries; files stay for the licensees. Unsubmitted responses are deleted. A deletion-time **action** (warning the observer, and offering to withdraw what's still possible) is designed later (§11); file headers are not scrubbed.
5. **Retention: one year after the request closes** (closed, cancelled or expired). The researcher is emailed 30 days before files are deleted.
6. **Quotas: 200 GB per response, 1 TB stored per observer.** Item caps (T-124, 2026-12-10): at most **20 responses per commitment** (an observer's responses to one request; deleting an unsubmitted one frees its place) and **10,000 files per response** (completed and in progress together), `shared/responses/model.ts`.
7. **Researcher downloads are deferred** (2026-12-09): they will be pay-per-use, designed separately. Until then researchers see responses, inspection and analysis, but can't download files.
8. **Responses hang off a commitment**, one or more per commitment (e.g. one per night). A response replaces "mark delivered".

## 3. A response

| Field | Notes |
| --- | --- |
| `id`, `requestId`, `observerSub`, `observerName` | name is the display name at creation; pseudonymized on erasure |
| `night` | UTC date or the request window it covers |
| `trainSummary`, `siteRegion` | snapshots, as on the commitment (rounded to 1°) |
| `mode` | `zip` or `frames`; switching deletes uploaded files (confirmed) |
| `license` | `{ version, acceptedAt, grantees: { researcherName, institution? } }`, set once; required before any upload |
| `note` | ≤ 4000, the observer's description (conditions, problems, processing done) |
| `externalLinks` | optional links (e.g. the AAVSO submission) |
| `status` | `draft` → `licensed` → `submitted` → `analyzing` → `analyzed` \| `analysis-failed` → `archived`; `removed` (moderation); `files-expired` (retention). `receivedAt` (set by the researcher) is a separate field |
| `bytes`, `fileCount` | totals of completed files |
| `retainUntil` | set when the request closes: close + 365 days |

A **file**: `id`, `category`, `group`, `name`, `bytes`, `s3Key`, `uploadedAt`, `inspection` (§6).

**Categories** (frames mode): `science` (group = target, then filter: `M 57/R`), `bias`, `dark` (group = exposure and temperature, suggested from headers), `flat` (group = filter), `dark-flat` (group = exposure), `other` (logs, timing CSV, notes). Calibration groups can be marked **master** (`frame-analysis.md` §3.2). Zip mode: one file, `archive.zip`.

**Allowed names:** `.fits .fit .fts .fits.fz .fit.fz .xisf .ser .adv .avi .cr2 .cr3 .nef .arw .dng .orf .raf .zip .csv .txt .log` (video and raw formats added 2026-12-09, `frame-analysis.md` §3) (zip only in zip mode; `.csv .txt .log` only in `other`). Names are sanitized (letters, digits, `. _ - +` and spaces; ≤ 200 characters); groups likewise (≤ 80). S3 key: `responses/<requestId>/<responseId>/<category>/<group>/<fileId>-<name>`.

## 4. Uploads

All uploads go **straight from the browser to S3** with short-lived presigned URLs; bytes never pass through Lambda.

- **≤ 100 MB:** a presigned `PUT` (15 minutes), signed with the exact `Content-Length`.
- **> 100 MB (and every zip):** an **S3 multipart upload**. The API creates it; the browser asks for presigned part URLs in batches (64 MB parts, 15 minutes each), uploads up to 4 parts at a time, and asks the API to complete it with the parts' ETags. Uploads resume after a dropped connection (the browser keeps the upload id and asks S3 which parts arrived).
- **Quota:** starting an upload **reserves** the declared size against both quotas (a conditional DynamoDB update, so concurrent uploads can't overshoot); completing it checks the real size (`HeadObject`) and settles the reservation; aborting releases it. A completed object larger than declared, or past the quota, is deleted and refused. A missing object is `409 upload_incomplete`: S3 answers `HeadObject` on a missing key with 403 unless the caller may list the bucket, so the API has `s3:ListBucket` limited to the prefix `responses/` and confirms a 403 by listing that one key (T-124).
- **Caps (T-124):** creating a response counts the observer's responses to the request (consistently, and again after the write, so concurrent creates never leave more than 20). Starting an upload is refused once files and uploads in progress reach 10,000; settling holds completed files to the cap exactly (an upload that would pass it is deleted and refused).
- **Quota repair (T-124):** a release is a delete followed by a counter update, so a failure between them leaves the counter too high (fail safe). Each observer's quota item is in the `by-retention` index under the bucket `QUOTA` (from its first upload); the sweep recomputes it **weekly** from the observer's file and upload items (their responses by `by-observer`) and corrects any drift. The write is conditional on the counters it read, so a quota that changed meanwhile waits for the next run.
- **Browser library:** Uppy (`@uppy/core`, `@uppy/aws-s3`, `@uppy/dashboard`; MIT — confirm with the T-053 license check), driven by our endpoints.
- **Lifecycle:** incomplete multipart uploads are aborted by S3 after 7 days; the reservation is released by the retention sweep.
- **Submit** freezes the response: no uploads or deletions afterwards. Submit is refused while uploads are in progress, when the response has no files, or when a zip lists an executable entry (§6).

## 5. Researcher access

The request's owner (only) sees its responses once **submitted**:

- the file tree by category and group, with each file's inspection summary;
- the frame analysis results table (`frame-analysis.md`), filling in live;
- the accepted license record (version, date, grantees);
- **mark received**.

**No downloads yet** (decision 7). The archive (`frame-analysis.md` §4) already contains `LICENSE.txt` and `manifest.json`, ready for the later pay-per-use download design.

The institution has license rights, not platform access: only the researcher's account will download (once downloads exist). Admins (`requests:moderate`) see response metadata and comments, never file contents, and can **remove** a response's files for abuse (with a reason, audited; the record stays as `removed`).

## 6. Inspection (on arrival)

An S3 event starts **`ObservationInspectFunction`** for each completed object. It never downloads a whole file and never decompresses anything. It ignores `ObjectCreated:Copy` events (the archive task's in-place copy to Glacier IR, T-083, is not an upload) and the objects of a response that is `archived`, `removed` or `files-expired`, without reading them (T-125):

- **FITS** (incl. `.fz`): ranged reads of 2880-byte header blocks (≤ 20 blocks per HDU, first two HDUs) for `DATE-OBS`, `EXPTIME`, `FILTER`, `IMAGETYP`, `XBINNING`, `CCD-TEMP`, `NAXIS1/2`, `OBJECT`, and the **presence** of `SITELAT`, `SITELONG`, `OBSGEO-B/L/X/Y`, `OBSERVER`.
- **XISF:** the XML header (≤ 1 MB), same properties. **SER:** the 178-byte header (frame count, size, timestamps present).
- **Zip:** the end-of-central-directory record and the central directory (≤ 8 MB read from the end): entry names, sizes, compression ratios. A zip with data prepended (a self-extracting archive) keeps its offsets relative to the zip's own start: when no directory lies at the declared offset, it is looked for where it must end (right before the Zip64 record or the end record) and the offsets are shifted by the difference (T-125). Flags: executable entries (`.exe .bat .cmd .com .ps1 .sh .js .vbs .lnk .scr .msi .jar .app .dll`), compression ratio > 100 (refused at submit like executables), absolute or `..` paths.
- **Checks** (warnings shown to both parties; computed against the request): header type doesn't match the category (a "dark" with `IMAGETYP=Light`); filter not among the request's; exposure longer than the request's maximum; `DATE-OBS` outside the response's night or windows; **location or observer name present in the header** (decision 3).
- Results are stored on the file item. Values that could identify the observer (coordinates, names) are recorded only as "present", **never stored or logged**.
- **Check again** (T-125). Inspection that fails with an AWS error after Lambda's two retries leaves a file uninspected, which for a zip blocks submit. Before submit, the observer can ask for a file to be checked again when its inspection failed: none is stored 10 minutes after the upload, or the file couldn't be read (a reader improved since may read it now). `POST /api/responses/{id}/files/{fid}/inspect` (owner only; another observer's response answers 404) runs the same inspection in `ResponsesFunction`, which already has the ranged S3 reads and table access it needs, and returns the file with its result. It is rate-limited per file (one call a minute, 10 in all), claimed with a conditional write (`recheckedAt`, `rechecks`) before anything is read; an AWS error answers 503 and the attempt counts. The observer's file list shows a "Check again" button beside such a file.

## 7. Comments and notifications

- A thread per response; the observer and the request's owner post (≤ 4000 characters, plain text, shown as text, never as HTML). Authors may delete their own comment within 15 minutes; admins may remove any (audited).
- **Emails** (SES, transactional, from the existing sender): the researcher on submission and when the analysis is ready; the other party on a new comment, at most one email per response per recipient per hour; the researcher 30 days before retention deletes files. Emails carry no file names or comment text, only a link.

## 8. Storage, permissions, flag, retention, erasure

- **`ObservationsBucket`:** private (all public access blocked), bucket owner enforced, SSE-KMS with a **dedicated key** `alias/observatorygrid-observations` (bucket key on), TLS-only bucket policy, versioning off, S3 Standard until archived, then one Glacier Instant Retrieval object per response (`frame-analysis.md` §4), lifecycle: abort incomplete multipart uploads after 7 days. **CORS:** `PUT` only, origin = `https://<DomainName>` (never `*`), headers `Content-Type`, `Content-Length`, expose `ETag`, max age 1 h. (Future downloads will be top-level navigations and need no CORS.)
- **`ResponsesTable`:** `pk = REQ#<requestId>`, `sk = RESP#<responseId>` | `FILE#<responseId>#<fileId>` | `CMT#<responseId>#<ts>#<id>` | `UPLOAD#<responseId>#<uploadId>` (in-progress reservations); `pk = OBS#<sub>`, `sk = QUOTA` (bytes stored and reserved). GSIs `by-observer` (`observerSub`, `createdAt`) and `by-retention` (`retainBucket` = month, `retainUntil`). Encrypted with the data key, PITR.
- **Functions** (each least-privilege): `ResponsesFunction` (API: S3 multipart and presign on `responses/*`, KMS `GenerateDataKey`/`Decrypt` on the observations key, `ResponsesTable` read/write, `RequestsTable` read, SES send); `ObservationInspectFunction` (ranged `GetObject` on `responses/*`, KMS `Decrypt`, `UpdateItem` on file items); `ResponsesSweepFunction` (daily: warning emails, deletes expired files by prefix, releases stale reservations, recomputes quota items due for their weekly check, T-124). `ResponsesFunction` also has `s3:ListBucket` on the bucket with the condition `s3:prefix` = `responses/*` (T-124, above). Presigning signs with the function's role, so its policy is exactly what the URLs can do.
- **Permissions:** observer endpoints need `observer` and the caller's own commitment; researcher endpoints need ownership of the request; moderation needs `requests:moderate`.
- **Flag:** `responses` (`removeWith: 'T-078'`); routes and UI are unreachable until it's on.
- **Retention:** when a request leaves `published` (closed, cancelled, expired), its responses get `retainUntil`; the sweep warns at −30 days and deletes at 0, setting `files-expired`. Records and comments stay until the request itself is deleted.
- **Erasure** (`eraseUser` erasers): **observer:** draft and licensed (unsubmitted) responses and their files are deleted; submitted responses and the observer's comments stay with `observerSub`/author pseudonymized (`deleted-user-<id>`, as in audit) and `observerName` replaced; the quota item is deleted. **Researcher:** deleting their requests (`science-requests.md` §8) also deletes those requests' responses, files and comments.
- **Deleting a request** (`DELETE /api/requests/{id}`, drafts only): a draft that was published and unpublished may have responses; deleting it is refused with `409 has_responses` (the researcher cancels it instead, which starts the responses' retention). The requests function checks with its read-only, keys-only access to `ResponsesTable` (T-124); it never deletes responses data. Account deletion's Privacy Policy wording is in §9.3.

## 9. License, Terms and Privacy Policy (draft; T-069 approves)

Stored as `shared/legal/observationLicense.ts` (`version`, `effective`, `text`), shown in full at the license step, included in `LICENSE.txt`, and recorded by version on each response. Changing the text bumps the version; existing responses keep theirs.

### 9.1 Observation License (draft, version 2026-12-09)

> **Observation License**
>
> This license applies to the images, calibration frames, video, timing data and other files you ("the Observer") submit in a response to a science request on ObservatoryGrid ("the Observations"). You keep the copyright and all other rights in your Observations, and you may use them in any way you like.
>
> **1. License to the researcher and their institution.** When you submit a response, you grant to the researcher who published the request, and to the institution named on their approved researcher application (each a "Licensee"), a perpetual, worldwide, non-exclusive, royalty-free, transferable license to use, copy, process, modify, combine with other data, publish and distribute the Observations and works derived from them, **for non-commercial purposes only**. "Non-commercial" means not primarily intended for or directed towards commercial advantage or monetary compensation; publishing in scholarly journals, archives and conferences, and teaching, are non-commercial. A Licensee may transfer or sublicense this license only on these same terms, including the non-commercial limit.
>
> **2. License to ObservatoryGrid.** You also grant ObservatoryGrid a perpetual, worldwide, non-exclusive, royalty-free license to store, copy, inspect, process and host the Observations, and to make them available to the Licensees, for as long as ObservatoryGrid keeps them, and to keep records of this license.
>
> **3. Credit.** Licensees credit you as the request's credit policy states (co-authorship, acknowledgement, or none).
>
> **4. Your promises.** You have the right to grant these licenses; the Observations are your own work or you have permission to submit them; and they contain no one else's personal data beyond what is normal in astronomical file headers.
>
> **5. File headers.** Astronomical files often record your observing site's exact coordinates and your name in their headers. ObservatoryGrid doesn't change your files. If you don't want the researcher to learn your exact location, remove those values before uploading.
>
> **6. Withdrawal.** Before you submit, you may delete your response and nothing is licensed. After you submit, these licenses can't be withdrawn. ObservatoryGrid keeps submitted Observations for one year after the request closes, then deletes its copies; Licensees keep what they downloaded.
>
> **7. No warranty.** The Observations are provided as is, without warranty of any kind.

### 9.2 Terms: replaces the "Science requests and your data" draft in `equipment.md` §8

> **Science requests and your observations.** Each request states its credit policy. Committing to a request shares the details shown when you commit; it doesn't license any data. When you submit a response, you grant the licenses in the Observation License (shown in full before you upload, and linked here) to the researcher, their institution, and ObservatoryGrid. ObservatoryGrid hosts submitted files for one year after the request closes. Don't upload files that aren't yours to license, or anything other than observations and their notes; we may remove responses that break these Terms.

### 9.3 Privacy Policy: new row in "What we collect"

> **Responses to science requests**, if you submit them. Your files, their names and sizes, details read from their headers (date, exposure, filter and frame type; for location and observer name we only note whether they are present), your notes and comments, and a record of the license you accepted. We also measure your frames (for example star sharpness, signal-to-noise and where the telescope pointed) and show the results with your response. The researcher who published the request sees all of these and can obtain copies of your files; note that **file headers may contain your exact site location and name**, which we don't remove. Files are kept for one year after the request closes. If you delete your account, files you submitted stay available to the researcher under the license you granted, with your name removed from our records of them; responses you hadn't submitted are deleted.

And under "Who we share it with": the researcher who published a request you respond to (as above).

### 9.4 `LICENSING.md`

The "Scientific observations and research data" section gains: observations submitted through the platform are licensed under the Observation License (link, current version); the repository still never holds them (CLAUDE.md rule 7).

## 10. API

All under `/api/responses`, flag `responses`.

| Route | Who | |
| --- | --- | --- |
| `POST /api/requests/{rid}/responses` | committed observer | create (`night`, `mode`) |
| `GET /api/responses/mine`, `GET /api/responses/{id}` | owner observer / request owner (submitted only) | |
| `PUT /api/responses/{id}` | owner observer, before submit | note, links, mode |
| `POST /api/responses/{id}/license` | owner observer | `{ version }` must equal the current version |
| `POST /api/responses/{id}/uploads` | owner observer, licensed | `{ category, group, name, bytes }` → presigned PUT, or multipart id and part size |
| `POST /api/responses/{id}/uploads/{uid}/parts` | owner | `{ partNumbers }` (≤ 100 per call) → URLs |
| `GET /api/responses/{id}/uploads/{uid}/parts` | owner | parts S3 has (resume) |
| `POST /api/responses/{id}/uploads/{uid}/complete` / `DELETE …/{uid}` | owner | complete (ETags) / abort |
| `DELETE /api/responses/{id}/files/{fid}`, `DELETE /api/responses/{id}` | owner, before submit | |
| `POST /api/responses/{id}/files/{fid}/inspect` | owner, before submit | "Check again" a failed inspection (§6; rate-limited per file) |
| `POST /api/responses/{id}/submit` | owner | |
| `GET /api/requests/{rid}/responses` | request owner | submitted responses |
| `POST /api/responses/{id}/received` | request owner | |
| `GET`/`POST /api/responses/{id}/comments`, `DELETE …/comments/{cid}` | both parties; admins | |
| `POST /api/responses/{id}/remove` | `requests:moderate` | reason; deletes files |
| `GET /api/responses/{id}/analysis?type=&cursor=` | both parties | frame-analysis rows, paged (frame-analysis.md §7; T-082) |
| `POST /api/responses/{id}/analysis/rerun` | `requests:moderate` | reason; re-runs a failed analysis, audited (frame-analysis.md §8) |

A commitment shows `responses: n`; its `delivered` status and endpoint are dropped from T-064.

## 11. Not in this plan

- The **account-deletion action** (decision 4): telling the observer at deletion what stays and offering to withdraw unsubmitted work. Erasure behaviour itself is in §8.
- Rewriting headers to remove location or names (decision 3).
- Malware scanning of uploads (e.g. GuardDuty Malware Protection for S3, charged per GB). Executable zip entries are refused instead; revisit if responses accept other formats.
- Previews and thumbnails; plate solving; checking calibration quality.
- **Researcher downloads** (pay-per-use; decision 7) and download egress limits. Egress is charged per GB (about $0.09/GB), so a 200 GB response costs about $18 per full download: watch it in the cost report.
- Transfer to archives (AAVSO, MAST); DOIs.

## 12. Tickets

| # | Title | Depends | Model |
| --- | --- | --- | --- |
| T-069 | Approve the Observation License, Terms and Privacy text (human) | — | — |
| T-070 | `shared/responses`: model, names, categories, header readers (FITS, XISF, SER), zip directory reader, checks, license module | T-062 | opus |
| T-071 | Observations storage: bucket, KMS key, CORS, lifecycle, `ResponsesTable`, functions' IAM, deploy docs | T-063 | opus |
| T-072 | Responses API: create, license, uploads (presigned, multipart, quotas), submit, researcher access, moderation, erasers, flag | T-064, T-070, T-071 | opus |
| T-073 | Comments and email notifications | T-072 | sonnet |
| T-074 | Inspection on arrival and the retention sweep | T-072 | opus |
| T-075 | Observer UI: new response, license step, zip and organized-frames uploaders (Uppy), review, submit, my responses | T-072, T-073, T-066 | sonnet |
| T-076 | Researcher UI: responses, file tree, license record, received; admin removal (no downloads) | T-072, T-073, T-065, T-067 | sonnet |
| T-077 | Apply the approved license, Terms, Privacy Policy and `LICENSING.md` text | T-069, T-060 | sonnet |
| T-078 | Deploy responses and check (human) | T-074, T-075, T-076, T-077, T-068 | — |
