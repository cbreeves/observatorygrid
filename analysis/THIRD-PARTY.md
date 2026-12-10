# Third-party programs and data in the analysis image

Installed in the `analysis/` container image only, at build time, under the CLAUDE.md rule 1 exception
(`docs/design/frame-analysis.md` §5): separate executables run as subprocesses by our code, fetched
with pinned versions and checksums, **never committed, never imported or linked, and the image is
never distributed outside the AWS account**. Facts as found on **2026-12-09** (T-079).

> **Gaia DR3 condition:** the ASTAP star database and the test extract are Gaia DR3 data under
> *CC BY-NC 3.0 IGO*, admitted for non-commercial use by the human's decision of 2026-12-09.
> **Before ObservatoryGrid charges for anything, ESA's written authorisation must be recorded below**
> ("Gaia DR3"). Status on 2026-12-09: requested, not yet received.

## Base image

| | |
| --- | --- |
| Image | `debian:sid-slim@sha256:221cb1673dc474811ff69c5d40750ad1c7043b45df553072709a58328b6a156e` |
| Packages from | `http://snapshot.debian.org/archive/debian/20261208T000000Z unstable main` (signatures checked by apt) |
| License | Debian's packages under their own free licenses (`/usr/share/doc/*/copyright` in the image). On 2026-12-09 none of the 392 installed packages carried AGPL, SSPL, BUSL or non-commercial terms (a grep of every copyright file; the only hits were GPL/LGPL license texts and permissive "commercial or non-commercial" grants). |
| Why sid | Siril 1.4.5 there reads XISF (libXISF) and its `siril-cli` runs headless. trixie's Siril 1.2.6 has no XISF reader and its `siril-cli` exits with "cannot open display"; forky's Siril 1.4.2 crashes (SIGSEGV) loading XISF. The snapshot date freezes every version. |

## Architecture: linux/amd64

ASTAP publishes an aarch64 Linux CLI as well (`astap_command-line_version_Linux_aarch64 v2025.07.16.zip`,
SHA-256 `36779b653e931e7da82698fc269cca965c1fc812cdc1ef94742d56924e7528ae`, a static ARM aarch64 ELF).
It could not be **run** here: the build machine is x86_64 with no arm64 emulation registered
(binfmt_misc) and installing qemu-user-static needs sudo (rule 4). Design §6 prefers ARM64 only "if
ASTAP's ARM build works", so the image is amd64 until someone proves the ARM build (follow-up).

## ASTAP command-line solver (`astap_cli`)

