# SPDX-License-Identifier: Apache-2.0
"""The astap_cli wrapper (frame_analysis.astap, T-080) against a stub executable (test/astap_stub.py): hints and
their precedence, the argument list, the bare frame it is given, result parsing, and every failure mapped to a
reason. The real solve is T-079's container smoke test (analysis/test/smoke.sh)."""
from __future__ import annotations

import math
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from astropy.io import fits

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from astap_stub import Stub, solved_ini  # noqa: E402
from frame_analysis import astap  # noqa: E402
from synth import starfield  # noqa: E402

FIELD = starfield.Field(ra=132.846, dec=11.814, scale=1.35, rotation=20.0, width=320, height=200)
PIXELS = np.random.default_rng(1).normal(1000, 10, (FIELD.height, FIELD.width)).astype(np.float32)


class HintTest(unittest.TestCase):
    def test_target_wins_over_header_wcs(self):
        h = astap.build_hints(target=(10.0, 20.0), header_center=(30.0, 40.0), scale_arcsec=2.0, height_px=1800)
        self.assertIsInstance(h, astap.Hints)
        self.assertEqual((h.ra_deg, h.dec_deg, h.source), (10.0, 20.0, "request-target"))
        self.assertAlmostEqual(h.fov_height_deg, 1.0)
        self.assertAlmostEqual(h.radius_deg, 2.0)  # 2 × the field height (design §3)
        h = astap.build_hints(target=None, header_center=(30.0, 40.0), scale_arcsec=2.0, height_px=1800)
        self.assertEqual((h.ra_deg, h.dec_deg, h.source), (30.0, 40.0, "header-wcs"))

    def test_argv_units_are_hours_and_south_pole_distance(self):
        h = astap.Hints(ra_deg=150.0, dec_deg=-30.0, fov_height_deg=0.75, radius_deg=1.5, source="request-target")
        self.assertEqual(h.argv(), ["-ra", "10.000000", "-spd", "60.000000", "-fov", "0.7500", "-r", "1.500"])
        self.assertEqual(astap.Hints(-15.0, 0, 1, 2, "x").argv()[1], "23.000000")  # RA wrapped into 0–24 h

    def test_no_blind_solving_and_no_scale(self):
        r = astap.build_hints(target=None, header_center=None, scale_arcsec=1.0, height_px=100)
        self.assertEqual((r["status"], r["reason"]["code"]), ("not-solved", "no-hints"))
        for scale in (None, 0.0, -1.0, float("nan")):
            r = astap.build_hints(target=(1.0, 2.0), header_center=None, scale_arcsec=scale, height_px=100)
            self.assertEqual(r["reason"]["code"], "no-scale")
        r = astap.build_hints(target=(1.0, 95.0), header_center=None, scale_arcsec=1.0, height_px=100)
        self.assertEqual(r["reason"]["code"], "no-hints")

    def test_radius_is_capped(self):
        h = astap.build_hints(target=(1.0, 2.0), header_center=None, scale_arcsec=200.0, height_px=4000)
        self.assertEqual(h.radius_deg, astap.MAX_RADIUS_DEG)


class SolveTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        (self.dir / "stub").mkdir()
        (self.dir / "scratch").mkdir()
        self.hints = astap.Hints(ra_deg=FIELD.ra + 0.1, dec_deg=FIELD.dec - 0.1, fov_height_deg=0.075,
                                 radius_deg=0.15, source="request-target")

    def tearDown(self):
        self.tmp.cleanup()

    def run_stub(self, *, target=None, timeout=20.0, **stub_args) -> tuple[dict, Stub]:
        stub = Stub(self.dir / "stub", **stub_args)
        config = astap.SolverConfig(executable=str(stub.path), database_dir="/db", database="d50", timeout_s=timeout)
        result = astap.solve(PIXELS, self.hints, config=config, target=target, scratch=self.dir / "scratch")
        return result, stub

    def test_solved_result_is_parsed(self):
        result, stub = self.run_stub(ini=solved_ini(FIELD), target=(FIELD.ra, FIELD.dec))
        self.assertEqual(result["status"], "solved")
        self.assertIsNone(result["reason"])
        self.assertLess(astap.separation_deg(result["raDeg"], result["decDeg"], FIELD.ra, FIELD.dec) * 3600, 0.01)
        self.assertAlmostEqual(result["scaleArcsecPerPx"], FIELD.scale, places=6)
        self.assertAlmostEqual(result["rotationDeg"], FIELD.rotation)
        self.assertAlmostEqual(result["fovWidthDeg"], FIELD.scale * FIELD.width / 3600)
        self.assertAlmostEqual(result["fovHeightDeg"], FIELD.height_deg)
        self.assertTrue(result["targetInField"])
        self.assertEqual(result["hintSource"], "request-target")
        # The arguments: the hints, auto downsampling, the database, and a WCS file.
        self.assertEqual(stub.arg("-ra"), f"{(FIELD.ra + 0.1) / 15:.6f}")
        self.assertEqual(stub.arg("-spd"), f"{FIELD.dec - 0.1 + 90:.6f}")
        self.assertEqual(stub.arg("-fov"), "0.0750")
        self.assertEqual(stub.arg("-r"), "0.150")
        self.assertEqual((stub.arg("-z"), stub.arg("-d"), stub.arg("-D")), ("0", "/db", "d50"))
        self.assertIn("-wcs", stub.argv)
        # The frame it got: our pixels, in the scratch directory, and no WCS or pointing keywords.
        self.assertTrue(stub.arg("-f").startswith(str(self.dir / "scratch")))
        with fits.open(stub.last_frame) as hdul:
            np.testing.assert_array_equal(hdul[0].data, PIXELS)
            keys = set(hdul[0].header)
        self.assertFalse(keys & {"CRVAL1", "CRVAL2", "CTYPE1", "RA", "DEC", "OBJCTRA", "OBJCTDEC", "EXPTIME"})
        # The scratch directory is cleaned up.
        self.assertEqual(list((self.dir / "scratch").iterdir()), [])

    def test_target_outside_the_field(self):
        result, _ = self.run_stub(ini=solved_ini(FIELD), target=(FIELD.ra + 1.0, FIELD.dec))
        self.assertFalse(result["targetInField"])
        result, _ = self.run_stub(ini=solved_ini(FIELD), target=None)
        self.assertIsNone(result["targetInField"])

    def test_solution_from_cdelt_and_crota_only(self):
        ini = {k: v for k, v in solved_ini(FIELD).items() if not k.startswith(("CD1_", "CD2_"))}
        result, _ = self.run_stub(ini=ini)
        self.assertEqual(result["status"], "solved")
        self.assertAlmostEqual(result["scaleArcsecPerPx"], FIELD.scale, places=6)

    def test_failures_map_to_reasons(self):
        cases = [
            (dict(exit_code=1, ini={"PLTSOLVD": "F", "ERROR": "No solution found!"}), "no-solution"),
            (dict(exit_code=2, ini={"PLTSOLVD": "F"}), "too-few-stars"),
            (dict(exit_code=16, ini=None), "solver-error"),
            (dict(exit_code=32, ini=None), "database-missing"),
            (dict(exit_code=33, ini=None), "database-missing"),
            (dict(exit_code=0, ini=None), "no-output"),
            (dict(exit_code=0, ini={"PLTSOLVD": "F"}), "no-solution"),
            (dict(exit_code=0, ini={"PLTSOLVD": "T", "CRVAL1": "x"}), "solver-error"),
            (dict(exit_code=0, ini={"PLTSOLVD": "T", "CRPIX1": "1", "CRPIX2": "1", "CRVAL1": "1", "CRVAL2": "2",
                                    "CD1_1": "0", "CD1_2": "0", "CD2_1": "0", "CD2_2": "0"}), "solver-error"),
            (dict(exit_code=7, ini={"ERROR": "something"}), "solver-error"),
        ]
        for args, code in cases:
            with self.subTest(args=args):
                result, _ = self.run_stub(**args)
                self.assertEqual(result["status"], "not-solved")
                self.assertEqual(result["reason"]["code"], code)
                self.assertEqual(result["hintSource"], "request-target")
                self.assertTrue(all(result[k] is None for k in ("raDeg", "decDeg", "scaleArcsecPerPx")))
                # The solver's own words never reach the row (they could carry paths or header text).
                self.assertNotIn("something", result["reason"]["message"])

    def test_timeout(self):
        result, _ = self.run_stub(ini=solved_ini(FIELD), sleep=5.0, timeout=0.5)
        self.assertEqual(result["reason"]["code"], "timeout")
        self.assertEqual(list((self.dir / "scratch").iterdir()), [])

    def test_missing_or_unrunnable_executable(self):
        config = astap.SolverConfig(executable=str(self.dir / "nope" / "astap_cli"))
        r = astap.solve(PIXELS, self.hints, config=config, scratch=self.dir / "scratch")
        self.assertEqual(r["reason"]["code"], "solver-missing")
        (self.dir / "noexec").write_text("x")
        config = astap.SolverConfig(executable=str(self.dir / "noexec"))
        r = astap.solve(PIXELS, self.hints, config=config, scratch=self.dir / "scratch")
        self.assertEqual(r["reason"]["code"], "solver-missing")

    def test_nan_pixels_are_filled_before_solving(self):
        pixels = PIXELS.copy()
        pixels[5:10, 5:10] = np.nan
        stub = Stub(self.dir / "stub", ini=solved_ini(FIELD))
        astap.solve(pixels, self.hints, config=astap.SolverConfig(executable=str(stub.path)), scratch=self.dir)
        with fits.open(stub.last_frame) as hdul:
            self.assertTrue(np.isfinite(hdul[0].data).all())

    def test_header_wcs_disagreement(self):
        solved = {"status": "solved", "raDeg": 100.0, "decDeg": 20.0, "fovHeightDeg": 1.0}
        self.assertFalse(astap.header_wcs_disagrees(solved, (100.05, 20.0)))  # 0.047° < 0.1°
        self.assertTrue(astap.header_wcs_disagrees(solved, (100.5, 20.0)))
        self.assertFalse(astap.header_wcs_disagrees(solved, None))
        self.assertFalse(astap.header_wcs_disagrees({"status": "not-solved"}, (0.0, 0.0)))
        tiny = dict(solved, fovHeightDeg=0.05)  # the 1′ floor
        self.assertFalse(astap.header_wcs_disagrees(tiny, (100.0 + 0.9 / 60 / math.cos(math.radians(20)), 20.0)))


if __name__ == "__main__":
    unittest.main()
