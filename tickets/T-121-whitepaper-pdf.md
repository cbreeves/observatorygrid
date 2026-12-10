---
id: T-121
title: Whitepaper (PDF) on ObservatoryGrid with screenshots, for ESA and AAVSO
milestone: M16 Outreach
status: todo
depends: [T-101, T-105]
size: L
model: opus
human_input: none
---
# T-121: Whitepaper (PDF) on ObservatoryGrid with screenshots, for ESA and AAVSO

## Goal
A detailed, accurate whitepaper on ObservatoryGrid, built as a PDF from sources in the repository, with screenshots of the real app running locally on synthetic demo data. The human attaches it to the licence requests to ESA (data.licences@esa.int, T-120) and AAVSO (aavso@aavso.org, T-119). It must let those readers judge exactly how Gaia DR3 data and AAVSO VSP sequences are used, stored, shown and credited, and how the platform may make money.

## Background
- **Readers:** ESA's data licensing team and AAVSO staff. They're scientifically literate (astronomers, archive and licensing people), not web developers. Lead with what the platform does for observers and researchers, and how third-party data flows through it. Keep implementation detail for the appendix.
- **Why they're reading it:** Gaia DR3 is CC BY-NC 3.0 IGO, and ESA's terms require authorisation before any use that "directly or indirectly generates a financial gain". AAVSO publishes no terms for VSP. Both are admitted for now by the human's decisions of 2026-12-09 and 2026-12-10 (CLAUDE.md rule 1; T-079, T-102, `analysis/THIRD-PARTY.md`). Researcher downloads are planned as pay-per-use (`docs/design/request-responses.md` decision 7). The whitepaper must describe all of this honestly.
- **Sources of truth:** the design documents in `docs/design/` (above all `frame-analysis.md`, `photometry.md`, `request-responses.md`, `science-requests.md`, `equipment.md`, `researcher-applications.md`, `platform-costs.md`, `authorization.md`), `analysis/THIRD-PARTY.md`, `LICENSING.md`, the legal texts in `site/src/legal/` (the Observation License, Terms, Privacy Policy), and the code itself. Every factual claim must match them. Where the documents and the code disagree, the code wins; note the disagreement under Follow-ups.
- **Local app:** `local-infra/` runs the whole app with no AWS (README there; rule 2 allows it). Its seed creates users only (`admin`, `reviewer`, `researcher`, `applicant`, `user`, all `@observatorygrid.test`); equipment, requests, responses and analysis results have to be created for the screenshots. Turn the feature flags on locally. Nothing has been deployed to AWS yet.