| | |
| --- | --- |
| Version | file `v2025.07.16`; the program reports `CLI-2025.07.14` |
| Source | `https://downloads.sourceforge.net/project/astap-program/linux_installer/older/astap_command-line_version_Linux_amd64%20v2025.07.16.zip` (the project's official SourceForge downloads; `older/` holds versioned files) |
| SHA-256 | `9427d610de7bcb2912ea8a50d5dcab2a45c3795bc375276a20547d24fc0adcae` (zip) |
| Installed as | `/opt/astap/astap_cli`, static x86-64 ELF, linked from `/usr/local/bin/astap_cli` |
| License as found | the program's own help text: "(C) 2018, 2025 by Han Kleijn. License MPL 2.0, Webpage: www.hnsky.org"; the SourceForge project page: "License: Mozilla Public License 2.0 (MPL 2.0)". Older Debian records said GPL. Treated under the rule 1 exception regardless (separate executable, never committed). |
| Credit | "Plate solving by ASTAP, Han Kleijn, hnsky.org" |

## ASTAP D50 star database

| | |
| --- | --- |
| Version | `d50_star_database.zip`, files dated 2023-12-04; 1,476 `d50_*.1476` files, 912 MB unpacked |
| Source | `https://downloads.sourceforge.net/project/astap-program/star_databases/d50_star_database.zip` |
| SHA-256 | `ca89a958ca0808185f0e546541b4ac73addc40fee4ad8bdd8bb79981c1dd8b43` (zip) |
| Installed as | `/opt/astap/d50_*.1476`, by default (`--build-arg WITH_D50=0` leaves it out) |
| Why D50 | 5,000 stars/deg², documented by ASTAP for fields 0.2° < FOV < 6°, which covers our 0.2°–5°. D80 (8,000 stars/deg², ~1.3 GB) only adds fields down to 0.15°. |
| License as found | no license file in the zip; it is an extract of **Gaia DR3**, so the Gaia terms below apply to its content |
| Credit | "Star data: ESA/Gaia/DPAC (Gaia DR3), compiled for ASTAP by Han Kleijn" |

HyperLEDA galaxy files offered by ASTAP are **not** installed (non-commercial terms).

## Gaia DR3 (inside the D50 database; the test extract)

License as found on 2026-12-09:

- `https://www.cosmos.esa.int/web/gaia-users/license`: "Gaia data are distributed under the CC BY-NC
  3.0 IGO license. For details and guidelines concerning commercial use of the Gaia data, please see
  the Terms and Conditions for the use of data in the ESA space science archives."
- `https://www.cosmos.esa.int/web/esdc/terms-and-conditions`: "Data hosted in the ESA Space Science
  Archives are distributed under the CC BY-NC 3.0 IGO licence. … are open and free to use by the User
  subject to proper acknowledgment … Prior to any commercial use by the User of any Data or Data
  Product, including any use or application that directly or indirectly generates a financial gain, a
  detailed request for authorisation/licence shall be made by the User by sending email to
  data.licences@esa.int."
- The Gaia DR3 documentation still carries the older sentence (repeated in ASTAP's database readme):
  "The Gaia data are open and free to use, provided credit is given to 'ESA/Gaia/DPAC'."

**Decision (human, 2026-12-09):** Gaia DR3 data is admitted under the CLAUDE.md rule 1 exception as
its single non-commercially licensed item, for non-commercial use, with the credit "ESA/Gaia/DPAC".
ObservatoryGrid charges nothing today, but planned pay-per-use researcher downloads
(`docs/design/request-responses.md` decision 7) would at least indirectly draw on analysis results that
use Gaia data. **Condition:** before ObservatoryGrid charges for anything (pay-per-use downloads or any
other fee), ESA's written authorisation must be recorded here. If ESA declines, the human reassesses
(another catalogue, or no charging). Every other non-commercial source (e.g. HyperLEDA) stays excluded.

| ESA authorisation | |
| --- | --- |
| Requested | 2026-12-09, by the human, from data.licences@esa.int |
| Received | — (not yet; record the date, reference and scope here when it arrives) |

Credit: **"ESA/Gaia/DPAC"**.

Test extract (committed): `analysis/test/fixtures/gaia_dr3_m67.csv`, 500 stars (columns `ra`, `dec`,
`g`; G from 7.54 to 14.42), SHA-256 `f13116126bea8fbd9194fedae625ece80e6ff165ea84df3dd51c0e4ce56ceee1`,
fetched once on 2026-12-09 from the Gaia archive's TAP service
(`https://gea.esac.esa.int/tap-server/tap/sync`, `REQUEST=doQuery`, `LANG=ADQL`, `FORMAT=csv`) with:

```sql
SELECT TOP 500 ra, dec, phot_g_mean_mag AS g FROM gaiadr3.gaia_source
WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', 132.846, 11.814, 0.37))
  AND phot_g_mean_mag IS NOT NULL ORDER BY phot_g_mean_mag ASC
```

## Siril (`siril-cli`)

| | |
| --- | --- |
| Version | Debian `siril 1.4.5+ds-1+b1`, `siril-common 1.4.5+ds-1`, with `libxisf0 0.2.15-1` (XISF) and `libraw25 0.22.3-2` (DSLR raw), from the snapshot above |
| Checksums | Debian's signed archive (apt verifies each package's SHA-256 against the snapshot's signed index) |
| License as found | `/usr/share/doc/siril/copyright`: GPL-3+ (some files GPL-2+, ISC, MIT, CC0-1.0); libxisf0: GPL-3+ (bundled lz4 BSD-2-Clause, zlib Zlib, pugixml MIT); libraw25: "LGPL-2.1 or CDDL-1.0" |
| Credit | "File conversion by Siril (siril.org)" |

## FFmpeg (`ffmpeg`)

| | |
| --- | --- |
| Version | Debian `ffmpeg 7:9.1-3` (reports `ffmpeg version 9.1-3`), libavcodec63, libavformat63, libavutil61 |
| Checksums | Debian's signed archive, as above |
| License as found | `/usr/share/doc/ffmpeg/copyright`: LGPL-2.1+ with GPL-2+ and GPL-3+ parts; Debian builds with `--enable-gpl` (not `--enable-version3`, not `--enable-nonfree`), so the binary is GPL-2+ |
| Credit | "Video decoding by FFmpeg (ffmpeg.org)" |

## Python and its packages (not GPL; in the image since T-082)

Debian's `python3` 3.14.8-1 and `python3-venv` 3.14.8-1 (with `python3.14` 3.14.10-1; Python-2.0, the PSF
license) from the same snapshot run the analysis package (`frame_analysis`, our code) in a venv at `/opt/venv`.
With Python the image still holds 392 Debian packages (2026-12-10; Siril already pulled in Python), so the base
image's license check above stands.

`analysis/requirements.txt` (numpy, astropy, pyerfa, astropy-iers-data, packaging, PyYAML, lz4, zstandard;
since T-082 also boto3, botocore, s3transfer (Apache-2.0), jmespath, six, urllib3 (MIT) and python-dateutil
(Apache-2.0 OR BSD-3-Clause), for the task's S3 and DynamoDB clients), pinned, installed into the venv as binary
wheels only, and checked against `tools/allowed-licenses.json` by the `licenses` CI step.

## Comparison-star sources (photometry; T-102, 2026-12-10)

Catalog magnitudes for comparison stars (`docs/design/photometry.md` §2 decision 3). They are fetched
outside the analysis network and stored with the request, never installed in the image. **AAVSO VSP
is accepted provisionally (2026-12-10); Gaia DR3 magnitudes are not usable.**
`shared/photometry/comparison-sources.ts` records each candidate, its `usable` flag and its credit
lines. The fetch module (`api/src/lib/comparison-stars.ts`) is not called yet; wiring it in is a
follow-up of T-102.

### AAVSO Variable Star Plotter (VSP) and its comparison sequences: **accepted provisionally (human decision, 2026-12-10)**

**Decision.** AAVSO publishes no terms of use for VSP that we can find, and its Data Usage Guidelines
ask only for acknowledgement. The human decided on 2026-12-10 (T-102) to accept VSP **for now** as a
comparison-star source, for the uses in `docs/design/photometry.md` §2 decision 3: server-side queries
from the requests API (outside the VPC), storage of the sequences with the request, display, and export
by the observer (CSV and AAVSO Extended File Format).

- **Provisional.** The human asked aavso@aavso.org in writing on 2026-12-10 about automated access,
  storage, export, fee-charging use and the credit wording. **T-119** (human) records AAVSO's answer here
  and revisits the decision. If AAVSO objects or sets conditions, VSP goes back to `usable: false` (or
  its use is adapted) before anything depends on it.
- **Before ObservatoryGrid charges for anything**, AAVSO's written answer must be recorded here (the
  same condition as for Gaia DR3; CLAUDE.md rule 1).
- **Credit** (beneath any light curve whose magnitudes use VSP; `comparisonCredits()`):
  1. "Comparison-star sequences from the AAVSO Variable Star Plotter (VSP), American Association of
     Variable Star Observers, aavso.org" (our wording; AAVSO's guidelines have no VSP line).
  2. "This research was made possible through the use of the AAVSO Photometric All-Sky Survey (APASS),
     funded by the Robert Martin Ayers Sciences Fund and NSF AST-1412587" (the APASS acknowledgement,
     word for word from the guidelines; citation: Henden et al., "APASS Data Release 10", AAS 232,
     223.06, 2018).

