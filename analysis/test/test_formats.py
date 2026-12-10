# SPDX-License-Identifier: Apache-2.0
"""Formats, colour and masters (T-098; docs/design/frame-analysis.md §3, §3.1, §3.2), on synthetic files only:
multi-extension FITS and cubes; CFA detection and measurement (known FWHM through a Bayer mosaic) and per-channel
calibration statistics; masters and stacks (known noise reduction, row pattern, uploader flag, header hints)."""
from __future__ import annotations

import math
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from astropy.io import fits

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import analyze, color, readers, stack, summary  # noqa: E402
from synth import frames  # noqa: E402

CTX = analyze.Context(solver=None)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.rng = np.random.default_rng(98)

    def tearDown(self):
        self.tmp.cleanup()

    def rows(self, path: Path, category: str | None = None, name: str | None = None, **kw) -> list[dict]:
        return analyze.analyze_file(path, file_id="f", name=name or path.name, context=kw.pop("context", CTX),
                                    category=category, **kw)

    def one(self, path: Path, category: str | None = None, **kw) -> dict:
        (r,) = self.rows(path, category, **kw)
        self.assertEqual(r["status"], "analyzed", r["reason"])
        return r


class MultiImageFitsTest(Base):
    def test_every_image_hdu_and_cube_plane_is_a_row_with_an_index(self):
        a = frames.bias(40, 60, seed=1)
        b = frames.bias(40, 60, offset=900.0, seed=2)
        cube = np.stack([frames.bias(30, 50, offset=100.0 * (k + 1), seed=10 + k) for k in range(4)])
        p = self.dir / "mef.fits"
        fits.HDUList([
            fits.PrimaryHDU(a),
            fits.ImageHDU(b),
            fits.BinTableHDU.from_columns([fits.Column("x", "E", array=[1.0])]),
            fits.ImageHDU(cube.astype(np.int32)),
        ]).writeto(p)
        rows = self.rows(p, "bias")
        self.assertEqual([r["part"] for r in rows],
                         ["HDU 0", "HDU 1", "HDU 3 plane 1", "HDU 3 plane 2", "HDU 3 plane 3", "HDU 3 plane 4"])
        self.assertEqual([r["index"] for r in rows], list(range(6)))
        self.assertTrue(all(r["status"] == "analyzed" and r["format"] == "fits" for r in rows))
        self.assertAlmostEqual(rows[1]["image"]["median"], 900.0, delta=1.0)
        for k in range(4):
            self.assertAlmostEqual(rows[2 + k]["image"]["median"], 100.0 * (k + 1), delta=1.0)
            self.assertEqual((rows[2 + k]["image"]["width"], rows[2 + k]["image"]["height"]), (50, 30))

    def test_a_cube_alone_labels_planes_and_a_single_image_has_no_part(self):
        cube = np.stack([frames.bias(20, 30, seed=k) for k in range(5)])
        p = self.dir / "cube.fits"
        fits.PrimaryHDU(cube).writeto(p)
        rows = self.rows(p, "bias")
        self.assertEqual([r["part"] for r in rows], [f"plane {k}" for k in range(1, 6)])
        q = frames.write_fits(self.dir / "one.fits", frames.bias(20, 30))
        r = self.one(q, "bias")
        self.assertEqual((r["part"], r["index"]), (None, None))

    def test_compressed_cube_planes(self):
        cube = np.stack([frames.bias(32, 48, offset=200.0 * (k + 1), seed=k) for k in range(4)])
        p = self.dir / "cube.fits.fz"
        fits.HDUList([fits.PrimaryHDU(), fits.CompImageHDU(cube, compression_type="RICE_1")]).writeto(p)
        rows = self.rows(p, "bias")
        self.assertEqual(len(rows), 4)
        np.testing.assert_allclose([r["image"]["median"] for r in rows], [200, 400, 600, 800], atol=1)

    def test_three_planes_are_rgb_measured_on_the_green_plane(self):
        scene, _ = frames.stars(256, 384, fwhm=4.0, seed=5)
        rgb = np.stack([np.clip(scene * 0.5, 0, 65535), scene, np.clip(scene * 0.7, 0, 65535)]).astype(np.uint16)
        p = self.dir / "rgb.fits"
        fits.PrimaryHDU(rgb).writeto(p)
        r = self.one(p, "science")
        self.assertEqual(r["color"], {"layout": "rgb", "pattern": None, "method": "header-hint",
                                      "measuredOn": "green-plane"})
        self.assertEqual((r["image"]["width"], r["image"]["height"]), (384, 256))
        self.assertAlmostEqual(r["science"]["fwhmPx"], 4.0, delta=0.12)
        # A colour flat gets R, G, B channel statistics.
        flat = frames.flat(64, 96)
        f = self.dir / "rgbflat.fits"
        fits.PrimaryHDU(np.stack([flat // 2, flat, (flat * 0.8).astype(np.uint16)])).writeto(f)
        r = self.one(f, "flat")
        self.assertEqual([c["channel"] for c in r["channels"]], ["R", "G", "B"])
        np.testing.assert_allclose([c["relativeToGreen"] for c in r["channels"]], [0.5, 1.0, 0.8], atol=0.01)

    def test_too_many_images_end_with_a_row_saying_so(self):
        cube = np.zeros((7, 8, 8), np.int16) + 5
        p = self.dir / "long.fits"
        fits.PrimaryHDU(cube).writeto(p)
        old = readers.MAX_IMAGES
        readers.MAX_IMAGES = 3
        try:
            rows = self.rows(p, "bias")
        finally:
            readers.MAX_IMAGES = old
        self.assertEqual([r["status"] for r in rows], ["analyzed"] * 3 + ["failed"])
        self.assertEqual(rows[-1]["reason"]["code"], "unsupported-layout")

    def test_a_bad_hdu_after_good_ones_keeps_the_good_rows(self):
        a = frames.bias(16, 16)
        p = self.dir / "bad.fits"
        fits.HDUList([fits.PrimaryHDU(a), fits.ImageHDU(a)]).writeto(p)
        raw = bytearray(p.read_bytes())
        p.write_bytes(bytes(raw[: len(raw) - 2880]))  # the second image's data is cut off
        rows = self.rows(p, "bias")
        self.assertEqual(rows[-1]["status"], "failed")
        self.assertIn(rows[-1]["reason"]["code"], ("truncated", "unreadable"))


class BayerPatternTest(unittest.TestCase):
    def test_stored_pattern_follows_roworder_and_offsets(self):
        self.assertEqual(readers.stored_pattern("RGGB", 100, {}), "RGGB")
        self.assertEqual(readers.stored_pattern("RGGB", 100, {"ROWORDER": "BOTTOM-UP"}), "GBRG")
        self.assertEqual(readers.stored_pattern("RGGB", 101, {"ROWORDER": "BOTTOM-UP"}), "RGGB")
        self.assertEqual(readers.stored_pattern("RGGB", 100, {"XBAYROFF": 1}), "GRBG")
        self.assertEqual(readers.stored_pattern("RGGB", 100, {"YBAYROFF": 1}), "GBRG")
        self.assertEqual(readers.stored_pattern("RGGB", 100, {"XBAYROFF": 1, "YBAYROFF": 1}), "BGGR")
        self.assertIsNone(readers.bayer_hint({"BAYERPAT": "RGGB; rm -rf"}))
        self.assertIsNone(readers.bayer_hint({"BAYERPAT": 3}))
        self.assertEqual(readers.bayer_hint({"BAYERPAT": " rggb "}), "RGGB")

    def test_channel_names(self):
        def names(pattern):
            f = readers.Frame(np.zeros((4, 4), np.float32), "uint16", 65535.0, color="cfa", cfa_pattern=pattern)
            return color.channel_names(f)
        self.assertEqual(names("RGGB"), ["R", "G1", "G2", "B"])
        self.assertEqual(names("GBRG"), ["G1", "B", "R", "G2"])
        self.assertEqual(names("CYYM"), ["C", "Y1", "Y2", "M"])
        self.assertEqual(names(None), ["P00", "P01", "P10", "P11"])


class CfaTest(Base):
    def test_known_fwhm_through_a_bayer_mosaic_is_recovered_in_sensor_pixels(self):
        for fwhm in (4.0, 5.0, 6.5):
            for header in ({"BAYERPAT": "RGGB"}, {}):
                with self.subTest(fwhm=fwhm, header=header):
                    raw = frames.cfa_stars(fwhm=fwhm, seed=int(fwhm * 10))
                    r = self.one(frames.write_fits(self.dir / "c.fits", raw, header), "science")
                    self.assertEqual(r["color"]["layout"], "cfa")
                    self.assertEqual(r["color"]["measuredOn"], "superpixel")
                    self.assertEqual(r["color"]["method"], "header-hint" if header else "statistics")
                    self.assertEqual(r["color"]["pattern"], "RGGB" if header else None)
                    self.assertLess(abs(r["science"]["fwhmPx"] / fwhm - 1), 0.03, r["science"]["fwhmPx"])
                    self.assertLess(abs(r["science"]["hfrPx"] / (fwhm / 2) - 1), 0.08, r["science"]["hfrPx"])
                    self.assertGreaterEqual(r["science"]["starCount"], 40)
                    self.assertEqual((r["image"]["width"], r["image"]["height"]), (768, 512))

    def test_measuring_the_raw_mosaic_would_be_wrong(self):
        """Why the superpixel: on the mosaic itself the channel steps break the stars apart."""
        from frame_analysis import stats
        raw = frames.cfa_stars(fwhm=5.0, seed=50).astype(np.float32)
        direct = stats.science_stats(raw, 65535.0)[0]
        binned = stats.science_stats(color.superpixel(raw), 65535.0)[0]
        self.assertGreater(abs(direct["fwhmPx"] - 5.0), 3 * abs(color.to_sensor_fwhm(binned["fwhmPx"], 2) - 5.0))

    def test_mono_frames_are_not_taken_for_mosaics(self):
        img, _ = frames.stars(seed=3)
        for data in (img, frames.flat(), frames.bias(), frames.dark()[0], frames.shot_flat()):
            with self.subTest(median=float(np.median(data))):
                self.assertFalse(color.has_cfa_pattern(data.astype(np.float32)))
                r = self.one(frames.write_fits(self.dir / "m.fits", data), None)
                self.assertEqual(r["color"], {"layout": "mono", "pattern": None, "method": "none",
                                              "measuredOn": "image"})
                self.assertIsNone(r["channels"])

    def test_calibration_frames_get_per_channel_statistics(self):
        flat = frames.mosaic(frames.shot_flat(seed=7).astype(np.float64), "RGGB")
        r = self.one(frames.write_fits(self.dir / "f.fits", np.rint(flat).astype(np.uint16), {"BAYERPAT": "RGGB"}),
                     "flat")
        by = {c["channel"]: c for c in r["channels"]}
        self.assertEqual(list(by), ["R", "G1", "G2", "B"])
        self.assertAlmostEqual(by["R"]["relativeToGreen"], 0.55, delta=0.01)
        self.assertAlmostEqual(by["B"]["relativeToGreen"], 0.75, delta=0.01)
        self.assertAlmostEqual(by["G1"]["relativeToGreen"], 1.0, delta=0.01)
        # A colour bias with per-channel offsets and noise.
        rng = np.random.default_rng(4)
        offsets = {"R": 512.0, "G": 500.0, "B": 520.0}
        base = frames.mosaic(np.zeros((200, 300)), "GRBG", gains={"R": 1, "G": 1, "B": 1}, offsets=offsets)
        bias = np.rint(base + rng.normal(0, 5.0, base.shape)).astype(np.uint16)
        r = self.one(frames.write_fits(self.dir / "b.fits", bias, {"BAYERPAT": "GRBG"}), "bias")
        by = {c["channel"]: c for c in r["channels"]}
        self.assertEqual(list(by), ["G1", "R", "B", "G2"])
        for ch, want in (("R", 512), ("G1", 500), ("G2", 500), ("B", 520)):
            self.assertAlmostEqual(by[ch]["median"], want, delta=1)
            self.assertAlmostEqual(by[ch]["noiseAdu"], 5.0, delta=0.3)
        from frame_analysis import writers
        line = writers.to_csv([r]).splitlines()[1]
        self.assertIn("channel=G1 median=500.0", line)
        # Light frames don't get channel rows.
        r = self.one(frames.write_fits(self.dir / "l.fits", frames.cfa_stars(), {"BAYERPAT": "RGGB"}), "science")
        self.assertIsNone(r["channels"])

    def test_bayerpat_chooses_the_method_and_no_header_value_becomes_a_result(self):
        raw = frames.cfa_stars(fwhm=5.0, seed=77)
        a = self.one(frames.write_fits(self.dir / "a.fits", raw, {"BAYERPAT": "RGGB"}), "science")
        b = self.one(frames.write_fits(self.dir / "b.fits", raw, {"BAYERPAT": "BGGR"}), "science")
        for section in ("image", "science"):
            self.assertEqual(a[section], b[section], section)
        self.assertEqual((a["color"]["pattern"], b["color"]["pattern"]), ("RGGB", "BGGR"))


class MasterTest(Base):
    def test_master_bias_noise_reduction_and_row_pattern(self):
        n, rn = 25, 6.0
        single = self.one(frames.write_fits(self.dir / "s.fits", frames.bias(read_noise=rn)), "bias")
        self.assertIsNone(single["stack"])
        self.assertAlmostEqual(single["bias"]["readNoiseAdu"], rn, delta=0.2)
        m = frames.master(frames.bias, n, read_noise=rn)
        r = self.one(frames.write_fits(self.dir / "m.fits", m), "bias")
        self.assertEqual(r["stack"], {"kind": "master", "method": "statistics", "framesFromHeader": None})
        self.assertIsNone(r["bias"]["readNoiseAdu"])  # no read-noise estimate from a master (§3.2)
        self.assertLess(abs(r["bias"]["noiseAdu"] / (rn / math.sqrt(n)) - 1), 0.05, r["bias"]["noiseAdu"])
        # The residual pattern of a master: a fixed row pattern of σ 3 ADU stands out once the noise averages down.
        pm = frames.master(frames.patterned_bias, n, row_sigma=3.0)
        r = self.one(frames.write_fits(self.dir / "p.fits", pm), "bias")
        self.assertAlmostEqual(r["bias"]["rowPatternAdu"], 3.0, delta=0.35)
        self.assertLess(r["bias"]["columnPatternAdu"], 0.3)

    def test_uploader_flag_and_header_hints(self):
        data = frames.bias()
        r = self.one(frames.write_fits(self.dir / "a.fits", data), "bias", master=True)
        self.assertEqual(r["stack"], {"kind": "master", "method": "category", "framesFromHeader": None})
        self.assertIsNone(r["bias"]["readNoiseAdu"])
        r = self.one(frames.write_fits(self.dir / "b.fits", data, {"NCOMBINE": 20}), "bias")
        self.assertEqual(r["stack"], {"kind": "master", "method": "header-hint", "framesFromHeader": 20})
        r = self.one(frames.write_fits(self.dir / "c.fits", data, {"IMAGETYP": "Master Dark"}), "dark")
        self.assertEqual(r["stack"]["method"], "header-hint")
        r = self.one(frames.write_fits(self.dir / "d.fits", data, {"STACKCNT": 1}), "bias")
        self.assertIsNone(r["stack"])
        # The uploader's flag is for calibration groups only: a light marked so is still judged on its own.
        img, _ = frames.stars(seed=9)
        r = self.one(frames.write_fits(self.dir / "e.fits", img), "science", master=True)
        self.assertIsNone(r["stack"])

    def test_master_flat_stored_as_integers_is_recognized_by_its_noise(self):
        r = self.one(frames.write_fits(self.dir / "m.fits", frames.master(frames.shot_flat, 64, as_float=False)),
                     "flat")
        self.assertEqual(r["stack"], {"kind": "master", "method": "statistics", "framesFromHeader": None})
        for gain in (0.5, 1.0, 4.0, 16.0):
            with self.subTest(gain=gain):
                r = self.one(frames.write_fits(self.dir / "s.fits", frames.shot_flat(gain=gain)), "flat")
                self.assertIsNone(r["stack"])

    def test_normalized_single_frames_are_not_masters_but_averages_are(self):
        b = frames.bias()
        for scale in (65535.0, 65536.0):
            with self.subTest(scale=scale):
                r = self.one(frames.write_fits(self.dir / "n.fits", (b / scale).astype(np.float32)), "bias")
                self.assertIsNone(r["stack"])
        avg = frames.master(frames.bias, 9) / 65535.0
        r = self.one(frames.write_fits(self.dir / "a.fits", avg.astype(np.float32)), "bias")
        self.assertEqual(r["stack"]["method"], "statistics")
        self.assertTrue(stack.non_integer(avg.astype(np.float32), "float32"))
        self.assertFalse(stack.non_integer(b.astype(np.float32), "float32"))

    def test_stacked_light_keeps_star_statistics(self):
        scene, _ = frames.stars(seed=4, noise=0.0)  # one field, eight noisy exposures averaged
        rng = np.random.default_rng(1)
        light = np.mean([scene + rng.normal(0, 20, scene.shape) for _ in range(8)], axis=0).astype(np.float32)
        r = self.one(frames.write_fits(self.dir / "s.fits", light), "science")
        self.assertEqual(r["stack"], {"kind": "stacked", "method": "statistics", "framesFromHeader": None})
        self.assertAlmostEqual(r["science"]["fwhmPx"], 3.5, delta=0.1)

    def test_summary_counts_masters_and_stacks(self):
        rows = [
            self.one(frames.write_fits(self.dir / "b1.fits", frames.bias(seed=1)), "bias"),
            self.one(frames.write_fits(self.dir / "b2.fits", frames.bias(seed=2)), "bias"),
            self.one(frames.write_fits(self.dir / "mb.fits", frames.master(frames.bias, 16)), "bias"),
            self.one(frames.write_fits(self.dir / "mf.fits", frames.flat(), {"NCOMBINE": 30}), "flat"),
        ]
        scene, _ = frames.stars(seed=4)
        light = self.one(frames.write_fits(self.dir / "l.fits", scene, {"EXPTIME": 60.0}), "science", group="M1/L")
        stacked = self.one(frames.write_fits(self.dir / "s.fits", scene, {"EXPTIME": 3600.0, "NCOMBINE": 60}),
                           "science", group="M1/L")
        s = summary.summarize(rows + [light, stacked])
        self.assertEqual(s["calibration"]["masters"], {"bias": 1, "dark": 0, "flat": 1, "dark-flat": 0})
        self.assertEqual(s["stacked"], 1)
        self.assertEqual(s["videos"], 0)
        self.assertAlmostEqual(s["calibration"]["medianReadNoiseAdu"], 6.0, delta=0.2)  # the master is left out
        (g,) = s["groups"]
        self.assertEqual((g["frames"], g["integrationSecondsFromHeader"]), (2, 60.0))


if __name__ == "__main__":
    unittest.main()
