# SPDX-License-Identifier: Apache-2.0
"""Per-type statistics (frame_analysis.stats, T-080) on synthetic frames with known FWHM, ellipticity, noise,
offsets, dark current, hot pixels and vignetting, checked within stated tolerances; and type detection
(frame_analysis.detect) by name, statistics and IMAGETYP hint."""
from __future__ import annotations

import math
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import detect, stats  # noqa: E402
from synth import frames  # noqa: E402

SAT = 65535.0


def f32(a: np.ndarray) -> np.ndarray:
    return a.astype(np.float32)


class StarTest(unittest.TestCase):
    def test_fwhm_and_hfr_recovered_within_3_percent(self):
        for fwhm in (2.2, 3.0, 4.5, 6.5):
            with self.subTest(fwhm=fwhm):
                img, pos = frames.stars(fwhm=fwhm, seed=int(fwhm * 10))
                sci, field = stats.science_stats(f32(img), SAT)
                self.assertAlmostEqual(sci["fwhmPx"], fwhm, delta=0.03 * fwhm)
                # A Gaussian's half-flux radius is FWHM/2 (the aperture is 4σ, so slightly less).
                self.assertAlmostEqual(sci["hfrPx"], fwhm / 2, delta=0.05 * fwhm / 2)
                self.assertLess(sci["eccentricity"], 0.15)
                self.assertGreaterEqual(sci["starCount"], len(pos) - 4)  # a few blended pairs may merge
                self.assertLessEqual(sci["starCount"], len(pos))

    def test_positions_match_the_rendered_stars(self):
        img, pos = frames.stars(fwhm=3.0, n=30, seed=5)
        _, field = stats.science_stats(f32(img), SAT)
        for s in field.stars:
            d = np.min(np.hypot(pos[:, 0] - s.x, pos[:, 1] - s.y))
            self.assertLess(d, 0.1)

    def test_elongated_stars_give_their_eccentricity(self):
        for e in (0.2, 0.4):
            with self.subTest(ellipticity=e):
                img, _ = frames.stars(fwhm=4.0, ellipticity=e, angle=35, seed=9)
                sci, _ = stats.science_stats(f32(img), SAT)
                want = math.sqrt(1 - (1 - e) ** 2)  # b/a = 1 − e
                self.assertAlmostEqual(sci["eccentricity"], want, delta=0.03)
                self.assertAlmostEqual(sci["fwhmPx"], 4.0, delta=0.12)

    def test_background_and_noise(self):
        img, _ = frames.stars(background=1234.0, noise=17.0, seed=11)
        sci, _ = stats.science_stats(f32(img), SAT)
        self.assertAlmostEqual(sci["backgroundMedian"], 1234.0, delta=1.0)
        self.assertAlmostEqual(sci["backgroundNoise"], 17.0, delta=0.05 * 17.0)

    def test_snr_follows_the_ccd_equation(self):
        img, _ = frames.stars(fwhm=3.0, noise=10.0, peak=(5000.0, 5000.0), n=20, seed=12)
        sci, field = stats.science_stats(f32(img), SAT)
        sigma = 3.0 / stats.FWHM_PER_SIGMA
        flux = 5000.0 * 2 * math.pi * sigma**2
        npix = math.pi * max(3.0, 4 * sigma) ** 2
        want = flux / math.sqrt(flux + npix * 100.0)
        self.assertAlmostEqual(sci["medianSnr"], want, delta=0.05 * want)

    def test_hot_pixels_are_not_stars_and_saturated_stars_are_left_out_of_medians(self):
        img, pos = frames.stars(fwhm=3.5, n=40, hot=80, saturate=6, seed=13)
        sci, field = stats.science_stats(f32(img), SAT)
        self.assertLessEqual(sci["starCount"], 40)
        self.assertGreaterEqual(sci["starCount"], 36)
        self.assertEqual(sum(s.saturated for s in field.stars), 6)
        self.assertAlmostEqual(sci["fwhmPx"], 3.5, delta=0.1)
        self.assertGreater(sci["saturatedFraction"], 0)
        clean, _ = frames.stars(fwhm=3.5, n=40, seed=13)
        self.assertEqual(stats.science_stats(f32(clean), SAT)[0]["saturatedFraction"], 0.0)

    def test_no_stars_in_noise_or_in_a_vignetted_flat(self):
        noise = np.random.default_rng(3).normal(1000, 10, (300, 400))
        self.assertEqual(stats.science_stats(f32(noise), SAT)[0]["starCount"], 0)
        flat = frames.flat(corner_ratio=0.5)
        sci, _ = stats.science_stats(f32(flat), SAT)
        self.assertEqual(sci["starCount"], 0)
        self.assertIsNone(sci["fwhmPx"])
        self.assertIsNone(sci["medianSnr"])

    def test_a_star_on_a_gradient_is_measured_correctly(self):
        img, _ = frames.stars(fwhm=3.0, n=30, seed=14)
        yy, xx = np.mgrid[0:img.shape[0], 0:img.shape[1]]
        sloped = img.astype(np.float64) + 3.0 * xx + 2.0 * yy
        sci, _ = stats.science_stats(f32(sloped), SAT)
        self.assertAlmostEqual(sci["fwhmPx"], 3.0, delta=0.1)
        self.assertGreaterEqual(sci["starCount"], 28)

    def test_tiny_images_do_not_fail(self):
        sci, _ = stats.science_stats(np.full((5, 7), 100, np.float32), SAT)
        self.assertEqual(sci["starCount"], 0)


