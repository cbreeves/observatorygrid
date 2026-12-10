# SPDX-License-Identifier: Apache-2.0
"""Container smoke test of the analysis image (T-079); run through analysis/test/smoke.sh.

Proves, with the network switched off in the container, a read-only root file system and an
unprivileged user:
  1. astap_cli solves a synthetic frame rendered from a Gaia DR3 extract
     (analysis/test/fixtures/gaia_dr3_m67.csv; skipped if the image has no D50), given offset hints, with
     the center within 5″ and the pixel scale within 1 % of the truth;
  2. siril-cli converts XISF (mono and color; UInt8, UInt16, Float32; uncompressed and zlib, lz4,
     lz4hc, zstd, with and without byte shuffling; a multi-image file) to FITS, pixel-exact;
  3. siril-cli converts a DSLR raw (a synthetic DNG) to a CFA FITS, pixel-exact, with its Bayer
     pattern;
  4. ffmpeg decodes AVI (8-bit Y800 and 24-bit BGR) to raw frames on a pipe, pixel-exact;
  5. the task commands (T-082): frame_analysis and its dependencies import in the image's venv, `analyze`,
     `photometry` and `archive` refuse to start without their environment, the archive's license texts are in the
     image (T-083), and BJD_TDB is computed with no network (T-104).

Usage: smoke.py [--image IMAGE] [--keep] [--only solve|xisf|raw|avi|task]...
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess  # nosec B404: runs docker with fixed argument lists
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))

from synth import avi, dng, starfield, xisf  # noqa: E402

IMAGE = "observatorygrid-analysis:local"
SOLVE_TIMEOUT_S = 60  # per frame, as in docs/design/frame-analysis.md §3
CENTER_TOLERANCE_ARCSEC = 5.0
SCALE_TOLERANCE = 0.01

# The synthetic field: M67, 1600 × 1066 px at 1.35″/px (0.60° × 0.40°), turned 20°.
FIELD = starfield.Field(ra=132.846, dec=11.814, scale=1.35, rotation=20.0, width=1600, height=1066)
# Hints as the analysis will give them: a center off by about 0.2°, a scale off by 2 %.
HINT_OFFSET_DEG = (0.15, -0.12)
HINT_FOV_FACTOR = 1.02


class SmokeFailure(AssertionError):
    pass


class SmokeSkipped(Exception):
    pass


# ---------------------------------------------------------------------------------------------------
# Running the container


@dataclass
class Container:
    image: str
    work: Path

    def run(self, *argv: str, timeout: float = 180, stdout_bytes: bool = False) -> subprocess.CompletedProcess:
        cmd = [
            "docker", "run", "--rm", "--network", "none", "--read-only",
            # nosec B108: /tmp is a private tmpfs inside the container (its root file system is read-only)
            "--tmpfs", "/tmp:rw,nosuid,nodev", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
            "--user", f"{os.getuid()}:{os.getgid()}", "-e", "HOME=/tmp",
            "-v", f"{self.work}:/work:rw", "-w", "/work", self.image, *argv,
        ]
        return subprocess.run(cmd, capture_output=True, timeout=timeout, check=False,  # nosec B603: fixed argv
                              text=not stdout_bytes)


def _fail(msg: str, proc: subprocess.CompletedProcess | None = None) -> SmokeFailure:
    if proc is not None:
        out = proc.stdout if isinstance(proc.stdout, str) else proc.stdout[-2000:].decode(errors="replace")
        msg += f"\n  exit {proc.returncode}\n  stdout: {out[-2000:]}\n  stderr: {proc.stderr[-2000:]}"
    return SmokeFailure(msg)


# ---------------------------------------------------------------------------------------------------
# 1. Plate solving


def parse_ini(text: str) -> dict[str, str]:
    """ASTAP's .ini result: KEY=VALUE lines."""
    out = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep:
            out[key.strip()] = value.strip()
    return out


def solution_wcs(ini: dict[str, str]) -> WCS:
    w = WCS(naxis=2)
    w.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    w.wcs.crpix = [float(ini["CRPIX1"]), float(ini["CRPIX2"])]
    w.wcs.crval = [float(ini["CRVAL1"]), float(ini["CRVAL2"])]
    w.wcs.cd = [[float(ini["CD1_1"]), float(ini["CD1_2"])], [float(ini["CD2_1"]), float(ini["CD2_2"])]]
    return w