## Scope
1. **Document source** in `docs/whitepaper/`: one HTML document (`whitepaper.html`) with a print stylesheet (`whitepaper.css`: A4, page numbers, running header, table of contents with page references, figure numbering, no external fonts or network requests), and `images/` for the screenshots and diagrams. Typography should be sober and readable: a print document, not the website's look. Start the HTML and CSS files with an SPDX comment: `CC-BY-4.0` for the text, `Apache-2.0` for the build scripts.
2. **Content.** Fairly detailed: about 20–30 pages with the figures. At least:
   1. **Summary** (one page): what ObservatoryGrid is, who it's for, its status, and why the reader is receiving it: the specific uses of Gaia DR3 / AAVSO VSP, and the request.
   2. **The idea:** amateur observers have capable equipment and clear nights; researchers need observations that don't always justify professional facilities. Matching requests to equipment, with the science in mind.
   3. **Who uses it:** observers, researchers (vetted by application and review), reviewers and administrators, and what each can see and do.
   4. **Walkthrough with screenshots:** observer equipment, imaging trains and sites (locations private, rounded to about 1° when shared); the researcher application; creating a request from a science-case template with hard and preferred requirements; finding requests and the match checklist; committing; responding (the Observation License step, uploading, submitting); inspection on arrival; the analysis results (plate solving, quality flags, calibration completeness, the request-fit report); photometry and light curves with comparison stars; comments, received, retention and archiving; the admin and moderation tools, briefly; the public platform-costs page.
   5. **The analysis pipeline:** formats and conversion (Siril, FFmpeg), plate solving with ASTAP and its Gaia DR3 D50 star database, the private network with no internet access, what's computed and what's stored, and how credits are shown to users.
   6. **Third-party data (the core section for these readers):** for **Gaia DR3** and **AAVSO VSP** separately: exactly where each is used, how it gets in (ASTAP's database baked into a private container image; VSP queried by the API outside the analysis network, with its query parameters, frequency and time budget), what's stored and for how long, what users see or can export (including AAVSO Extended File Format exports, which observers submit themselves), that nothing is redistributed or offered for download, the credit lines shown and where, rough volumes, and the current decision status, quoted from `analysis/THIRD-PARTY.md`. Mention the other third-party programs (ASTAP, Siril, FFmpeg) and their licences briefly.
   7. **Data rights:** the Observation License and who owns the observations, retention and archive, researchers' access (currently viewing only, no downloads).
   8. **Privacy and security,** briefly: encryption at rest with per-purpose keys, least-privilege access, location rounding, account security, no tracking. Plain language only. No account IDs, ARNs, bucket names or anything else rule 3 forbids.
   9. **Costs and business model:** free today; the public costs page; the planned pay-per-use downloads, mainly to recover storage and data-transfer costs, still undesigned. State plainly that ESA's and AAVSO's answers will be recorded before anything is charged.
   10. **Status and roadmap:** built, deployed and planned, each marked as such, as of the build date. Nothing may read as live if it isn't.
   11. **Acknowledgements and credits:** the full Gaia acknowledgement text, the APASS/AAVSO credits, ASTAP, Siril and FFmpeg.
   12. **Appendices:** an architecture diagram and a data-flow diagram, both original SVG. Draw your own shapes: no AWS architecture icons or other third-party logos. Also a glossary.
3. **Author and contact are never committed.** Use placeholders in the source, filled at build time by `--author` and `--contact` arguments (or environment variables). Without them the PDF shows visible `[Author]` / `[Contact]` placeholders.
4. **Demo data** (synthetic, clearly fictional): a script `local-infra/demo.py` (Apache-2.0, guarded by `local-infra/guard.py` like the others). It creates fictional observers with equipment and sites (invented names; sites at plausible but fictional places), researchers' requests across several science cases (transit, variable star, occultation), commitments, and responses. Their frames come from the analysis tests' synthetic star-field renderer (`analysis/test/`). Analysis results should come from actually running the `analysis/` package (its container or venv) on those frames, so the screenshots show real pipeline output; if that isn't possible locally, write rows that match the results schema and say so in the log. **No real observations, FITS files or research data** (rule 7). No real people's names, addresses or locations. The admin's TOTP secret never appears in a screenshot.
5. **Screenshots:** a Playwright script (`docs/whitepaper/screenshots.mjs`) that signs in as the seeded users, visits each screen in the walkthrough, and saves PNGs to `docs/whitepaper/images/` at a fixed desktop size (1440×900, device scale factor 2), light theme, with the help panel closed. Re-running it against a fresh `local-infra/reset.sh` + `demo.py` should give the same set of images. Crop or annotate where it helps. Add a short caption under each figure.
6. **PDF build:** `docs/whitepaper/build.mjs` renders `whitepaper.html` to `build/whitepaper/observatorygrid-whitepaper.pdf` with Playwright's Chromium, or the installed Chrome via `channel: 'chrome'` if present. It works offline from the committed sources (no local stack needed) and prints the page count. `docs/whitepaper/README.md` gives the commands. Playwright (Apache-2.0) is a devDependency in `docs/whitepaper/package.json` with its lockfile; the `licenses` CI step picks the lockfile up automatically and must pass.
7. **Licensing:** add to `LICENSING.md`: the whitepaper text and its original diagrams are CC BY 4.0; the screenshots show our own UI with synthetic data and carry the same licence. Credit any third-party material.
8. **Self-check:** before marking done, read the built PDF from start to finish against the sources and correct anything inaccurate, overstated or unclear for these readers. Check that every figure is referenced and legible, and that there are no broken references. Record the page count and the list of figures in the Progress log.

## Out of scope
- Sending the emails or deciding anything about the licences (T-119, T-120; the human).
- Changing the app or its behaviour. Anything wrong or ugly you notice in the app goes under Follow-ups.
- Publishing the whitepaper on the site.

## Acceptance criteria
- [ ] `docs/whitepaper/` holds the HTML/CSS source, the images, `screenshots.mjs`, `build.mjs`, `package.json` + lockfile and README; `local-infra/demo.py` creates the synthetic demo data.
- [ ] `node docs/whitepaper/build.mjs` builds `build/whitepaper/observatorygrid-whitepaper.pdf` offline, with author and contact only from arguments.
- [ ] The PDF covers every section in scope item 2, with screenshots of each screen in the walkthrough, and both diagrams.
- [ ] The third-party data section matches `analysis/THIRD-PARTY.md`, `frame-analysis.md` and `photometry.md`, and the code, for Gaia DR3 and AAVSO VSP.
- [ ] Built, deployed and planned are marked accurately; pay-per-use downloads are described honestly.
- [ ] No personal data, real observations, secrets or account-specific identifiers in the sources, images or PDF.
- [ ] `LICENSING.md` covers the whitepaper; `tools/ci.sh` passes.

## Verify
```bash
local-infra/reset.sh &           # full stack with SAM; stays in the foreground, so run it in the background
local-infra/.venv/bin/python local-infra/demo.py   # once the stack is up
node docs/whitepaper/screenshots.mjs
local-infra/down.sh              # after the screenshots
node docs/whitepaper/build.mjs
tools/ci.sh
```

## Follow-ups
-

## Progress log
