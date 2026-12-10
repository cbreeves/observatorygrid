# SPDX-License-Identifier: Apache-2.0
"""Plate solving with ASTAP's command-line solver (docs/design/frame-analysis.md §3, §5; analysis/README.md).

`astap_cli` is a separate program (CLAUDE.md rule 1 exception): it is only ever run as a subprocess, with a
fixed argument list, a timeout and a scratch directory. We never solve blind: hints come from the request's
target (or, failing that, a header WCS, as a hint only) and the train's pixel scale. The frame is written to
the scratch directory as a bare FITS (pixels, no WCS or pointing keywords), so the solution can only come from
the pixels. Failures map to the schema's SOLVE_REASON_CODES.
"""
from __future__ import annotations

import math
import os
import subprocess  # nosec B404: runs astap_cli with a fixed argument list, never through a shell
import tempfile
import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

SOLVE_TIMEOUT_S = 60.0  # per frame (design §3)
RADIUS_PER_FOV = 2.0  # search radius = 2 × the field height (design §3)
MAX_RADIUS_DEG = 30.0
EXECUTABLE = os.environ.get("ASTAP_CLI", "astap_cli")
DATABASE_DIR = "/opt/astap"
DATABASE = "d50"
# A header WCS whose center is further than this from our solution is flagged (header-wcs-mismatch):
# 10 % of the field height, at least 1′.
WCS_MISMATCH_FOV_FRACTION = 0.1
WCS_MISMATCH_MIN_DEG = 1.0 / 60.0

# astap_cli's exit codes (its documentation, "errorlevel").
EXIT_REASONS = {
    1: ("no-solution", "No plate solution was found near the hint."),
    2: ("too-few-stars", "Too few stars were detected to solve."),
    16: ("solver-error", "The solver could not read the frame."),
    32: ("database-missing", "The star database is missing."),
    33: ("database-missing", "The star database could not be read."),
    34: ("solver-error", "The solver could not write its result."),
}


@dataclass(frozen=True)
class SolverConfig:
    executable: str = EXECUTABLE
    database_dir: str = DATABASE_DIR
    database: str = DATABASE
    timeout_s: float = SOLVE_TIMEOUT_S


@dataclass(frozen=True)
class Hints:
    ra_deg: float
    dec_deg: float
    fov_height_deg: float
    radius_deg: float
    source: str  # "request-target" | "header-wcs"

    def argv(self) -> list[str]:
        return ["-ra", f"{(self.ra_deg % 360.0) / 15.0:.6f}", "-spd", f"{self.dec_deg + 90.0:.6f}",
                "-fov", f"{self.fov_height_deg:.4f}", "-r", f"{self.radius_deg:.3f}"]


def not_solved(code: str, message: str, source: str | None = None) -> dict:
    return {"status": "not-solved", "reason": {"code": code, "message": message}, "hintSource": source,
            "raDeg": None, "decDeg": None, "rotationDeg": None, "scaleArcsecPerPx": None, "fovWidthDeg": None,
            "fovHeightDeg": None, "targetInField": None}


def build_hints(*, target: tuple[float, float] | None, header_center: tuple[float, float] | None,
                scale_arcsec: float | None, height_px: int) -> Hints | dict:
    """Hints for the frame, or a not-solved result saying why there are none."""
    if target is not None:
        (ra, dec), source = target, "request-target"
    elif header_center is not None:
        (ra, dec), source = header_center, "header-wcs"
    else:
        return not_solved("no-hints", "There is no target or header position to solve near.")
    if not (math.isfinite(ra) and math.isfinite(dec) and -90 <= dec <= 90):
        return not_solved("no-hints", "The position hint is not valid.", source)
    if not scale_arcsec or not math.isfinite(scale_arcsec) or scale_arcsec <= 0:
        return not_solved("no-scale", "The equipment's pixel scale is not known.", source)
    fov = scale_arcsec * height_px / 3600.0
    return Hints(ra_deg=ra, dec_deg=dec, fov_height_deg=fov, radius_deg=min(MAX_RADIUS_DEG, RADIUS_PER_FOV * fov),
                 source=source)


def parse_ini(text: str) -> dict[str, str]:
    """ASTAP's .ini result: KEY=VALUE lines."""
    out: dict[str, str] = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep:
            out[key.strip().upper()] = value.strip()
    return out


def _wcs(ini: dict[str, str]):
    from astropy.wcs import WCS

    w = WCS(naxis=2)
    w.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    w.wcs.crpix = [float(ini["CRPIX1"]), float(ini["CRPIX2"])]
    w.wcs.crval = [float(ini["CRVAL1"]), float(ini["CRVAL2"])]
    if all(k in ini for k in ("CD1_1", "CD1_2", "CD2_1", "CD2_2")):
        w.wcs.cd = [[float(ini["CD1_1"]), float(ini["CD1_2"])], [float(ini["CD2_1"]), float(ini["CD2_2"])]]
    else:
        rot = math.radians(float(ini.get("CROTA2", "0")))
        c1, c2 = float(ini["CDELT1"]), float(ini["CDELT2"])
        w.wcs.cd = [[c1 * math.cos(rot), -c2 * math.sin(rot)], [c1 * math.sin(rot), c2 * math.cos(rot)]]
    return w


