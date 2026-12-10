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
