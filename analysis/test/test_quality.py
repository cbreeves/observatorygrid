# SPDX-License-Identifier: Apache-2.0
"""Quality flags and calibration completeness (frame_analysis.quality, trails; T-099) on synthetic sets: a cloudy
frame, a trail, elongated stars, drift, a duplicate, defocus; missing flats for one filter, darks at the wrong
temperature, darks to scale with a bias, and lights without an exposure. Every frame is generated here; no real
observations (CLAUDE.md rule 7)."""
from __future__ import annotations

import math
import shutil
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from astap_stub import Stub, solved_ini  # noqa: E402
from frame_analysis import analyze, quality, schema, stats, summary, trails, writers  # noqa: E402
from synth import frames, starfield  # noqa: E402
from test_analyze import FIELD, H, W, Base  # noqa: E402

SAT = 65535.0


def add_trail(img: np.ndarray, *, angle: float = 30.0, amp: float = 300.0, width: float = 1.5, x0: float = 100.0,
              y0: float = 50.0) -> np.ndarray:
    """IMAGE with a straight trail (Gaussian profile across, WIDTH σ) through (x0, y0) at ANGLE degrees from +x."""
    h, w = img.shape
    yy, xx = np.mgrid[0:h, 0:w]
    t = math.radians(angle)
    d = -(xx - x0) * math.sin(t) + (yy - y0) * math.cos(t)
    return np.clip(np.rint(img + amp * np.exp(-0.5 * (d / width) ** 2)), 0, 65535).astype(np.uint16)


def light(seed: int, *, transparency: float = 1.0, background: float = 800.0, fwhm: float = 3.0,
          ellipticity: float = 0.0, angle: float = 0.0, trail: bool = False) -> np.ndarray:
    """One frame of a fixed field (the same stars every time): 40 bright and 80 faint stars, their light scaled by
    TRANSPARENCY, on BACKGROUND with noise 10 ADU drawn from SEED."""
    kw = dict(fwhm=fwhm, ellipticity=ellipticity, angle=angle, background=0.0, noise=0.0)
    bright, _ = frames.stars(H, W, n=40, peak=(800.0, 8000.0), seed=1, **kw)
    faint, _ = frames.stars(H, W, n=80, peak=(60.0, 150.0), seed=2, **kw)
    img = (bright.astype(np.float64) + faint) * transparency + background
    img += np.random.default_rng(seed).normal(0.0, 10.0, img.shape)
    img = np.clip(np.rint(img), 0, 65535).astype(np.uint16)
    return add_trail(img) if trail else img


class TrailTest(unittest.TestCase):
    def science(self, img: np.ndarray) -> dict:
        return stats.science_stats(img.astype(np.float32), SAT)[0]

    def test_a_trail_is_found_and_clean_frames_have_none(self):
        clean = light(1)
        self.assertEqual(self.science(clean)["trails"], 0)
        for angle, amp in ((30.0, 300.0), (137.0, 60.0), (75.0, 40.0)):
            with self.subTest(angle=angle, amp=amp):
                self.assertEqual(self.science(add_trail(clean, angle=angle, amp=amp, x0=380, y0=250))["trails"], 1)

    def test_two_trails_through_a_busy_field(self):
        img, _ = frames.stars(H, W, n=400, peak=(40.0, 30000.0), saturate=5, seed=9)
        self.assertEqual(self.science(img)["trails"], 0)
        two = add_trail(add_trail(img, angle=20.0), angle=110.0, x0=400, y0=300)
        self.assertEqual(self.science(two)["trails"], 2)

    def test_a_large_frame_is_binned_and_still_checked(self):
        img, _ = frames.stars(2000, 3000, n=600, peak=(40.0, 20000.0), saturate=10, seed=5)
        self.assertEqual(self.science(img)["trails"], 0)
        self.assertEqual(self.science(add_trail(img, angle=63.0, amp=150.0, width=1.2, x0=1500, y0=1000))["trails"], 1)

    def test_column_defects_and_nebulae_are_not_trails(self):
        img = light(2).astype(np.float64)
        col = img.copy()
        col[:, 300] += 200.0
        row = img.copy()
        row[200, :] += 200.0
        yy, xx = np.mgrid[0:H, 0:W]
        neb = img + 300.0 * np.exp(-((xx - 400) ** 2 + (yy - 250) ** 2) / (2 * 80.0**2))
        for name, data in (("column", col), ("row", row), ("nebula", neb)):
            with self.subTest(name):
                self.assertEqual(self.science(np.clip(data, 0, 65535).astype(np.uint16))["trails"], 0)

    def test_tiny_or_noiseless_images_have_no_trails(self):
        self.assertEqual(trails.count(np.zeros((8, 8)), 1.0, [], None), 0)
        self.assertEqual(trails.count(np.zeros((64, 64)), 0.0, [], None), 0)