**The terms page.** `https://www.aavso.org/terms-use` answers 404, in a browser as well (checked by the
human, 2026-12-10).

**AAVSO Data Usage Guidelines** (dated 2025-10-01, three pages;
`https://cdn.aavso.org/archive/sites/default/files/2025-10/Data_Usage_25-10-01.pdf`, supplied by the
human and read in full on 2026-12-10):

- "The AAVSO provides free access to a growing collection of data …" and "We request that all users of
  AAVSO data abide by the guidelines specified below."
- The guidelines concern publications: acknowledge the observers (co-authorship when the data are
  critical), use the recommended acknowledgement text and AAS facility keywords, cite formally, and
  notify aavso@aavso.org of publications. The acknowledgement table covers the AID, sunspot, SID, VSX,
  AVSpec and ExoDB databases, observing campaigns and alerts, and APASS (quoted above).
- They say nothing about VSP, comparison sequences or charts; carry no licence or rights statement; and
  say nothing about automated or API access, storing, redisplaying or exporting data, or commercial use.
  That gap is what the written request to AAVSO asks about.

Earlier findings (automated session, 2026-12-10):

- The API answers at `https://apps.aavso.org/vsp/api/chart/?format=json&ra=…&dec=…&fov=…&maglimit=…`
  (`app.aavso.org` answers 301 to it). The JSON (`chartid`, `photometry: [{auid, ra, dec, label,
  bands: [{band, mag, error}], comments}]`, …) carries **no licence or terms field**. The VSP page
  (`https://app.aavso.org/vsp/`) shows no terms. It says VSP "retrieves comparison and field stars from
  the VizieR catalog service", so some magnitudes may come from other catalogues with their own terms.
