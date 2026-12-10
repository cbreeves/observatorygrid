# SPDX-License-Identifier: Apache-2.0
"""In-memory calibration (frame_analysis.calibration, T-103) on synthetic sets with a known bias (offset and a fixed
row pattern), dark current (with hot pixels), vignetting with pixel-response variation and, for a colour sensor,
channel gains: calibrated lights come back as flat sky within tolerance, and what is missing is reported. Every frame
is generated here; no real observations (CLAUDE.md rule 7)."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import analyze, calibration, color, readers  # noqa: E402
from synth import frames  # noqa: E402
from test_analyze import Base  # noqa: E402

H, W = 128, 192
SKY = 1000.0  # ADU per light, before vignetting
OFFSET = 500.0
DARK_RATE = 0.5  # ADU/s
LIGHT_EXPOSURE = 120.0
BLOCK = 16  # px: block medians to measure large-scale flatness
TOLERANCE = 0.01  # flat sky: every block within 1 % of the channel's median
HOT_TOLERANCE = 0.4  # a hot pixel after calibration: within about 4σ of its shot noise


class Sensor:
    """A fixed sensor: bias pattern, dark current map with hot pixels, vignetting × pixel response, CFA gains."""

    def __init__(self, *, cfa: str | None = None, seed: int = 99):
        rng = np.random.default_rng(seed)
        yy, xx = np.mgrid[0:H, 0:W]
        r2 = ((xx - (W - 1) / 2) ** 2 + (yy - (H - 1) / 2) ** 2) / (((W - 1) / 2) ** 2 + ((H - 1) / 2) ** 2)
        self.response = (1 - 0.3 * r2) * rng.normal(1.0, 0.02, (H, W))  # corners 0.7, 2 % pixel response
        if cfa:
            self.response = frames.mosaic(self.response, cfa)
        self.bias = OFFSET + rng.normal(0.0, 3.0, (H, 1))  # a fixed row pattern
        self.current = np.full((H, W), DARK_RATE)
        self.hot = (rng.integers(4, H - 4, 12), rng.integers(4, W - 4, 12))
        self.current[self.hot] = rng.uniform(10.0, 40.0, 12)  # ADU/s
        self.cfa = cfa
        self._seed = 1000

    def _noise(self, signal: np.ndarray) -> np.ndarray:
        self._seed += 1
        rng = np.random.default_rng(self._seed)
        return rng.normal(0.0, 1.0, (H, W)) * np.sqrt(np.maximum(signal, 0.0) + 25.0)  # shot + 5 ADU read noise

    def frame(self, *, exposure: float, light: float = 0.0) -> np.ndarray:
        signal = self.current * exposure + light * self.response
        return np.clip(np.rint(self.bias + signal + self._noise(signal)), 0, 65535).astype(np.uint16)


class CalibrationBase(Base):
    def setUp(self):
        super().setUp()
        self.paths: dict[str, Path] = {}

    def add(self, name: str, data: np.ndarray, header: dict, *, category: str, group: str | None = None) -> list[dict]:
        path = self.dir / name
        frames.write_fits(path, data, {"XBINNING": 1, "YBINNING": 1, **header})
        self.paths[f"id-{name}"] = path
        return analyze.analyze_file(path, file_id=f"id-{name}", name=name, context=self.ctx, group=group,
                                    category=category)

    def load(self, row: dict) -> readers.Frame:
        frame = list(readers.read_frames(self.paths[row["fileId"]]))[row.get("index") or 0]
        return color.detect(frame)

    def cfa_header(self, sensor: Sensor) -> dict:
        return {"BAYERPAT": sensor.cfa} if sensor.cfa else {}

    def lights(self, sensor: Sensor, n: int = 2, *, exposure: float = LIGHT_EXPOSURE) -> list[dict]:
        return [r for i in range(n) for r in self.add(
            f"light{i}.fits", sensor.frame(exposure=exposure, light=SKY),
            {"EXPTIME": exposure, "FILTER": "R", "CCD-TEMP": -10.0, **self.cfa_header(sensor)},
            category="science", group="M 57/R")]

    def darks(self, sensor: Sensor, exposure: float, n: int = 5) -> list[dict]:
        return [r for i in range(n) for r in self.add(
            f"dark{int(exposure)}_{i}.fits", sensor.frame(exposure=exposure),
            {"EXPTIME": exposure, "CCD-TEMP": -10.0, **self.cfa_header(sensor)}, category="dark")]

    def bias(self, sensor: Sensor, n: int = 5) -> list[dict]:
        return [r for i in range(n) for r in self.add(
            f"bias{i}.fits", sensor.frame(exposure=0.0), {"EXPTIME": 0.0, **self.cfa_header(sensor)}, category="bias")]

    def flats(self, sensor: Sensor, n: int = 5, level: float = 25000.0) -> list[dict]:
        return [r for i in range(n) for r in self.add(
            f"flat{i}.fits", sensor.frame(exposure=2.0, light=level),
            {"EXPTIME": 2.0, "FILTER": "R", **self.cfa_header(sensor)}, category="flat")]

    def dark_flats(self, sensor: Sensor, n: int = 3) -> list[dict]:
        return [r for i in range(n) for r in self.add(
            f"darkflat{i}.fits", sensor.frame(exposure=2.0), {"EXPTIME": 2.0, **self.cfa_header(sensor)},
            category="dark-flat")]

    def calibrate_all(self, rows: list[dict], **kw) -> list[tuple[np.ndarray, dict]]:
        cal = calibration.Calibrator(rows, self.load, scratch=self.dir, **kw)
        lights = [r for r in rows if r["frameType"] == "science"]
        return [cal.calibrate(r, self.load(r)) for r in lights]

    def assert_flat_sky(self, pixels: np.ndarray, layout: str = "mono"):
        channels = color.sublattices(pixels) if layout == "cfa" else [pixels]
        for ch in channels:
            h, w = (ch.shape[0] // BLOCK) * BLOCK, (ch.shape[1] // BLOCK) * BLOCK
            blocks = np.nanmedian(ch[:h, :w].reshape(h // BLOCK, BLOCK, w // BLOCK, BLOCK), axis=(1, 3))
            level = float(np.nanmedian(ch))
            self.assertGreater(level, 0)
            worst = float(np.max(np.abs(blocks / level - 1.0)))
            self.assertLess(worst, TOLERANCE, f"block deviation {worst:.4f}")

    def assert_not_flat(self, pixels: np.ndarray):
        with self.assertRaises(AssertionError):
            self.assert_flat_sky(pixels)


class FlatSkyTest(CalibrationBase):
    def test_matched_darks_bias_and_flats_recover_flat_sky(self):
        s = Sensor()
        rows = self.lights(s) + self.darks(s, LIGHT_EXPOSURE) + self.bias(s) + self.flats(s)
        raw = self.load(rows[0]).pixels
        self.assert_not_flat(raw)  # the vignetting is there before calibration
        for pixels, record in self.calibrate_all(rows):
            self.assertEqual(pixels.shape, (H, W))
            self.assertEqual(pixels.dtype, np.float32)
            self.assert_flat_sky(pixels)
            # Hot pixels (at least 1200 ADU, 130 % of the sky, above it raw) are gone to within their shot noise
            # (about 9 % of the sky per σ), and the level is the sky seen through the median response.
            self.assertGreater(float(np.min(raw[s.hot] / np.median(raw))), 2.0)
            self.assertLess(float(np.max(np.abs(pixels[s.hot] / np.nanmedian(pixels) - 1.0))), HOT_TOLERANCE)
            self.assertAlmostEqual(float(np.nanmedian(pixels)) / (SKY * np.median(s.response)), 1.0, delta=0.01)
            self.assertTrue(record["complete"])
            self.assertEqual(record["missing"], [])
            self.assertEqual(record["dark"], {"applied": True, "source": "built", "frames": 5, "framesAvailable": 5,
                                              "match": "matched", "exposureSeconds": LIGHT_EXPOSURE, "scale": None,
                                              "includesBias": True})
            self.assertEqual(record["bias"], {"applied": False, "includedInDark": True})
            self.assertEqual(record["flat"]["calibratedWith"], "bias")
            self.assertEqual(record["flat"]["normalization"], "whole-frame")
            self.assertEqual((record["flat"]["frames"], record["flat"]["maskedPixels"]), (5, 0))

    def test_darks_of_another_exposure_are_scaled_with_the_bias(self):
        s = Sensor()
        rows = self.lights(s, 1) + self.darks(s, 300.0) + self.darks(s, 60.0, n=3) + self.bias(s) + self.flats(s)
        ((pixels, record),) = self.calibrate_all(rows)
        self.assert_flat_sky(pixels)
        self.assertLess(float(np.max(np.abs(pixels[s.hot] / np.nanmedian(pixels) - 1.0))), HOT_TOLERANCE)
        dark = record["dark"]
        self.assertEqual((dark["match"], dark["exposureSeconds"], dark["frames"]), ("scaled", 300.0, 5))
        self.assertAlmostEqual(dark["scale"], LIGHT_EXPOSURE / 300.0)
        self.assertTrue(record["bias"]["applied"])
        self.assertTrue(record["complete"])

    def test_dark_flats_calibrate_the_flats(self):
        s = Sensor()
        rows = self.lights(s, 1) + self.darks(s, LIGHT_EXPOSURE) + self.flats(s) + self.dark_flats(s)
        ((pixels, record),) = self.calibrate_all(rows)
        self.assert_flat_sky(pixels)
        self.assertEqual(record["flat"]["calibratedWith"], "dark-flat")
        self.assertTrue(record["complete"])

    def test_cfa_flats_are_normalized_per_channel(self):
        s = Sensor(cfa="RGGB")
        rows = self.lights(s) + self.darks(s, LIGHT_EXPOSURE) + self.bias(s) + self.flats(s)
        self.assertEqual(rows[0]["color"]["layout"], "cfa")
        for pixels, record in self.calibrate_all(rows):
            self.assert_flat_sky(pixels, "cfa")
            self.assertEqual(record["layout"], "cfa")
            self.assertEqual(record["flat"]["normalization"], "per-channel (2×2 mosaic)")
            # The colour balance stays: each channel at the sky × its gain (× the median response).
            r, g1, _, b = (float(np.nanmedian(c)) for c in color.sublattices(pixels))
            self.assertAlmostEqual(r / g1, frames.CHANNEL_GAINS["R"], delta=0.02)
            self.assertAlmostEqual(b / g1, frames.CHANNEL_GAINS["B"], delta=0.02)
        # A whole-frame normalization would leave the mosaic pattern in a mono-normalized flat; per channel it's 1.
        flat = calibration.normalize(self.load(rows[-1]).pixels, "cfa")
        for ch in color.sublattices(flat):
            self.assertAlmostEqual(float(np.median(ch)), 1.0, places=5)


class MissingTest(CalibrationBase):
    def test_missing_pieces_are_reported(self):
        s = Sensor()
        lights = self.lights(s, 1)

        ((pixels, record),) = self.calibrate_all(lights)
        self.assertEqual(record["missing"], ["bias", "dark", "flat"])
        self.assertFalse(record["complete"])
        self.assertIn("No darks.", record["notes"])
        np.testing.assert_array_equal(pixels, self.load(lights[0]).pixels)

        bias = self.bias(s)
        ((pixels, record),) = self.calibrate_all(lights + bias)
        self.assertEqual(record["missing"], ["dark", "flat"])
        self.assertTrue(record["bias"]["applied"])
        self.assertAlmostEqual(float(np.nanmedian(pixels)), SKY * float(np.median(s.response))
                               + DARK_RATE * LIGHT_EXPOSURE, delta=15.0)

        flats = self.flats(s)
        ((pixels, record),) = self.calibrate_all(lights + flats)  # flats with nothing to calibrate them
        self.assertEqual(record["missing"], ["bias", "dark", "flat-calibration"])
        self.assertIsNone(record["flat"]["calibratedWith"])

        darks = self.darks(s, 60.0)
        ((_, record),) = self.calibrate_all(lights + darks + flats)  # other exposure, no bias: can't scale
        self.assertEqual(record["missing"], ["bias", "dark", "flat-calibration"])
        self.assertTrue(any("no bias to scale them" in n for n in record["notes"]))

    def test_frames_outside_a_group_are_not_calibrated(self):
        s = Sensor()
        rows = self.lights(s, 1) + self.bias(s)
        cal = calibration.Calibrator(rows, self.load, scratch=self.dir)
        pixels, record = cal.calibrate(rows[-1], self.load(rows[-1]))  # a bias frame is not a light
        self.assertEqual(record["missing"], ["bias", "dark", "flat"])
        self.assertIn("not calibrated", record["notes"][0])

    def test_unreadable_calibration_frames_leave_the_light_uncalibrated(self):
        s = Sensor()
        rows = self.lights(s, 1) + self.bias(s)

        def broken(row: dict) -> readers.Frame:
            if row["frameType"] == "bias":
                raise readers.ReadFailure("unreadable", "gone")
            return self.load(row)

        pixels, record = calibration.Calibrator(rows, broken, scratch=self.dir).calibrate(rows[0], self.load(rows[0]))
        self.assertEqual(record["missing"], ["bias", "dark", "flat"])
        self.assertIn("Calibration frames could not be read (ReadFailure).", record["notes"])


class UploadedMastersTest(CalibrationBase):
    def master(self, name: str, data: np.ndarray, kind: str, header: dict) -> list[dict]:
        rows = self.add(name, data.astype(np.float32), {"IMAGETYP": f"Master {kind}", "NCOMBINE": 20, **header},
                        category=kind.lower())
        self.assertEqual(rows[0]["stack"]["kind"], "master")
        return rows

    def test_uploaded_masters_are_used_and_recorded(self):
        s = Sensor()
        n = 20
        bias = np.mean([s.frame(exposure=0.0) for _ in range(n)], axis=0)
        dark = np.mean([s.frame(exposure=LIGHT_EXPOSURE) for _ in range(n)], axis=0) - bias  # bias-subtracted
        flat = np.mean([s.frame(exposure=2.0, light=25000.0) for _ in range(n)], axis=0) - bias
        flat /= np.median(flat)  # normalized, as most programs store it
        rows = (self.lights(s, 1) + self.master("mbias.fits", bias, "Bias", {"EXPTIME": 0.0})
                + self.master("mdark.fits", dark, "Dark", {"EXPTIME": LIGHT_EXPOSURE, "CCD-TEMP": -10.0})
                + self.master("mflat.fits", flat, "Flat", {"EXPTIME": 2.0, "FILTER": "R"})
                + self.bias(s, 3))  # single bias frames too: the uploaded master wins
        ((pixels, record),) = self.calibrate_all(rows)
        self.assert_flat_sky(pixels)
        self.assertEqual(record["dark"]["source"], "uploaded")
        self.assertFalse(record["dark"]["includesBias"])  # detected: its median is far below the bias's
        self.assertEqual(record["bias"]["source"], "uploaded")
        self.assertEqual(record["bias"]["framesAvailable"], 4)
        self.assertEqual(record["flat"]["calibratedWith"], "uploaded-master")
        self.assertTrue(record["complete"])
        self.assertIn("Uploaded master mdark.fits used for the dark.", record["notes"])

    def test_normalized_masters_are_rescaled_to_the_lights_adu(self):
        s = Sensor()
        bias = np.mean([s.frame(exposure=0.0) for _ in range(10)], axis=0) / 65535.0
        rows = self.lights(s, 1) + self.master("mbias.fits", bias, "Bias", {})
        ((pixels, record),) = self.calibrate_all(rows)
        self.assertTrue(record["rescaled"])
        self.assertTrue(record["bias"]["applied"])
        self.assertAlmostEqual(float(np.nanmedian(pixels)), SKY * float(np.median(s.response))
                               + DARK_RATE * LIGHT_EXPOSURE, delta=15.0)


class CombineTest(unittest.TestCase):
    def test_sigma_clipping_rejects_a_cosmic_ray_and_keeps_hot_pixels(self):
        rng = np.random.default_rng(5)
        stack = rng.normal(100.0, 5.0, (9, 20, 30)).astype(np.float32)
        stack[:, 3, 4] += 2000.0  # a hot pixel: in every frame
        stack[2, 10, 10] = 30000.0  # a cosmic ray: in one
        out = calibration.clipped_median(stack)
        self.assertGreater(out[3, 4], 2000.0)
        self.assertLess(abs(out[10, 10] - 100.0), 10.0)
        self.assertLess(abs(float(np.median(out)) - 100.0), 1.0)

    def test_strips_under_a_small_memory_budget_give_the_same_master(self):
        import tempfile
        rng = np.random.default_rng(6)
        data = [rng.normal(500.0, 6.0, (3, 40, 50)).astype(np.float32) for _ in range(7)]  # RGB planes
        results = []
        for budget in (1 << 30, 7 * 50 * 4 * calibration.WORK_COPIES * 3):  # everything at once; three rows a strip
            with tempfile.TemporaryDirectory() as d:
                c = calibration.Combiner(Path(d), memory_bytes=budget)
                for frame in data:
                    self.assertTrue(c.add(frame))
                self.assertFalse(c.add(np.zeros((2, 2), np.float32)))
                results.append(c.combine())
                self.assertEqual(list(Path(d).iterdir()), [])  # the inputs are removed
        self.assertEqual(results[0].shape, (3, 40, 50))
        np.testing.assert_array_equal(results[0], results[1])

    def test_rgb_flats_are_normalized_per_plane_and_unlit_pixels_masked(self):
        rgb = np.stack([np.full((10, 10), v, np.float32) for v in (100.0, 400.0, 200.0)])
        rgb[1, 0, 0] = 0.0
        out = calibration.normalize(rgb, "rgb")
        self.assertEqual([float(np.median(p)) for p in out], [1.0, 1.0, 1.0])
        self.assertEqual(out[1, 0, 0], 0.0)

    def test_the_scratch_limit_keeps_an_evenly_spaced_subset(self):
        self.assertEqual(calibration._subset(10, 3), [0, 4, 9])  # noqa: SLF001
        self.assertEqual(calibration._subset(3, 5), [0, 1, 2])  # noqa: SLF001


class ScratchLimitTest(CalibrationBase):
    def test_a_master_from_more_frames_than_the_scratch_space_uses_a_subset(self):
        s = Sensor()
        rows = self.lights(s, 1) + self.bias(s, 6)
        ((_, record),) = self.calibrate_all(rows, scratch_bytes=H * W * 4 * 3)
        self.assertEqual((record["bias"]["frames"], record["bias"]["framesAvailable"]), (3, 6))
        self.assertIn("The bias master combines 3 of 6 frames (scratch space limit).", record["notes"])


if __name__ == "__main__":
    unittest.main()