def separation_arcsec(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    r1, d1, r2, d2 = map(math.radians, (ra1, dec1, ra2, dec2))
    h = math.sin((d2 - d1) / 2) ** 2 + math.cos(d1) * math.cos(d2) * math.sin((r2 - r1) / 2) ** 2
    return math.degrees(2 * math.asin(min(1.0, math.sqrt(h)))) * 3600


def compare_solution(field: starfield.Field, ini: dict[str, str]) -> tuple[float, float]:
    """(center error in arcsec, relative scale error) of an ASTAP solution against the truth."""
    if ini.get("PLTSOLVD") != "T":
        raise SmokeFailure(f"not solved: {ini.get('ERROR') or ini.get('WARNING') or ini}")
    w = solution_wcs(ini)
    cx, cy = (field.width + 1) / 2, (field.height + 1) / 2
    ra, dec = (float(v) for v in w.all_pix2world([[cx, cy]], 1)[0])
    cd = np.array(w.wcs.cd)
    scale = math.sqrt(abs(np.linalg.det(cd))) * 3600
    return separation_arcsec(field.ra, field.dec, ra, dec), abs(scale / field.scale - 1)


def astap_version(c: Container) -> str:
    """astap_cli's version line, proving it runs headless in the container."""
    proc = c.run("astap_cli", "-h", timeout=60)
    line = next((l for l in proc.stdout.splitlines() if l.startswith("ASTAP astrometric solver version")), "")
    if not line:
        raise _fail("astap_cli -h printed no version line", proc)
    return line.removeprefix("ASTAP astrometric solver version ").strip()


def check_solve(c: Container) -> str:
    version = astap_version(c)
    if not starfield.GAIA_M67.exists():
        raise _fail(f"{starfield.GAIA_M67.relative_to(ROOT)} is missing")
    has_d50 = c.run("sh", "-c", "test -f /opt/astap/d50_0101.1476", timeout=60).returncode == 0
    if not has_d50:
        raise SmokeSkipped(f"astap_cli {version} runs; solve not tried: the image has no D50 database "
                           "(built with WITH_D50=0)")
    stars = starfield.load_catalogue()
    frame = starfield.render(FIELD, stars)
    starfield.write_fits(c.work / "frame.fits", frame)
    ra_hint = (FIELD.ra + HINT_OFFSET_DEG[0]) / 15.0  # hours
    spd_hint = FIELD.dec + HINT_OFFSET_DEG[1] + 90.0  # south pole distance, degrees
    fov_hint = FIELD.height_deg * HINT_FOV_FACTOR  # image height, degrees
    radius = 2 * fov_hint
    start = time.monotonic()
    proc = c.run("timeout", str(SOLVE_TIMEOUT_S), "astap_cli", "-f", "/work/frame.fits",
                 "-ra", f"{ra_hint:.6f}", "-spd", f"{spd_hint:.6f}", "-fov", f"{fov_hint:.4f}",
                 "-r", f"{radius:.3f}", "-z", "0", "-d", "/opt/astap", "-D", "d50", "-wcs",
                 timeout=SOLVE_TIMEOUT_S + 30)
    took = time.monotonic() - start
    ini_path = c.work / "frame.ini"
    if not ini_path.exists():
        raise _fail("astap_cli wrote no frame.ini", proc)
    ini = parse_ini(ini_path.read_text(errors="replace"))
    if proc.returncode != 0:
        raise _fail(f"astap_cli failed: {ini.get('ERROR', '')}", proc)
    if not (c.work / "frame.wcs").exists():
        raise _fail("astap_cli wrote no frame.wcs", proc)
    center, scale = compare_solution(FIELD, ini)
    if center > CENTER_TOLERANCE_ARCSEC or scale > SCALE_TOLERANCE:
        raise SmokeFailure(f"solution out of tolerance: center {center:.2f}″ (≤ {CENTER_TOLERANCE_ARCSEC}), "
                           f"scale {scale * 100:.3f} % (≤ {SCALE_TOLERANCE * 100} %)")
    return (f"solved in {took:.1f} s ({starfield.in_frame(FIELD, stars)} catalogue stars in frame): "
            f"center off {center:.2f}″, scale off {scale * 100:.3f} %, CROTA2 {ini.get('CROTA2')}")


# ---------------------------------------------------------------------------------------------------
# 2. XISF and 3. DSLR raw through siril-cli


def siril_convert(c: Container, source: str, target: str) -> Path:
    """Load SOURCE and save it as TARGET.fits in /work with a siril-cli script; return the FITS."""
    script = c.work / f"{target}.ssf"
    script.write_text(f"requires 1.4.0\nsetext fits\nload {source}\nsave {target}\n")
    proc = c.run("siril-cli", "-d", "/work", "-s", f"/work/{script.name}")
    out = c.work / f"{target}.fits"
    if proc.returncode != 0 or not out.exists():
        raise _fail(f"siril-cli could not convert {source}", proc)
    return out


def fits_pixels(path: Path) -> tuple[np.ndarray, fits.Header]:
    """FITS data as stored (NAXIS3, NAXIS2, NAXIS1), and the header. Row 0 is FITS row 1."""
    with fits.open(path) as hdul:
        return np.array(hdul[0].data), hdul[0].header.copy()


def top_down(path: Path) -> tuple[np.ndarray, fits.Header]:
    """Siril's FITS as (channels?, height, width) with row 0 at the top, following its ROWORDER."""
    data, header = fits_pixels(path)
    if header.get("ROWORDER", "BOTTOM-UP").strip().upper() != "TOP-DOWN":
        data = data[..., ::-1, :]
    return data, header


def xisf_cases(rng: np.random.Generator) -> dict[str, list[xisf.Image]]:
    h, w = 61, 83  # odd sizes catch row/column mix-ups
    u16 = rng.integers(0, 65536, (h, w), dtype=np.uint16)
    u8 = rng.integers(0, 256, (h, w), dtype=np.uint8)
    f32 = rng.random((h, w), dtype=np.float32)
    rgb = rng.integers(0, 65536, (3, h, w), dtype=np.uint16)
    smooth = (np.add.outer(np.arange(h), np.arange(w)) * 37 % 4096).astype(np.uint16)  # compressible
    cases = {
        "mono_u16": [xisf.Image(u16)],
        "mono_u8": [xisf.Image(u8)],
        "mono_f32": [xisf.Image(f32)],
        "color_u16": [xisf.Image(rgb)],
        "color_u16_zstd_sh": [xisf.Image(rgb, codec="zstd", shuffle=True)],
        "multi_image": [xisf.Image(u16, image_id="first"), xisf.Image(rgb, image_id="second")],
    }
    for codec in xisf.CODECS:
        cases[f"mono_u16_{codec}"] = [xisf.Image(smooth, codec=codec)]
        cases[f"mono_u16_{codec}_sh"] = [xisf.Image(smooth, codec=codec, shuffle=True)]
    return cases


def check_xisf(c: Container) -> str:
    rng = np.random.default_rng(79)
    done = []
    for name, images in xisf_cases(rng).items():
        xisf.write(c.work / f"{name}.xisf", images)
        out = siril_convert(c, f"{name}.xisf", f"{name}_out")
        got, header = top_down(out)
        want = images[0].pixels  # Siril opens the first image of a multi-image file
        if got.dtype.kind != want.dtype.kind and not (want.dtype == np.uint8 and got.dtype == np.uint16):
            raise SmokeFailure(f"{name}: sample type {want.dtype} became {got.dtype}")
        if got.shape != want.shape:
            raise SmokeFailure(f"{name}: shape {want.shape} became {got.shape}")
        if not np.array_equal(got.astype(np.float64), want.astype(np.float64)):
            diff = np.count_nonzero(got.astype(np.float64) != want.astype(np.float64))
            raise SmokeFailure(f"{name}: {diff} of {want.size} pixels differ")
        done.append(name)
    return f"{len(done)} XISF files pixel-exact: {', '.join(done)}"


def check_raw(c: Container) -> str:
    rng = np.random.default_rng(80)
    h, w = 64, 96
    cfa = rng.integers(0, 4096, (h, w), dtype=np.uint16)  # 12-bit sensor values
    dng.write(c.work / "synthetic.dng", cfa, pattern="RGGB", white_level=4095)
    out = siril_convert(c, "synthetic.dng", "synthetic_dng_out")
    got, header = top_down(out)
    pattern = str(header.get("BAYERPAT", "")).strip()
    if got.shape != cfa.shape:
        raise SmokeFailure(f"DNG: shape {cfa.shape} became {got.shape} (BAYERPAT {pattern!r})")
    if not np.array_equal(got.astype(np.int64), cfa.astype(np.int64)):
        ratio = np.median(got[cfa > 100] / cfa[cfa > 100])
        raise SmokeFailure(f"DNG: {np.count_nonzero(got != cfa)} of {cfa.size} pixels differ "
                           f"(median ratio {ratio:.4f}, BAYERPAT {pattern!r})")
    if pattern != "RGGB":
        raise SmokeFailure(f"DNG: BAYERPAT {pattern!r}, expected 'RGGB' (row order "
                           f"{header.get('ROWORDER', 'unset')})")
    return f"DNG {w}×{h} → CFA FITS pixel-exact, BAYERPAT {pattern}, ROWORDER {header.get('ROWORDER', 'unset')}"


# ---------------------------------------------------------------------------------------------------
# 4. AVI through ffmpeg


def check_avi(c: Container) -> str:
    rng = np.random.default_rng(81)
    n, h, w = 7, 45, 66  # a width that needs DIB row padding for BGR24 (66 × 3 = 198)
    results = []
    for layout, frames, pix_fmt in (
        ("Y800", rng.integers(0, 256, (n, h, w), dtype=np.uint8), "gray"),
        ("BGR24", rng.integers(0, 256, (n, h, w, 3), dtype=np.uint8), "rgb24"),
    ):
        name = f"video_{layout.lower()}.avi"
        avi.write(c.work / name, frames, layout=layout)
        proc = c.run("ffmpeg", "-nostdin", "-v", "error", "-i", f"/work/{name}", "-f", "rawvideo",
                     "-pix_fmt", pix_fmt, "pipe:", stdout_bytes=True)
        if proc.returncode != 0:
            raise _fail(f"ffmpeg could not decode {name}", proc)
        got = np.frombuffer(proc.stdout, dtype=np.uint8)
        if got.size != frames.size:
            raise SmokeFailure(f"{name}: {got.size} bytes decoded, expected {frames.size}")
        if not np.array_equal(got.reshape(frames.shape), frames):
            raise SmokeFailure(f"{name}: decoded frames differ from the source")
        results.append(f"{layout} {n} frames")
    return "AVI → raw frames on a pipe, pixel-exact: " + ", ".join(results)


# ---------------------------------------------------------------------------------------------------
# 5. The task commands (T-082): the package and its dependencies import in the image, `analyze` refuses to run
# without its environment (it never reaches AWS here: --network none), nor do `archive` (T-083), whose
# LICENSE.txt text must be in the image with the package, and `photometry` (T-104), whose BJD_TDB must work offline.


def check_task(c: Container) -> str:
    proc = c.run("/opt/venv/bin/python", "-I", "-B", "-m", "frame_analysis.task", "check", timeout=120)
    if proc.returncode != 0 or '"check": "ok"' not in proc.stdout:
        raise _fail("frame_analysis.task check failed", proc)
    versions = json.loads(proc.stdout.strip().splitlines()[-1])
    proc = c.run("analyze", timeout=120)
    if proc.returncode == 0 or "REQUEST_ID is missing" not in proc.stderr:
        raise _fail("analyze without REQUEST_ID should refuse to start", proc)
    proc = c.run("archive", timeout=120)
    if proc.returncode == 0 or "REQUEST_ID is missing" not in proc.stderr:
        raise _fail("archive without REQUEST_ID should refuse to start", proc)
    proc = c.run("photometry", timeout=120)
    if proc.returncode == 0 or "REQUEST_ID is missing" not in proc.stderr:
        raise _fail("photometry without REQUEST_ID should refuse to start", proc)
    # BJD_TDB and airmass with no network (T-104): the bundled IERS tables and the built-in ephemeris only.
    proc = c.run("/opt/venv/bin/python", "-I", "-B", "-c",
                 "import json\nfrom frame_analysis import times\n"
                 "t = [times.parse_utc('2024-08-15T05:00:00Z')]\n"
                 "bjd, air = times.barycentric(t, 300.18, 22.71, times.Site(33.0, -112.0))\n"
                 "print(json.dumps({'ok': abs(bjd[0] - 2460537.713341406) < 1e-8 and air[0] is not None}))",
                 timeout=120)
    if proc.returncode != 0 or '"ok": true' not in proc.stdout:
        raise _fail("BJD_TDB could not be computed offline in the image", proc)
    proc = c.run("/opt/venv/bin/python", "-I", "-B", "-c",
                 "import json\nfrom frame_analysis import archive\n"
                 "names = sorted(p.name for p in archive.LICENSES.glob('observation-license-*.txt'))\n"
                 "text = archive.license_text({'version': names[-1][len('observation-license-'):-4]})\n"
                 "print(json.dumps({'licenses': len(names), 'ok': 'Observation License' in text}))",
                 timeout=120)
    if proc.returncode != 0 or '"ok": true' not in proc.stdout:
        raise _fail("the archive's license texts are missing from the image", proc)
    return f"python {versions['python']}, numpy {versions['numpy']}, astropy {versions['astropy']}, boto3 {versions['boto3']}"


CHECKS = {"solve": check_solve, "xisf": check_xisf, "raw": check_raw, "avi": check_avi, "task": check_task}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--image", default=IMAGE)
    ap.add_argument("--keep", action="store_true", help="keep the work directory")
    ap.add_argument("--only", action="append", choices=sorted(CHECKS))
    args = ap.parse_args(argv)
    base = ROOT / "build"
    base.mkdir(exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="analysis-smoke-", dir=base))
    failed = 0
    try:
        for name in args.only or CHECKS:
            sub = work / name
            sub.mkdir()
            start = time.monotonic()
            try:
                msg = CHECKS[name](Container(args.image, sub))
                print(f"ok      {name:6} {time.monotonic() - start:5.1f} s  {msg}")
            except SmokeSkipped as why:
                print(f"skipped {name:6} {why}")
            except (SmokeFailure, subprocess.TimeoutExpired) as err:
                failed += 1
                print(f"FAILED  {name:6} {time.monotonic() - start:5.1f} s  {err}")
    finally:
        if args.keep or failed:
            print(f"work directory: {work}")
        else:
            shutil.rmtree(work, ignore_errors=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
