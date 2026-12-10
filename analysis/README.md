# analysis/ — frame-analysis container image

Design: `docs/design/frame-analysis.md`. Third-party programs, data, versions, checksums, licenses and
credits: [`THIRD-PARTY.md`](THIRD-PARTY.md). The analysis package itself comes in T-080; this
directory so far holds the image definition (T-079) and its tests.

```
Dockerfile          the image: ASTAP CLI (+ D50 star database with WITH_D50=1), siril-cli, ffmpeg
THIRD-PARTY.md      versions, sources, checksums, licenses as found, credits
bootstrap.sh        analysis/.venv with requirements.txt (pinned; license-checked by tools/ci.sh)
test/test_*.py      unit tests (tools/ci.sh "analysis tests", tools/check.sh --area analysis)
test/synth/         synthetic test files: XISF, DNG and AVI writers, star-field renderer
test/smoke.sh       container smoke test (tools/check.sh --area analysis; not in tools/ci.sh)
```

**Never pushed from a session, never distributed** (CLAUDE.md rules 1 and 2). The human builds and
pushes the image to the account's private ECR repository with `deploy.py analysis-image` (T-081).

## Build and smoke test

The D50 star database is left out unless `WITH_D50=1` (a Dockerfile build argument): it is a Gaia DR3
extract, and the Gaia license is an open question (`THIRD-PARTY.md`, T-079). Without it, and without
the Gaia test extract, the smoke test's solve step only proves `astap_cli` runs, and says it skipped.

```bash
docker build -t observatorygrid-analysis:local analysis/   # first build: several hundred MB of downloads, minutes
analysis/test/smoke.sh                                     # or: tools/check.sh --area analysis
WITH_D50=1 analysis/test/smoke.sh                          # with the D50 star database (+900 MB)
analysis/test/smoke.sh --only xisf --keep                  # one check, keep build/analysis-smoke-*/
```

The smoke test runs every tool with `--network none`, a read-only root file system, all capabilities
dropped and an unprivileged user, as the Fargate task will.

## Plate solving with `astap_cli`

ASTAP needs hints for fast, reliable solving; we always give them (no blind solving).

| Option | Meaning | From |
| --- | --- | --- |
| `-f FILE` | the frame (FITS; also TIFF/PNG/JPEG). The CLI build can't read XISF or raw: convert with siril-cli first | |
| `-ra H` | hint: field center right ascension, in **hours** | request target, or a header WCS |
| `-spd D` | hint: field center **south pole distance** in degrees (declination + 90) | as above |
| `-fov D` | hint: **image height** in degrees (0 = auto) | the train's pixel scale × image height |
| `-r D` | search radius around the hint, degrees | 2 × the FOV (design §3) |
| `-z N` | downsample before solving (0 = auto) | 0 |
| `-s N` | maximum stars used (default 500) | default |
| `-d DIR -D d50` | database directory and name | `/opt/astap`, `d50` |
| `-wcs` | also write `FILE.wcs` as a FITS header in Astrometry.net's style | always |

**Database:** D50 (5,000 stars/deg²), which ASTAP documents for fields 6° > FOV > 0.2°: our target range
is 0.2°–5°. D80 (8,000 stars/deg², 1.3 GB) only adds fields down to 0.15°, which the design doesn't need.

**Results:** next to the input, `FILE.ini` (`KEY=VALUE` lines) and `FILE.wcs`. In the `.ini`,
`PLTSOLVD=T` means solved; then `CRPIX1/2` (the reference pixel, which ASTAP puts at the image
center), `CRVAL1/2` (degrees), `CD1_1…CD2_2`, `CDELT1/2` and `CROTA1/2`; `ERROR=` and `WARNING=`
carry the reasons when it fails or doubts. Center = the WCS at pixel ((W+1)/2, (H+1)/2); pixel scale
= √|det CD| × 3600 ″/px. `analysis/test/smoke.py` (`parse_ini`, `compare_solution`) does exactly this.

**Timeouts:** `timeout 60 astap_cli …` per frame (design §3), with the caller's own timeout a little
longer; a frame that times out is "not solved: timeout".

## Conversions

- **XISF → FITS** and **DSLR raw → CFA FITS**: `siril-cli -d DIR -s SCRIPT` with a script such as
  `requires 1.4.0` / `setext fits` / `load in.xisf` / `save out`. Siril writes FITS rows bottom-up
  (`ROWORDER = 'BOTTOM-UP'`, FITS's own convention); flip to compare with XISF's top-down rows.
  Siril opens the **first** image of a multi-image XISF file.
- **AVI → raw frames**: `ffmpeg -nostdin -v error -i in.avi -f rawvideo -pix_fmt gray|rgb24 pipe:`;
  AVI has no reliable timestamps (design §3).