class ElongationTest(unittest.TestCase):
    def test_direction_of_elongated_stars_and_none_for_round_ones(self):
        for angle in (30.0, 120.0, 170.0):
            with self.subTest(angle=angle):
                sci = stats.science_stats(light(3, ellipticity=0.35, angle=angle).astype(np.float32), SAT)[0]
                self.assertGreater(sci["eccentricity"], quality.ELONGATED_ECCENTRICITY)
                diff = abs((sci["elongationAngleDeg"] - angle + 90.0) % 180.0 - 90.0)
                self.assertLess(diff, 2.0)
        for seed in range(4):
            sci = stats.science_stats(light(seed).astype(np.float32), SAT)[0]
            self.assertIsNone(sci["elongationAngleDeg"])
            self.assertLess(sci["eccentricity"], quality.ELONGATED_ECCENTRICITY)  # faint stars' noise: ≈ 0.3


class SetBase(Base):
    def add(self, name: str, data: np.ndarray, header: dict, *, category: str, group: str | None = None,
            source: Path | None = None) -> list[dict]:
        path = self.dir / name
        if source is not None:
            shutil.copy(source, path)
        else:
            frames.write_fits(path, data, header)
        return analyze.analyze_file(path, file_id=f"id-{name}", name=name, context=self.ctx, group=group,
                                    category=category)

    def lights_header(self, i: int, *, exposure: float | None = 120.0, temp: float = -10.0, filt: str = "R") -> dict:
        h = {"FILTER": filt, "CCD-TEMP": temp, "XBINNING": 1, "YBINNING": 1,
             "DATE-OBS": f"2026-12-01T22:{10 + 3 * i:02d}:00"}
        if exposure is not None:
            h["EXPTIME"] = exposure
        return h


