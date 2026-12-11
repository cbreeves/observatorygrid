# Licensing — Observatory Grid

Observatory Grid contains software, documentation, original writing, astronomical imagery, and potentially scientific observation data. These materials are licensed separately.

## Software

Unless otherwise noted, original source code in this repository is licensed under the **Apache License, Version 2.0**. The full license text is available in [LICENSE](LICENSE).

This includes application code, website templates and components, infrastructure definitions, scripts, and software documentation embedded in source files.

## Written content

Unless otherwise noted, original articles, guides, and documentation authored for Observatory Grid are licensed under the **Creative Commons Attribution 4.0 International License (CC BY 4.0)**.

This includes original written content under `site/src/posts/`.

The license permits copying, redistribution, and adaptation, including commercial use, subject to its attribution and other conditions.

License: https://creativecommons.org/licenses/by/4.0/

## Images, illustrations, and branding

Photographs, astronomical images, diagrams, illustrations, logos, and branding are **not automatically covered** by either the Apache 2.0 or CC BY 4.0 licenses.

Each such asset must have its own license or permission statement. Where no explicit license is provided, all rights are reserved by the applicable copyright holder.

The Observatory Grid name and logos are not licensed for use as trademarks.

## Scientific observations and research data

Astronomical observations, FITS files, calibration frames, research submissions, and derived scientific datasets are not covered by the repository's default software or content licenses.

Rights to those materials will be defined separately, taking into account the originating observer, research requirements, provenance, and applicable agreements.

Observations submitted through the platform in response to a science request are licensed under the **Observation License** (`shared/legal/observationLicense.ts`, shown on the site at `/legal/observation-license`; current version 2026-12-09). The observer keeps their rights; the license grants the researcher, their institution and ObservatoryGrid the rights it names. The repository itself still never holds such observations (CLAUDE.md rule 7).

## Third-party material

Third-party software, fonts, themes, images, and other materials retain their original licenses. Nothing in this policy supersedes those licenses.

### Third-party notices in the bundles

The API's Lambda bundles and the website's build include code from npm packages under MIT, BSD, ISC, Apache-2.0 and similar licenses, which require their copyright and license notices to travel with the code. Each bundle ships a notices file (T-123):

- **Website:** `third-party-notices.txt` in the build output, served at `/third-party-notices.txt` and linked from the site's footer ("Third-party notices").
- **API:** `THIRD-PARTY-NOTICES.txt` next to each handler's bundle, `api/dist/<handler>/`, so it is in every deployed function package.

How they are made: `tools/third-party-notices.mjs` runs inside each build (an esbuild plugin in `api/build.mjs`, a Vite plugin in `site/vite.config.ts`). It takes the modules the bundler actually put into the bundle, finds each npm package, and writes its name, version, declared license, source URL, copyright lines and full license text (the package's LICENSE/LICENCE/COPYING file, else the license comment in its bundled files, plus an Apache `NOTICE` file when there is one). For an MPL-2.0 package it also says where the source code form is. Packages with identical texts share one copy. A package whose text can't be found fails the build; its text is then added, after a person has read the license, to `tools/third-party-notices/overrides.json` with where it came from (for example a package that keeps its license only in its README).

The check: the `notices` step of `tools/ci.sh` (`tools/check_notices.py`) reads each bundle's module list that the build leaves in `build/notices/`, derives the bundled packages on its own, and fails if any of them has no entry with a license text in that bundle's notices file, or if a notices file or list is missing or older than its bundle. No new dependency was added for this; the licenses of the dependencies themselves are still checked by the `licenses` step (CLAUDE.md rule 1).

### Gaia DR3 data

`analysis/test/fixtures/gaia_dr3_m67.csv` (500 stars around M67: ra, dec, G; the query is in `analysis/THIRD-PARTY.md`) and ASTAP's D50 star database installed in the frame-analysis image (never committed) are Gaia DR3 data. Credit: **"ESA/Gaia/DPAC"**. As found on 2026-12-09:

- The Gaia DR3 documentation (and ASTAP's database readme): "The Gaia data are open and free to use, provided credit is given to 'ESA/Gaia/DPAC'."
- The Gaia license page (https://www.cosmos.esa.int/web/gaia-users/license): "Gaia data are distributed under the CC BY-NC 3.0 IGO license." ESA's archive terms (https://www.cosmos.esa.int/web/esdc/terms-and-conditions): "Prior to any commercial use by the User of any Data or Data Product, including any use or application that directly or indirectly generates a financial gain, a detailed request for authorisation/licence shall be made by the User by sending email to data.licences@esa.int."

These files are not covered by this repository's Apache-2.0 or CC BY 4.0 licenses. They are admitted for non-commercial use by the human's decision of 2026-12-09 (CLAUDE.md rule 1, `docs/design/frame-analysis.md` §5). ESA's written authorisation was requested on 2026-12-09 and must be recorded in `analysis/THIRD-PARTY.md` before ObservatoryGrid charges for anything.

### Comparison-star sources (photometry)

Comparison-star magnitudes for photometry (`docs/design/photometry.md` §2 decision 3) are third-party
data and are not committed. As of 2026-12-10:

- The **AAVSO Variable Star Plotter** (VSP) and its comparison sequences are **accepted provisionally** by
  the human's decision of 2026-12-10 (T-102). AAVSO publishes no terms of use for VSP
  (`https://www.aavso.org/terms-use` answers 404); its Data Usage Guidelines (2025-10-01) offer "free
  access" and ask only for acknowledgement. Uses: server-side queries, storage with the request, display,
  and export by the observer. Credit: a VSP line and the APASS acknowledgement from the guidelines
  ("This research was made possible through the use of the AAVSO Photometric All-Sky Survey (APASS),
  funded by the Robert Martin Ayers Sciences Fund and NSF AST-1412587"). AAVSO has been asked in writing;
  T-119 records the answer, and the acceptance is withdrawn or adapted if AAVSO objects. **Before
  ObservatoryGrid charges for anything**, AAVSO's written answer must be recorded in `analysis/THIRD-PARTY.md`.
- **Gaia DR3** photometry is not used as a comparison source because of its non-commercial licence (above).

The findings, quotations and conditions are in `analysis/THIRD-PARTY.md` ("Comparison-star sources").

## Exceptions

A license notice attached to an individual file or directory takes precedence over the defaults described here.