- No terms page could be read. AAVSO's website (www, archive and mintaka hosts) answers automated
  clients with HTTP 403 and a bot check. The pages that could not be read were the API documentation
  (`https://aavso.org/apps/api/docs`), the terms of use (`https://www.aavso.org/terms-use`), the "To
  Colleagues Using AAVSO Data" letter, and the Data Usage Guidelines of October 2025
  (`https://mintaka.aavso.org/sites/default/files/2025-10/Data_Usage_25-10-01.pdf`).
- Search-result excerpts only (not read, so not quoted as terms): the 2025 guidelines cover the AAVSO
  International Database, VSX, AVSpec, APASS and SID and ask users to acknowledge AAVSO. The older letter
  says AAVSO data "are and always will be provided free of charge upon request, as a service to the
  scientific community". AAVSO software is "copyrighted by the AAVSO. All rights reserved." None of them
  mentions VSP output, the comparison sequences, automated API use, redistribution or commercial use.
  No Creative Commons licence was found for any of it.

Because the terms were unclear (CLAUDE.md rule 1), VSP was first marked not usable; the human's
provisional decision above replaces that. Stars VSP takes from VizieR are covered by the same decision
and are part of the question put to AAVSO.

### Gaia DR3 photometry: **not usable as a comparison source (non-commercial)**

The human's decision of 2026-12-10 (T-102) leaves Gaia DR3 magnitudes rejected as a comparison source:
the exception of 2026-12-09 is not extended to them.

The licence is the one recorded above under "Gaia DR3" (CC BY-NC 3.0 IGO; ESA's authorisation needed
before any use that "directly or indirectly generates a financial gain"). It was confirmed again on
2026-12-10 on `https://www.cosmos.esa.int/web/gaia-users/license` and
`https://www.cosmos.esa.int/web/esdc/terms-and-conditions`. The decision of 2026-12-09 admits Gaia DR3
only as ASTAP's star database and the test extract (CLAUDE.md rule 1 names those two). Fetching Gaia
magnitudes from the archive and storing them with requests would be a new use, so it stays excluded
unless the human extends the decision. Fetching from the archive would also be a new outbound host
(`gea.esac.esa.int`). If the human does extend it, the credit is "ESA/Gaia/DPAC", with the
acknowledgement from the Gaia DR3 documentation (`sec_credit_and_citation_instructions`): "This work has
made use of data from the European Space Agency (ESA) mission Gaia (https://www.cosmos.esa.int/gaia),
processed by the Gaia Data Processing and Analysis Consortium (DPAC,
https://www.cosmos.esa.int/web/gaia/dpac/consortium). Funding for the DPAC has been provided by national
institutions, in particular the institutions participating in the Gaia Multilateral Agreement."