class QualityFlagsTest(SetBase):
    def test_a_set_with_one_problem_per_frame(self):
        rows: list[dict] = []
        plan = [
            ("L0.fits", {}), ("L1.fits", {}), ("L2.fits", {}), ("L3.fits", {}),
            ("cloudy.fits", {"transparency": 0.3, "background": 900.0}),
            ("trail.fits", {"trail": True}),
            ("elongated.fits", {"ellipticity": 0.35, "angle": 30.0}),
            ("soft.fits", {"fwhm": 5.0}),
        ]
        for i, (name, kw) in enumerate(plan):
            rows += self.add(name, light(100 + i, **kw), self.lights_header(i), category="science", group="M 57/R")
        # The mount slipped: the next frame solves 0.02° away (72″; 5 % of the 0.21° field is 38″).
        moved = starfield.Field(ra=FIELD.ra + 0.02 / math.cos(math.radians(FIELD.dec)), dec=FIELD.dec,
                                scale=FIELD.scale, rotation=FIELD.rotation, width=W, height=H)
        Stub(self.dir / "stub", ini=solved_ini(moved))
        rows += self.add("drift.fits", light(120), self.lights_header(len(plan)), category="science", group="M 57/R")
        Stub(self.dir / "stub", ini=solved_ini(FIELD))
        # The same file uploaded twice under another name.
        rows += self.add("copy-of-L1.fits", None, {}, category="science", group="M 57/R", source=self.dir / "L1.fits")
        # The same pixels as a bias, under another name and header (identical statistics).
        b = frames.bias(H, W, seed=7)
        rows += self.add("bias1.fits", b, {"IMAGETYP": "Bias"}, category="bias")
        rows += self.add("bias2.fits", b, {"IMAGETYP": "Bias", "OBSERVER": "x"}, category="bias")
        self.assertTrue(all(r["status"] == "analyzed" for r in rows), [r["reason"] for r in rows])
        self.assertTrue(all(r["quality"] is None for r in rows))  # before the set's checks

        out = quality.apply(rows)
        by = {r["name"]: r for r in out}
        for r in out:
            schema.validate(r, "row")
        flags = {name: by[name]["flags"] for name in by}
        self.assertEqual(flags["cloudy.fits"], ["clouds"], by["cloudy.fits"]["quality"])
        self.assertEqual(flags["trail.fits"], ["trail"])
        self.assertEqual(flags["elongated.fits"], ["elongated"])
        self.assertAlmostEqual(by["elongated.fits"]["science"]["elongationAngleDeg"], 30.0, delta=2.0)
        self.assertEqual(flags["soft.fits"], ["focus"])
        self.assertEqual(flags["drift.fits"], ["drift"])
        self.assertAlmostEqual(by["drift.fits"]["quality"]["driftArcsec"], 72.0, delta=0.5)
        self.assertEqual(flags["copy-of-L1.fits"], ["duplicate"])
        self.assertEqual(by["copy-of-L1.fits"]["quality"]["duplicateOf"], "L1.fits")
        self.assertEqual(flags["bias2.fits"], ["duplicate"])
        self.assertEqual(by["bias2.fits"]["quality"]["duplicateOf"], "bias1.fits")
        for name in ("L0.fits", "L1.fits", "L2.fits", "L3.fits", "bias1.fits"):
            self.assertEqual(flags[name], [], (name, by[name]["quality"]))

        q = by["cloudy.fits"]["quality"]
        self.assertLess(q["starFluxRatio"], 0.4)
        self.assertLess(q["starCountRatio"], 0.8)
        self.assertGreater(q["backgroundRatio"], 1.0)
        self.assertGreaterEqual(by["soft.fits"]["quality"]["fwhmRatioToBest"], quality.FOCUS_RATIO)
        self.assertAlmostEqual(by["L1.fits"]["quality"]["driftArcsec"], 0.0, places=3)
        self.assertIsNone(by["L0.fits"]["quality"]["driftArcsec"])  # the first solved frame
        self.assertIsNone(by["bias1.fits"]["quality"]["starCountRatio"])

        # Applying again gives the same rows (flags are recomputed, not appended).
        self.assertEqual(quality.apply(out), out)

        s = summary.summarize(out)
        self.assertEqual(s["flagged"], {"clouds": 1, "trail": 1, "elongated": 1, "drift": 1, "focus": 1,
                                        "duplicate": 2})
        writers.to_json(out, s)
        csv_text = writers.to_csv(out)
        self.assertIn("quality.duplicateOf", csv_text.splitlines()[0])

    def test_clouds_need_a_set_and_drift_follows_capture_time(self):
        rows = []
        rows += self.add("a.fits", light(1), self.lights_header(0), category="science", group="T/R")
        rows += self.add("b.fits", light(2, transparency=0.3, background=900.0), self.lights_header(1),
                         category="science", group="T/R")
        out = quality.apply(rows)
        self.assertEqual([r["flags"] for r in out], [[], []])  # two frames: no set median to compare with
        self.assertIsNone(out[1]["quality"]["starFluxRatio"])

        # Uploaded out of order: drift is measured in DATE-OBS order, so the late frame is compared with the
        # second, not the first.
        rows = []
        for i, (name, ra) in enumerate((("first.fits", 0.0), ("third.fits", 0.04), ("second.fits", 0.02))):
            f = starfield.Field(ra=FIELD.ra + ra, dec=FIELD.dec, scale=FIELD.scale, rotation=FIELD.rotation,
                                width=W, height=H)
            Stub(self.dir / "stub", ini=solved_ini(f))
            order = {"first.fits": 0, "second.fits": 1, "third.fits": 2}[name]
            rows += self.add(name, light(10 + i), self.lights_header(order), category="science", group="T/R")
        out = {r["name"]: r for r in quality.apply(rows)}
        step = 0.02 * math.cos(math.radians(FIELD.dec)) * 3600
        self.assertIsNone(out["first.fits"]["quality"]["driftArcsec"])
        self.assertAlmostEqual(out["second.fits"]["quality"]["driftArcsec"], step, delta=0.5)
        self.assertAlmostEqual(out["third.fits"]["quality"]["driftArcsec"], step, delta=0.5)

    def test_rows_not_analyzed_get_no_quality(self):
        bad = analyze.not_analyzed(analyze.base_row("f", "x.txt"), "unsupported-format", "Not an image.")
        (out,) = quality.apply([bad])
        self.assertIsNone(out["quality"])
        self.assertEqual(out["flags"], [])

    def test_header_flags_are_kept(self):
        rows = self.add("b.fits", frames.bias(H, W), {"IMAGETYP": "Flat Field"}, category="bias")
        self.assertEqual(quality.apply(rows)[0]["flags"], ["image-type-mismatch"])


