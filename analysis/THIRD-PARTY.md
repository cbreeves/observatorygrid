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

## Python packages (not GPL; not in the image yet)

`analysis/requirements.txt` (numpy, astropy, pyerfa, astropy-iers-data, packaging, PyYAML, lz4,
zstandard), pinned and checked against `tools/allowed-licenses.json` by the `licenses` CI step.
