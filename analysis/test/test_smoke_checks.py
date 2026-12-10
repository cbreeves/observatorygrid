# SPDX-License-Identifier: Apache-2.0
"""Unit tests of the smoke test's own checks (T-079): reading ASTAP's .ini result and comparing a
solution against the truth, so a wrong check can't make the container smoke test pass."""
from __future__ import annotations

import math
import tempfile
import unittest
from pathlib import Path

import numpy as np
from astropy.io import fits

import smoke
from synth import starfield

FIELD = starfield.Field(ra=132.846, dec=11.814, scale=1.35, rotation=20.0, width=1600, height=1066)


def ini_from(w, solved: bool = True) -> dict[str, str]:
    cd = w.wcs.cd
    return {
        "PLTSOLVD": "T" if solved else "F",
        "CRPIX1": str(w.wcs.crpix[0]), "CRPIX2": str(w.wcs.crpix[1]),
        "CRVAL1": str(w.wcs.crval[0]), "CRVAL2": str(w.wcs.crval[1]),
        "CD1_1": str(cd[0][0]), "CD1_2": str(cd[0][1]), "CD2_1": str(cd[1][0]), "CD2_2": str(cd[1][1]),
    }


class ParseIniTest(unittest.TestCase):
    def test_key_values(self):
        text = "PLTSOLVD=T\nCRVAL1=1.5E+002\nERROR=\nWARNING= low stars \nnot a pair\n"
        self.assertEqual(smoke.parse_ini(text),
                         {"PLTSOLVD": "T", "CRVAL1": "1.5E+002", "ERROR": "", "WARNING": "low stars"})


class CompareSolutionTest(unittest.TestCase):
    def test_the_truth_is_exact(self):
        center, scale = smoke.compare_solution(FIELD, ini_from(FIELD.wcs()))
        self.assertLess(center, 1e-6)
        self.assertLess(scale, 1e-12)

    def test_a_reference_pixel_elsewhere_still_compares_the_frame_center(self):
        w = FIELD.wcs()
        ra, dec = w.all_pix2world([[1.0, 1.0]], 1)[0]
        moved = FIELD.wcs()
        moved.wcs.crpix = [1.0, 1.0]
        moved.wcs.crval = [ra, dec]
        center, _ = smoke.compare_solution(FIELD, ini_from(moved))
        # A TAN projection about a point 0.36° away differs by about 1″ at the center; ASTAP puts its
        # reference pixel at the center, so the comparison there is exact.
        self.assertLess(center, 2.0)
        self.assertGreater(center, 0.1)

    def test_offsets_are_measured(self):
        w = FIELD.wcs()
        w.wcs.crval = [FIELD.ra, FIELD.dec + 10 / 3600]
        w.wcs.cd = np.array(w.wcs.cd) * 1.02
        center, scale = smoke.compare_solution(FIELD, ini_from(w))
        self.assertAlmostEqual(center, 10.0, places=3)
        self.assertAlmostEqual(scale, 0.02, places=9)

    def test_unsolved_fails(self):
        ini = ini_from(FIELD.wcs(), solved=False) | {"ERROR": "no solution"}
        with self.assertRaisesRegex(smoke.SmokeFailure, "no solution"):
            smoke.compare_solution(FIELD, ini)

    def test_separation(self):
        self.assertAlmostEqual(smoke.separation_arcsec(10, 0, 10, 1), 3600, places=6)
        self.assertAlmostEqual(smoke.separation_arcsec(0, 60, 1, 60), 3600 * math.degrees(
            2 * math.asin(math.cos(math.radians(60)) * math.sin(math.radians(0.5)))), places=6)


class TopDownTest(unittest.TestCase):
    def test_follows_roworder(self):
        data = np.arange(12, dtype=np.uint16).reshape(3, 4)
        with tempfile.TemporaryDirectory() as d:
            for order, want in (("BOTTOM-UP", data[::-1]), ("TOP-DOWN", data), (None, data[::-1])):
                p = Path(d) / "x.fits"
                hdu = fits.PrimaryHDU(data)
                if order:
                    hdu.header["ROWORDER"] = order
                hdu.writeto(p, overwrite=True)
                got, _ = smoke.top_down(p)
                np.testing.assert_array_equal(got, want, err_msg=str(order))

    def test_color_cube_rows_flip_per_plane(self):
        data = np.arange(24, dtype=np.uint16).reshape(2, 3, 4)
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "c.fits"
            fits.PrimaryHDU(data).writeto(p)
            got, _ = smoke.top_down(p)
        np.testing.assert_array_equal(got, data[:, ::-1, :])


if __name__ == "__main__":
    unittest.main()


class GaiaExtractTest(unittest.TestCase):
    """The committed Gaia DR3 fixture stays the small extract recorded in analysis/THIRD-PARTY.md."""

    def test_extract_is_small_and_covers_the_field(self):
        stars = starfield.load_catalogue()
        self.assertLessEqual(len(stars), 500)
        self.assertTrue(np.all(np.isfinite(stars)))
        self.assertGreaterEqual(starfield.in_frame(FIELD, stars), 100)
        with open(starfield.GAIA_M67) as f:
            self.assertEqual(f.readline().strip(), "ra,dec,g")