class CompletenessTest(SetBase):
    def lights(self, filt: str, n: int = 2, **kw) -> list[dict]:
        rows = []
        for i in range(n):
            rows += self.add(f"{filt}{i}.fits", light(200 + i + 10 * len(filt) + ord(filt[0])),
                             self.lights_header(i, filt=filt, **kw), category="science", group=f"M 57/{filt}")
        return rows

    def cal(self, name: str, kind: str, data: np.ndarray, **header) -> list[dict]:
        return self.add(name, data, {"XBINNING": 1, "YBINNING": 1, **header}, category=kind)

    def darks(self, exposure: float, temp: float, n: int = 2) -> list[dict]:
        rows = []
        for i in range(n):
            d, _ = frames.dark(H, W, seed=30 + i + int(exposure))
            rows += self.cal(f"dark_{int(exposure)}_{temp}_{i}.fits", "dark", d, EXPTIME=exposure, **{"CCD-TEMP": temp})
        return rows

    def flats(self, filt: str, n: int = 2) -> list[dict]:
        return [r for i in range(n) for r in self.cal(f"flat_{filt}_{i}.fits", "flat", frames.flat(H, W, seed=40 + i),
                                                      FILTER=filt, EXPTIME=2.0)]

    def bias(self, n: int = 2) -> list[dict]:
        return [r for i in range(n) for r in self.cal(f"bias_{i}.fits", "bias", frames.bias(H, W, seed=50 + i))]

    def groups(self, rows: list[dict]) -> dict[str, dict]:
        s = summary.summarize(quality.apply(rows))
        for g in s["calibration"]["completeness"]:
            schema.validate(g, "completeness")
        return {g["filter"]: g for g in s["calibration"]["completeness"]}

    def test_missing_flats_for_one_filter_and_darks_at_the_wrong_temperature(self):
        rows = self.lights("R") + self.lights("G") + self.darks(120.0, -20.0) + self.flats("R") + self.bias()
        g = self.groups(rows)
        self.assertEqual(set(g), {"R", "G"})
        r, gr = g["R"], g["G"]
        self.assertEqual((r["exposureSecondsFromHeader"], r["temperatureCFromHeader"], r["binningFromHeader"]),
                         (120.0, -10.0, "1x1"))
        self.assertEqual((r["width"], r["height"], r["layout"], r["frames"]), (W, H, "mono", 2))
        self.assertEqual(r["darks"]["status"], "mismatched")
        self.assertIn("-20 °C", r["darks"]["message"])
        self.assertIn("-10 °C", r["darks"]["message"])
        self.assertEqual(r["flats"]["status"], "matched")
        self.assertEqual(r["flats"]["frames"], 2)
        self.assertEqual(r["flatCalibration"]["status"], "matched")  # the bias
        self.assertEqual(r["status"], "incomplete")
        self.assertEqual(r["fixes"], [f"Add darks of 120 s at -10 °C ({W}×{H} pixels, binning 1x1), or a bias with "
                                      "darks at -10 °C to scale."])

        self.assertEqual(gr["flats"]["status"], "missing")
        self.assertEqual(gr["flats"]["message"], "No flats for filter G (flats found for: R).")
        self.assertEqual(gr["flatCalibration"]["status"], "unknown")
        self.assertEqual(gr["status"], "incomplete")
        self.assertEqual(len(gr["fixes"]), 2)
        self.assertIn("Add flats taken through filter G", gr["fixes"][1])

    def test_a_complete_set_and_darks_to_scale(self):
        rows = self.lights("R") + self.darks(120.0, -9.0) + self.flats("R") + self.bias()
        g = self.groups(rows)["R"]
        self.assertEqual((g["status"], g["darks"]["status"], g["darks"]["frames"], g["fixes"]),
                         ("complete", "matched", 2, []))
        self.assertIsNone(g["darks"]["message"])

        rows = self.lights("R") + self.darks(60.0, -10.0) + self.flats("R") + self.bias()
        g = self.groups(rows)["R"]
        self.assertEqual((g["status"], g["darks"]["status"]), ("complete", "scalable"))
        self.assertEqual(g["darks"]["frames"], 4)  # two darks and two bias

        rows = self.lights("R") + self.darks(60.0, -10.0) + self.flats("R")  # no bias: neither scaling nor flat cal
        g = self.groups(rows)["R"]
        self.assertEqual((g["darks"]["status"], g["flatCalibration"]["status"]), ("mismatched", "missing"))
        self.assertIn("no bias", g["darks"]["message"])
        self.assertEqual(len(g["fixes"]), 2)

    def test_masters_count_and_master_flats_need_no_calibration(self):
        md = frames.master(frames.dark, 4, h=H, w=W)
        mf = frames.master(frames.flat, 4, h=H, w=W)
        rows = (self.lights("R") + self.cal("master_dark.fits", "dark", md, EXPTIME=120.0, IMAGETYP="Master Dark",
                                            **{"CCD-TEMP": -10.0})
                + self.cal("master_flat.fits", "flat", mf, FILTER="R", IMAGETYP="Master Flat"))
        g = self.groups(rows)["R"]
        self.assertEqual((g["darks"]["status"], g["darks"]["frames"], g["darks"]["masters"]), ("matched", 1, 1))
        self.assertEqual((g["flats"]["status"], g["flats"]["masters"]), ("matched", 1))
        self.assertEqual(g["flatCalibration"]["status"], "not-needed")
        self.assertEqual(g["status"], "complete")

    def test_wrong_size_and_unknown_exposure(self):
        small, _ = frames.dark(H // 2, W // 2)
        rows = self.lights("R") + self.cal("small.fits", "dark", small, EXPTIME=120.0) + self.flats("R") + self.bias()
        g = self.groups(rows)["R"]
        self.assertEqual(g["darks"]["status"], "mismatched")

        rows = self.lights("R", exposure=None) + self.darks(120.0, -10.0) + self.flats("R") + self.bias()
        g = self.groups(rows)["R"]
        self.assertIsNone(g["exposureSecondsFromHeader"])
        self.assertEqual((g["darks"]["status"], g["status"]), ("unknown", "unknown"))
        self.assertTrue(g["fixes"][0].startswith("Record the exposure"))

    def test_groups_split_by_exposure_and_temperature(self):
        rows = (self.lights("R") + self.lights("R2", exposure=300.0) + self.lights("R3", temp=-20.0))
        for r in rows:
            r["group"] = "M 57/R"
            r["headerHints"]["filter"] = "R"
        groups = summary.summarize(rows)["calibration"]["completeness"]
        self.assertEqual(sorted((g["exposureSecondsFromHeader"], g["temperatureCFromHeader"]) for g in groups),
                         [(120.0, -20.0), (120.0, -10.0), (300.0, -10.0)])
        self.assertTrue(all(g["darks"]["status"] == "missing" and g["flats"]["status"] == "missing" for g in groups))


class HintsTest(unittest.TestCase):
    def test_temperature_and_binning(self):
        from frame_analysis.hints import header_hints

        self.assertEqual(header_hints({"CCD-TEMP": -15.25, "XBINNING": 2, "YBINNING": 2})["sensorTemperatureC"],
                         -15.25)
        self.assertEqual(header_hints({"SET-TEMP": -5})["sensorTemperatureC"], -5.0)
        self.assertEqual(header_hints({"XBINNING": 2})["binning"], "2x2")
        self.assertEqual(header_hints({"XBINNING": 3, "YBINNING": 1})["binning"], "3x1")
        for bad in ({"CCD-TEMP": "cold"}, {"CCD-TEMP": 900.0}, {"CCD-TEMP": True}, {"XBINNING": 1.5},
                    {"XBINNING": 0}, {"XBINNING": "x"}):
            h = header_hints(bad)
            self.assertIsNone(h["sensorTemperatureC"])
            self.assertIsNone(h["binning"])


if __name__ == "__main__":
    unittest.main()