def solution(ini: dict[str, str], width: int, height: int, target: tuple[float, float] | None,
             source: str) -> dict:
    """The schema's SolveResult from a solved .ini."""
    w = _wcs(ini)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        ra, dec = (float(v) for v in w.all_pix2world([[(width + 1) / 2, (height + 1) / 2]], 1)[0])
    cd = np.array(w.wcs.cd, dtype=float)
    scale = math.sqrt(abs(float(np.linalg.det(cd)))) * 3600.0
    if "CROTA2" in ini:
        rotation = float(ini["CROTA2"])
    else:
        rotation = math.degrees(math.atan2(cd[1, 0], cd[1, 1]))
    in_field = None
    if target is not None:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            x, y = (float(v) for v in w.all_world2pix([[target[0], target[1]]], 1)[0])
        in_field = bool(0.5 <= x <= width + 0.5 and 0.5 <= y <= height + 0.5)
    values = [ra, dec, rotation, scale]
    if not all(math.isfinite(v) for v in values) or scale <= 0:
        return not_solved("solver-error", "The solver's result could not be read.", source)
    return {"status": "solved", "reason": None, "hintSource": source, "raDeg": ra % 360.0, "decDeg": dec,
            "rotationDeg": rotation, "scaleArcsecPerPx": scale, "fovWidthDeg": scale * width / 3600.0,
            "fovHeightDeg": scale * height / 3600.0, "targetInField": in_field}


def write_bare_fits(path: Path, pixels: np.ndarray) -> None:
    """The pixels only, as 32-bit float FITS (NaN → the median): no WCS or pointing keywords for ASTAP to use."""
    from astropy.io import fits

    data = np.asarray(pixels, dtype=np.float32)
    if not np.isfinite(data).all():
        data = np.where(np.isfinite(data), data, np.float32(np.nanmedian(data)))
    fits.PrimaryHDU(data).writeto(path, overwrite=True)


def solve(pixels: np.ndarray, hints: Hints, *, config: SolverConfig = SolverConfig(),
          target: tuple[float, float] | None = None, scratch: Path | None = None) -> dict:
    """Runs astap_cli on PIXELS with HINTS; the schema's SolveResult."""
    return solve_wcs(pixels, hints, config=config, target=target, scratch=scratch)[0]


def solve_wcs(pixels: np.ndarray, hints: Hints, *, config: SolverConfig = SolverConfig(),
              target: tuple[float, float] | None = None, scratch: Path | None = None) -> tuple[dict, Any]:
    """(the SolveResult, the solution as an astropy WCS in PIXELS' 0-based pixel frame, or None when not solved).
    Photometry (T-104) places the target and the catalogue stars with it."""
    result = _solve(pixels, hints, config, target, scratch)
    return result[0], result[1]


def _solve(pixels: np.ndarray, hints: Hints, config: SolverConfig, target: tuple[float, float] | None,
           scratch: Path | None) -> tuple[dict, Any]:
    h, w = pixels.shape
    with tempfile.TemporaryDirectory(prefix="astap-", dir=scratch) as tmp:
        frame = Path(tmp) / "frame.fits"
        write_bare_fits(frame, pixels)
        argv = [config.executable, "-f", str(frame), *hints.argv(), "-z", "0", "-d", config.database_dir,
                "-D", config.database, "-wcs"]
        try:
            proc = subprocess.run(argv, cwd=tmp, capture_output=True, timeout=config.timeout_s,  # nosec B603: fixed argv
                                  check=False, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            return not_solved("timeout", f"The solver took longer than {config.timeout_s:g} s.", hints.source), None
        except (FileNotFoundError, PermissionError):
            return not_solved("solver-missing", "The plate solver is not installed.", hints.source), None
        except OSError:
            return not_solved("solver-error", "The plate solver could not be started.", hints.source), None
        ini_path = frame.with_suffix(".ini")
        ini = parse_ini(ini_path.read_text(errors="replace")) if ini_path.exists() else {}
        if proc.returncode == 0 and ini.get("PLTSOLVD") == "T":
            try:
                result = solution(ini, w, h, target, hints.source)
                return result, (_wcs(ini) if result["status"] == "solved" else None)
            except (KeyError, ValueError, ZeroDivisionError):
                return not_solved("solver-error", "The solver's result could not be read.", hints.source), None
        if proc.returncode in EXIT_REASONS:
            code, message = EXIT_REASONS[proc.returncode]
            return not_solved(code, message, hints.source), None
        if not ini:
            return not_solved("no-output", "The solver wrote no result.", hints.source), None
        if ini.get("PLTSOLVD") == "F" or proc.returncode == 0:
            return not_solved("no-solution", "No plate solution was found near the hint.", hints.source), None
        return not_solved("solver-error", f"The solver failed (exit {proc.returncode}).", hints.source), None


def separation_deg(ra1: float, dec1: float, ra2: float, dec2: float) -> float:
    r1, d1, r2, d2 = map(math.radians, (ra1, dec1, ra2, dec2))
    hav = math.sin((d2 - d1) / 2) ** 2 + math.cos(d1) * math.cos(d2) * math.sin((r2 - r1) / 2) ** 2
    return math.degrees(2 * math.asin(min(1.0, math.sqrt(hav))))


def header_wcs_disagrees(result: dict, header_center: tuple[float, float] | None) -> bool:
    if result.get("status") != "solved" or header_center is None:
        return False
    limit = max(WCS_MISMATCH_MIN_DEG, WCS_MISMATCH_FOV_FRACTION * float(result["fovHeightDeg"]))
    return separation_deg(result["raDeg"], result["decDeg"], *header_center) > limit