class CalibrationTest(unittest.TestCase):
    def test_bias_read_noise_and_level(self):
        for rn in (3.0, 8.5):
            with self.subTest(read_noise=rn):
                b = frames.bias(offset=512.0, read_noise=rn)
                self.assertAlmostEqual(stats.bias_stats(f32(b))["readNoiseAdu"], rn, delta=0.03 * rn)
                img = stats.image_stats(f32(b), "uint16", SAT)
                self.assertAlmostEqual(img["median"], 512.0, delta=1.0)
                self.assertAlmostEqual(img["mean"], 512.0, delta=0.2)
                self.assertEqual((img["width"], img["height"]), (600, 400))

    def test_dark_hot_pixels_counted_exactly(self):
        d, hot = frames.dark(current=40.0, read_noise=6.0, hot=37)
        s = stats.dark_stats(f32(d))
        self.assertEqual(s["hotPixels"], hot)
        self.assertAlmostEqual(s["noiseAdu"], 6.0, delta=0.2)
        self.assertAlmostEqual(s["hotThresholdAdu"], 540.0 + 5 * 6.0, delta=1.5)
        self.assertAlmostEqual(s["hotPixelFraction"], hot / d.size)

    def test_flat_level_vignetting_and_clipping(self):
        h, w, level, ratio = 400, 600, 30000.0, 0.7
        flat = frames.flat(h=h, w=w, level=level, corner_ratio=ratio, noise=0.0)
        s = stats.flat_stats(f32(flat), SAT)
        # The expected corner÷center over the same boxes of the noise-free model.
        b = int(min(h, w) * stats.CORNER_FRACTION)
        yy, xx = np.mgrid[0:h, 0:w]
        r2 = ((xx - (w - 1) / 2) ** 2 + (yy - (h - 1) / 2) ** 2) / (((w - 1) / 2) ** 2 + ((h - 1) / 2) ** 2)
        model = level * (1 - (1 - ratio) * r2)
        corner = np.mean([np.median(model[:b, :b]), np.median(model[:b, -b:]), np.median(model[-b:, :b]),
                          np.median(model[-b:, -b:])])
        center = np.median(model[h // 2 - b // 2:h // 2 - b // 2 + b, w // 2 - b // 2:w // 2 - b // 2 + b])
        self.assertAlmostEqual(s["cornerToCenter"], corner / center, delta=0.002)
        self.assertLess(s["cornerToCenter"], 0.8)
        self.assertAlmostEqual(s["medianPercentOfSaturation"], np.median(flat) / SAT * 100, delta=0.01)
        self.assertEqual(s["clippedFraction"], 0.0)
        over = frames.flat(level=70000.0, corner_ratio=0.9)
        self.assertGreater(stats.flat_stats(f32(over), SAT)["clippedFraction"], 0.5)
        uniform = frames.flat(corner_ratio=1.0, noise=10.0)
        self.assertAlmostEqual(stats.flat_stats(f32(uniform), SAT)["cornerToCenter"], 1.0, delta=0.002)

    def test_nan_pixels_are_ignored(self):
        b = f32(frames.bias(read_noise=5.0))
        b[::7, ::5] = np.nan
        img = stats.image_stats(b, "float32", SAT)
        self.assertTrue(all(math.isfinite(img[k]) for k in ("median", "mean", "std", "min", "max")))
        self.assertAlmostEqual(stats.bias_stats(b)["readNoiseAdu"], 5.0, delta=0.2)


class DetectTest(unittest.TestCase):
    def test_names(self):
        cases = {
            "lights/M57_R_001.fits": "science", "Light_M57_300s_0001.fits": "science", "M57/frame.fits": None,
            "Bias/b_001.fits": "bias", "offsets/x.fits": "bias", "BIAS_0001.fit": "bias",
            "darks/300s/d1.fits": "dark", "Dark_300s.fits": "dark", "masterDark.fits": "dark",
            "flats/R/f1.fits": "flat", "FlatField_R.fits": "flat", "skyflat_001.fits": "flat",
            "darkflats/df1.fits": "dark-flat", "DarkFlat_2s.fits": "dark-flat", "flat-darks/x.fits": "dark-flat",
            "flat_dark_001.fits": "dark-flat", "calib/dark_flat/1.fits": "dark-flat",
            # The file name wins over its folder.
            "lights/bias_001.fits": "bias", "Flats/Light_002.fits": "science",
            # Words that merely contain a type are not types.
            "darkness/flatten/biased.fits": None, "highlights.fits": None,
        }
        for path, want in cases.items():
            with self.subTest(path):
                self.assertEqual(detect.type_from_name(path), want)

    def test_statistics(self):
        star, _ = frames.stars()
        d, _ = frames.dark(current=40.0, hot=60)
        cases = [(star, "science"), (frames.bias(), "bias"), (d, "dark"), (frames.flat(), "flat"),
                 (frames.flat(corner_ratio=0.5, level=12000.0), "flat")]
        for img, want in cases:
            with self.subTest(want=want):
                self.assertEqual(detect.type_from_statistics(f32(img), SAT), (want, "statistics"))

    def test_imagetyp_separates_bias_from_dark_and_is_otherwise_only_a_hint(self):
        b = f32(frames.bias())
        self.assertEqual(detect.type_from_statistics(b, SAT, image_type="Dark Frame"), ("dark", "header-hint"))
        self.assertEqual(detect.type_from_statistics(b, SAT, image_type="Bias Frame"), ("bias", "header-hint"))
        # Statistics win over a contradicting hint for stars and flats.
        star, _ = frames.stars()
        self.assertEqual(detect.type_from_statistics(f32(star), SAT, image_type="Bias"), ("science", "statistics"))
        self.assertEqual(detect.type_from_statistics(f32(frames.flat()), SAT, image_type="Dark"), ("flat", "statistics"))

    def test_decide_order_category_then_name_then_statistics_then_hint(self):
        b = f32(frames.bias())
        self.assertEqual(detect.decide_type(category="flat", path="darks/x.fits", pixels=b, saturation=SAT,
                                            image_type="Bias"), ("flat", "category"))
        self.assertEqual(detect.decide_type(category=None, path="darks/x.fits", pixels=b, saturation=SAT,
                                            image_type="Bias"), ("dark", "name"))
        self.assertEqual(detect.decide_type(category=None, path="x.fits", pixels=b, saturation=SAT,
                                            image_type=None), ("bias", "statistics"))
        # Mid-level, structured, starless: statistics can't decide; IMAGETYP then does, else undetermined.
        rng = np.random.default_rng(5)
        blotchy = f32(np.kron(rng.uniform(8000, 20000, (8, 12)), np.ones((50, 50))))
        self.assertEqual(detect.decide_type(category=None, path="x.fits", pixels=blotchy, saturation=SAT,
                                            image_type="Light Frame"), ("science", "header-hint"))
        self.assertEqual(detect.decide_type(category=None, path="x.fits", pixels=blotchy, saturation=SAT,
                                            image_type=None), (None, "undetermined"))


if __name__ == "__main__":
    unittest.main()
