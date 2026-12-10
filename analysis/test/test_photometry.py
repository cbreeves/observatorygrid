# SPDX-License-Identifier: Apache-2.0
"""Photometry (T-104; docs/design/photometry.md §2–§4): the engine (apertures, annulus, registration, CFA, ensemble
selection with variable rejection, saturation), the task end to end on synthetic series (a transit of known depth
and timing recovered; a variable star's magnitudes against known comparison magnitudes), its rows and summary, and
DynamoStore's photometry requests. No AWS and no real observations: every frame is rendered here (CLAUDE.md rule 7)
and plate solving is a stand-in that returns each frame's true WCS (ASTAP itself: the container smoke test)."""
from __future__ import annotations

import io
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import analyze, photometry, photometry_task, task, times  # noqa: E402
from synth import frames as synth_frames  # noqa: E402
from synth import lightcurve as lc  # noqa: E402

REQ, KEY = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"


# ------------------------------------------------------------------------------------------ the engine


class Apertures(unittest.TestCase):
    def test_area_and_sum_of_a_flat_image(self):
        img = np.full((60, 60), 10.0, dtype=np.float32)
        for r in (2.0, 3.7, 8.0):
            s, area = photometry.aperture_sum(img, 30.2, 29.6, r)
            self.assertAlmostEqual(area, math.pi * r * r, delta=0.03 * math.pi * r * r)
            self.assertAlmostEqual(s, 10.0 * area, places=3)

    def test_outside_or_masked_is_nan(self):
        img = np.ones((40, 40), dtype=np.float32)
        self.assertTrue(math.isnan(photometry.aperture_sum(img, 2.0, 20.0, 5.0)[0]))
        img[20, 20] = np.nan
        self.assertTrue(math.isnan(photometry.aperture_sum(img, 20.0, 20.0, 3.0)[0]))

    def test_annulus_rejects_a_star_in_it(self):
        rng = np.random.default_rng(1)
        img = rng.normal(500.0, 5.0, (80, 80)).astype(np.float32)
        img[40, 52:55] += 5000.0  # a neighbour inside the annulus
        bg, sd, n = photometry.annulus(img, 40.0, 40.0, 10.0, 16.0)
        self.assertAlmostEqual(bg, 500.0, delta=1.0)
        self.assertAlmostEqual(sd, 5.0, delta=0.6)
        self.assertGreater(n, 300)

    def test_flux_of_a_rendered_star(self):
        scene = lc.make_scene(n_stars=5, seed=3)
        scene.read_noise = 0.0
        img = lc.render(scene, 11.0, fwhm=3.0).astype(np.float32)
        x, y = scene.field.wcs().all_world2pix([[*scene.target]], 0)[0]
        r_in, r_out = photometry.annulus_radii(3.0)
        bg, _, _ = photometry.annulus(img, x, y, r_in, r_out)
        s, area = photometry.aperture_sum(img, x, y, 3 * 3.0)
        self.assertAlmostEqual((s - bg * area) / lc.adu(11.0), 1.0, delta=0.01)


class Images(unittest.TestCase):
    def test_cfa_green_channel_and_superpixel(self):
        mosaic = np.zeros((4, 6), dtype=np.float32)
        mosaic[0::2, 0::2], mosaic[0::2, 1::2], mosaic[1::2, 0::2], mosaic[1::2, 1::2] = 1, 10, 20, 100  # R G G B
        img, n, label = photometry.photometry_image(mosaic, "cfa", "RGGB")
        self.assertEqual((label, n, img.shape), ("green-channel", 2, (2, 3)))
        self.assertTrue(np.all(img == 15))
        img, n, label = photometry.photometry_image(mosaic, "cfa", None)
        self.assertEqual((label, n), ("superpixel", 4))
        self.assertTrue(np.allclose(img, 131 / 4))
        peaks = photometry.peak_image(mosaic, "cfa", "RGGB")
        self.assertTrue(np.all(peaks == 100))

    def test_rgb_and_mono(self):
        rgb = np.stack([np.full((3, 3), v, np.float32) for v in (1, 2, 3)])
        self.assertEqual(photometry.photometry_image(rgb, "rgb", "RGB")[2], "green-plane")
        self.assertTrue(np.all(photometry.photometry_image(rgb, "rgb", "RGB")[0] == 2))
        self.assertEqual(photometry.photometry_image(rgb[0], "mono", None)[1:], (1, "image"))


class Registration(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(5)
        self.ref = rng.uniform(20, 300, (40, 2))
        self.center = (160.0, 160.0)

    def check(self, angle_deg: float, shift: tuple[float, float], scale: float = 1.0):
        t = math.radians(angle_deg)
        m = np.array([[scale * math.cos(t), -scale * math.sin(t), shift[0]],
                      [scale * math.sin(t), scale * math.cos(t), shift[1]]])
        c = np.array(self.center)
        cur = photometry.transform(m, self.ref - c) + c
        rng = np.random.default_rng(6)
        cur = cur + rng.normal(0, 0.1, cur.shape)
        order = rng.permutation(len(cur))
        reg = photometry.register(self.ref, cur[order][:35], self.center)
        assert reg is not None
        got = photometry.transform(reg.matrix, self.ref)
        self.assertLess(float(np.max(np.hypot(*(got - cur).T))), 0.5)
        self.assertGreaterEqual(reg.matched, 25)

    def test_shift(self):
        self.check(0.0, (7.5, -3.2))

    def test_small_rotation(self):
        self.check(0.6, (2.0, 1.0))

    def test_meridian_flip(self):
        self.check(180.0, (4.0, -6.0))

    def test_too_few_stars(self):
        self.assertIsNone(photometry.register(self.ref[:3], self.ref[:3], self.center))


class Bands(unittest.TestCase):
    def test_filters(self):
        self.assertEqual(photometry.band_for("V", "mono"), ("V", "V"))
        self.assertEqual(photometry.band_for("Johnson B", "mono"), ("B", "B"))
        self.assertEqual(photometry.band_for("Rc", "mono"), ("Rc", "R"))
        self.assertEqual(photometry.band_for("I", "mono"), ("Ic", "I"))
        self.assertEqual(photometry.band_for(None, "mono"), ("V", "CV"))
        self.assertEqual(photometry.band_for("Lum", "mono"), ("V", "CV"))
        self.assertEqual(photometry.band_for(None, "cfa"), ("V", "TG"))
        self.assertEqual(photometry.band_for("Ha", "mono"), (None, None))


class Ensemble(unittest.TestCase):
    def test_a_variable_candidate_is_rejected(self):
        rng = np.random.default_rng(9)
        frames, stars = 50, 8
        m = 1e5 * (1 + rng.normal(0, 0.003, (frames, stars)))
        m[:, 3] *= 1 + 0.1 * np.sin(np.arange(frames) / 4)
        chosen, scatter = photometry.select_ensemble(m)
        self.assertNotIn(3, chosen)
        self.assertEqual(len(chosen), stars - 1)
        self.assertGreater(scatter[3], 5 * np.median(scatter[chosen]))

    def test_at_most_max_ensemble(self):
        rng = np.random.default_rng(10)
        m = 1e5 * (1 + rng.normal(0, 0.003, (30, 30)))
        chosen, _ = photometry.select_ensemble(m)
        self.assertEqual(len(chosen), photometry.MAX_ENSEMBLE)


# ------------------------------------------------------------------------------------------ times


class Times(unittest.TestCase):
    def test_mid_exposure_from_date_obs(self):
        t = times.frame_time("2026-03-14T03:00:00.000", 60.0)
        self.assertEqual((times.iso(t.utc), t.source, t.exposure_s),
                         ("2026-03-14T03:00:30.000Z", "date-obs-mid-exposure", 60.0))
        t = times.frame_time("2026-03-14T03:00:00", None)
        self.assertEqual((times.iso(t.utc), t.source), ("2026-03-14T03:00:00.000Z", "date-obs-no-exposure"))
        self.assertIsNone(times.frame_time("not a date", 10))
        self.assertIsNone(times.frame_time(None, 10))

    def test_bjd_tdb_against_astropy_reference_values(self):
        # Reference values computed with astropy 8.0.3 (Time.light_travel_time, builtin ephemeris) for a site at
        # 33° N, 112° W and the target RA 300.18°, Dec +22.71°; both well inside the IERS tables.
        site = times.Site(33.0, -112.0)
        t = [times.parse_utc("2024-08-15T05:00:00Z"), times.parse_utc("2026-12-10T03:00:00Z")]
        bjd, airmass = times.barycentric(t, 300.18, 22.71, site)
        self.assertAlmostEqual(bjd[0], 2460537.713341406, delta=1e-8)  # 1e-8 d = 0.9 ms
        self.assertAlmostEqual(bjd[1], 2461384.6231655944, delta=1e-8)
        # Altitudes 74.4° and 27.2° from the same computation: airmass close to the secant.
        self.assertAlmostEqual(airmass[0], 1.0382, delta=0.002)
        self.assertAlmostEqual(airmass[1], 2.185, delta=0.01)

    def test_bjd_independent_check(self):
        """BJD_TDB − JD_UTC = (TT − UTC: 69.184 s in 2024) + (TDB − TT: < 2 ms) + the light travel time (< 8.4 min)."""
        t = times.parse_utc("2024-03-20T00:00:00Z")
        bjd, _ = times.barycentric([t], 0.0, 0.0, None)
        diff_s = (bjd[0] - times.jd_utc(t)) * 86400.0
        self.assertLess(abs(diff_s - 69.184), 8.4 * 60 + 0.01)
        # Near the March equinox the Sun is at RA ≈ 0: a target at RA 180° is opposite, so the light reaches the
        # barycentre first and BJD is later by ~8.2 minutes; the one at RA 0° is behind the Sun.
        far, _ = times.barycentric([t], 180.0, 0.0, None)
        self.assertGreater((far[0] - bjd[0]) * 86400.0, 2 * 8.0 * 60)

    def test_rounded_site_errs_less_than_0_4_ms(self):
        t = [times.parse_utc("2026-06-01T04:00:00Z")]
        exact = times.Site(33.0, -112.0)
        exact_bjd, _ = times.barycentric(t, 280.0, -10.0, exact)
        object.__setattr__(exact, "lat_deg", 33.49)  # what the exact site might have been
        object.__setattr__(exact, "lon_deg", -111.51)
        shifted, _ = times.barycentric(t, 280.0, -10.0, exact)
        self.assertLess(abs(shifted[0] - exact_bjd[0]) * 86400.0, 0.0004)

    def test_site_is_rounded_whatever_the_item_holds(self):
        self.assertEqual(times.Site.of({"lat": 33.4, "lon": -111.6}), times.Site(33.0, -112.0))
        self.assertIsNone(times.Site.of({"lat": 95, "lon": 0}))
        self.assertIsNone(times.Site.of(None))

    def test_video_epochs(self):
        from frame_analysis import adv, ser

        self.assertEqual(times.iso(times.video_time(ser.UNIX_EPOCH_TICKS_SECONDS * 0 + 0.5, "ser-trailer").utc),
                         "1970-01-01T00:00:00.500Z")
        self.assertEqual(adv.ADV_EPOCH_UNIX_SECONDS, int(times.parse_utc("2010-01-01T00:00:00Z").timestamp()))
        self.assertEqual(ser.UNIX_EPOCH_TICKS_SECONDS,
                         -int(times.parse_utc("0001-01-01T00:00:00Z").timestamp()))

    def test_airmass(self):
        self.assertAlmostEqual(times.airmass_of(90.0), 1.0, delta=0.001)
        self.assertAlmostEqual(times.airmass_of(30.0), 1.0 / math.sin(math.radians(30)), delta=0.01)
        self.assertIsNone(times.airmass_of(1.0))


# ------------------------------------------------------------------------------------------ the task


class FakeS3:
    def __init__(self, objects: dict[str, bytes]):
        self.objects = objects
        self.reads: list[str] = []

    def get_object(self, *, Bucket: str, Key: str, Range: str | None = None) -> dict:
        self.reads.append(Key)
        return {"Body": io.BytesIO(self.objects[Key])}


class FakeStore:
    def __init__(self, response: dict[str, Any], files: list[dict[str, Any]], rows: list[dict[str, Any]],
                 comparisons: list[dict[str, Any]] | None = None):
        self.item, self._files, self._rows = response, files, rows
        self._comparisons = comparisons or []
        self.phot: dict[tuple[int, int], dict[str, Any]] = {}
        self.progress: list[dict[str, int]] = []
        self.finished: tuple[str, dict[str, Any]] | None = None

    def response(self):
        return self.item

    def files(self):
        return self._files

    def rows(self):
        return [json.loads(json.dumps(r)) for r in self._rows]

    def comparisons(self):
        return self._comparisons

    def photometry_begin(self, run):
        if self.item["status"] != "analyzed" or "photometryCase" not in self.item:
            return False
        self.item.update(photometryStatus="running", photometryRun=run)
        return True

    def photometry_progress(self, run, progress):
        self.progress.append(dict(progress))
        return self.item["status"] == "analyzed"

    def put_photometry_rows(self, run, series, rows):
        for r in rows:
            json.dumps(r, allow_nan=False)
            self.phot[(series, r["n"])] = r

    def photometry_finish(self, run, status, summary):
        json.dumps(summary, allow_nan=False)
        self.finished = (status, summary)
        self.item.update(photometryStatus=status, photometrySummary=summary)
        return True


def fits_bytes(data: np.ndarray, header: dict[str, Any]) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        return synth_frames.write_fits(Path(tmp) / "f.fits", data, header).read_bytes()


def build(series: lc.Series, *, group: str = "Target/V", filt: str | None = "V", cfa: str | None = None,
          gain: float | None = 2.0) -> tuple[list[dict], dict[str, bytes], list[dict]]:
    """(file items, S3 objects, analysis rows) for SERIES: one FITS per frame, analyzed by the real analysis (no
    solver), each row then given the train's scale as if solved."""
    files, objects, rows = [], {}, []
    for i, (img, t) in enumerate(zip(series.frames, series.times)):
        fid = f"{i:08d}-0000-4000-8000-000000000000"
        header: dict[str, Any] = {"DATE-OBS": t.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3], "EXPTIME": series.exposure}
        if filt:
            header["FILTER"] = filt
        if gain:
            header["EGAIN"] = gain
        if cfa:
            header["BAYERPAT"] = cfa
        data = fits_bytes(img, header)
        key = f"responses/{REQ}/{KEY}/science/{fid}"
        objects[key] = data
        files.append({"id": fid, "category": "science", "group": group, "name": f"light_{i:03d}.fits",
                      "bytes": len(data), "s3Key": key})
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "f.fits"
            p.write_bytes(data)
            row = analyze.analyze_file(p, file_id=fid, name=f"light_{i:03d}.fits", group=group, category="science",
                                       context=analyze.Context(solver=None))[0]
        row["science"]["solve"]["scaleArcsecPerPx"] = series.scene.field.scale * (2 if cfa else 1) / (2 if cfa else 1)
        rows.append(row)
    return files, objects, rows


class TrueSolver:
    """Stands in for astap.solve_wcs: recognizes which rendered frame it was given and answers its true WCS."""

    def __init__(self, series: lc.Series, binning: int = 1, fail: bool = False):
        self.series, self.binning, self.fail = series, binning, fail
        self.calls = 0

    def __call__(self, pixels, hints, *, config=None, scratch=None):
        self.calls += 1
        if self.fail:
            return {"status": "not-solved"}, None
        for i, f in enumerate(self.series.frames):
            if self.binning == 1 and np.array_equal(pixels, f.astype(np.float32)):
                return {"status": "solved"}, self.series.wcs(i)
            if self.binning == 2 and pixels.shape == (f.shape[0] // 2, f.shape[1] // 2):
                w = self.series.wcs(i)
                if np.allclose(pixels, green_of(f), atol=1):
                    w.wcs.crpix = [(w.wcs.crpix[0] - 0.5) / 2 + 0.5, (w.wcs.crpix[1] - 0.5) / 2 + 0.5]
                    w.wcs.cd = np.array(w.wcs.cd) * 2
                    return {"status": "solved"}, w
        return {"status": "not-solved"}, None


def green_of(f: np.ndarray) -> np.ndarray:
    return photometry.photometry_image(f.astype(np.float32), "cfa", "RGGB")[0]


class TaskBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.scratch = Path(self.tmp.name)
        self.events: list[dict] = []

    def tearDown(self):
        self.tmp.cleanup()

    def run_photometry(self, store, s3, solver, stopping=lambda: False) -> int:
        fetch = task.Run(store=store, s3=s3, bucket="b", scratch=self.scratch, log=self.events.append,
                         sleep=lambda s: None)
        run = photometry_task.PhotometryRun(store=store, s3=s3, bucket="b", scratch=self.scratch,
                                            download=fetch._download, stopping=stopping,
                                            log=self.events.append)
        run.solve_wcs = solver
        return run.run()

    @staticmethod
    def response(**extra) -> dict[str, Any]:
        item = {"status": "analyzed", "analysisRuns": 1, "photometryCase": "transit",
                "analysisTargets": [{"name": "Target", "raDeg": 0.0, "decDeg": 0.0}],
                "siteRegion": {"lat": 33, "lon": -112}}
        item.update(extra)
        return item


class Transit(TaskBase):
    series: lc.Series
    built: tuple

    @classmethod
    def setUpClass(cls):
        cls.depth, cls.mid_min = 0.02, 80.0
        cls.series = lc.transit_series(frames=72, depth=cls.depth, mid_min=cls.mid_min, duration_min=90.0,
                                       ingress_min=15.0)
        # Frame 5 under cloud: the analysis's quality check flags it, and photometry keeps it marked excluded.
        dx, dy = cls.series.offsets[5]
        scene = lc.Scene(cls.series.scene.field, cls.series.scene.stars, sky=cls.series.scene.sky * 1.3)
        cls.series.frames[5] = lc.render(scene, cls.series.target_mags[5], dx=dx, dy=dy, frame=5,
                                         transparency=0.01)
        cls.built = build(cls.series)

    def test_transit_depth_and_timing_recovered(self):
        files, objects, rows = self.built
        ra, dec = self.series.scene.target
        store = FakeStore(self.response(analysisTargets=[{"name": "Target", "raDeg": ra, "decDeg": dec}]),
                          files, rows)
        self.assertEqual(self.run_photometry(store, FakeS3(objects), TrueSolver(self.series)), 0)
        status, summary = store.finished
        self.assertEqual(status, "done")
        s = summary["series"][0]
        self.assertTrue(s["ok"], s)
        self.assertEqual((s["measuredOn"], s["frames"], s["used"], s["excluded"]), ("image", 72, 71, {"clouds": 1}))
        self.assertGreaterEqual(len(s["ensemble"]), photometry.MIN_ENSEMBLE)
        self.assertIn(s["apertureFactor"], photometry.RADIUS_FACTORS)
        self.assertEqual(s["errorModels"], ["ccd-equation-header-gain"])
        self.assertEqual(s["timeSources"], ["date-obs-mid-exposure"])
        self.assertEqual(s["medianCadenceSeconds"], 120.0)
        self.assertFalse(s["standardized"])
        rows_out = [store.phot[(0, n)] for n in range(72)]
        self.assertEqual(tuple(rows_out[0]), photometry_task.PHOT_ROW_FIELDS)
        self.assertEqual(rows_out[5]["excluded"], ["clouds"])
        self.assertFalse(rows_out[5]["used"])
        self.assertIsNotNone(rows_out[5]["relativeFlux"])  # measured all the same
        # Depth: in-transit bottom against out of transit.
        t_min = np.array([(i * 120 + 30) / 60 for i in range(72)])
        rel = np.array([r["relativeFlux"] for r in rows_out], dtype=float)
        used = np.array([r["used"] for r in rows_out])
        bottom = used & (np.abs(t_min - self.mid_min) <= 45 - 15)
        out = used & (np.abs(t_min - self.mid_min) >= 45)
        depth = 1 - np.median(rel[bottom]) / np.median(rel[out])
        self.assertAlmostEqual(depth, self.depth, delta=0.15 * self.depth)
        # Timing: the mid-point between the half-depth crossings, against the known mid-time.
        level = np.median(rel[out]) * (1 - self.depth / 2)
        below = np.nonzero(used & (rel < level))[0]
        mid = (t_min[below[0]] + t_min[below[-1]]) / 2
        self.assertLess(abs(mid - self.mid_min), 3.0)
        # Errors are plausible: the scatter out of transit is within a factor of 2 of the quoted errors.
        err = np.median([r["relativeFluxErr"] for r in rows_out])
        self.assertLess(np.std(rel[out]) / err, 2.0)
        self.assertGreater(np.std(rel[out]) / err, 0.5)
        # Times: BJD_TDB after JD_UTC by 69 s ± the light travel time; airmass from the rounded site.
        r0 = rows_out[0]
        self.assertEqual(r0["utc"], "2026-03-14T03:00:30.000Z")
        self.assertLess(abs((r0["bjdTdb"] - r0["jdUtc"]) * 86400 - 69.184), 500.4)
        self.assertIsNotNone(r0["airmass"])
        # Progress was reported and the logs hold no names or coordinates.
        self.assertTrue(store.progress)
        self.assertNotIn("light_", json.dumps(self.events))
        self.assertNotIn(f"{ra:.3f}"[:6], json.dumps(self.events))

    def test_reference_not_solved_fails_the_series(self):
        files, objects, rows = self.built
        ra, dec = self.series.scene.target
        store = FakeStore(self.response(analysisTargets=[{"name": "Target", "raDeg": ra, "decDeg": dec}]),
                          files[:6], rows[:6])
        self.assertEqual(self.run_photometry(store, FakeS3(objects), TrueSolver(self.series, fail=True)), 0)
        status, summary = store.finished
        self.assertEqual(status, "failed")
        self.assertEqual(summary["series"][0]["reason"], "not-solved")
        self.assertEqual(len(store.phot), 6)
        self.assertTrue(all(not r["used"] for r in store.phot.values()))


class Variable(TaskBase):
    def comparison_item(self, series: lc.Series, band: str = "V") -> dict[str, Any]:
        ra, dec = series.scene.target
        stars = []
        for i in range(1, len(series.scene.stars)):
            sra, sdec, mag = series.scene.stars[i]
            if abs(mag - series.scene.stars[0, 2]) < 2.0:
                stars.append({"auid": f"000-AAA-{i:03d}", "label": f"{round(mag * 10)}", "raDeg": float(sra),
                              "decDeg": float(sdec), "bands": [{"band": band, "mag": round(float(mag), 3),
                                                                "err": 0.01}]})
        return {"source": "aavso-vsp", "state": "ok", "target": {"raDeg": ra, "decDeg": dec}, "chartId": "X12345AB",
                "stars": stars[:12]}

    def test_magnitudes_against_known_comparison_magnitudes(self):
        series = lc.variable_series(frames=30, variable_comparison=4)
        files, objects, rows = build(series, group="Target/V")
        ra, dec = series.scene.target
        store = FakeStore(self.response(photometryCase="variable",
                                        analysisTargets=[{"name": "Target", "raDeg": ra, "decDeg": dec}]),
                          files, rows, [self.comparison_item(series),
                                        {"source": "aavso-vsp", "state": "ok", "target": {"raDeg": 1, "decDeg": 1},
                                         "stars": []}])
        self.assertEqual(self.run_photometry(store, FakeS3(objects), TrueSolver(series)), 0)
        status, summary = store.finished
        s = summary["series"][0]
        self.assertTrue(s["ok"], s)
        self.assertTrue(s["standardized"])
        self.assertEqual((s["band"], s["aavsoFilter"], s["transformed"], s["comparisonChartId"]),
                         ("V", "V", False, "X12345AB"))
        self.assertEqual(summary["comparisonSources"], ["aavso-vsp"])
        self.assertGreaterEqual(s["zeroPointStars"], 1)
        rows_out = [store.phot[(0, n)] for n in range(30)]
        got = np.array([r["mag"] for r in rows_out], dtype=float)
        truth = np.array(series.target_mags)
        self.assertLess(float(np.max(np.abs(got - truth))), 0.03)
        self.assertLess(float(np.median([r["magErr"] for r in rows_out])), 0.02)
        # The varying comparison star (scene index 4) is not in the ensemble.
        x4, y4 = series.wcs(0).all_world2pix([series.scene.stars[4, :2]], 0)[0]
        ens = [(e["x"], e["y"]) for e in s["ensemble"]]
        self.assertFalse(any(math.hypot(x - x4, y - y4) < 3 for x, y in ens))
        cat = [e for e in s["ensemble"] if e["catalog"]]
        self.assertTrue(cat and all(e["catalog"]["band"] == "V" and e["catalog"]["mag"] is not None for e in cat))
        self.assertIsNotNone(s["check"])

    def test_without_comparisons_differential_only(self):
        series = lc.variable_series(frames=12)
        files, objects, rows = build(series)
        ra, dec = series.scene.target
        store = FakeStore(self.response(photometryCase="variable",
                                        analysisTargets=[{"name": "Target", "raDeg": ra, "decDeg": dec}]),
                          files, rows)
        self.run_photometry(store, FakeS3(objects), TrueSolver(series))
        s = store.finished[1]["series"][0]
        self.assertTrue(s["ok"])
        self.assertFalse(s["standardized"])
        self.assertEqual(store.finished[1]["comparisonSources"], [])
        self.assertTrue(all(r["mag"] is None for r in store.phot.values()))
        # Differential magnitudes follow the target's changes.
        dm = np.array([store.phot[(0, n)]["diffMag"] for n in range(12)])
        truth = np.array(series.target_mags)
        self.assertLess(float(np.max(np.abs((dm - dm.mean()) - (truth - truth.mean())))), 0.03)


class Cfa(TaskBase):
    def test_green_channel_of_a_colour_camera(self):
        series = lc.transit_series(frames=10, depth=0.0, drift_px=2.0)
        mosaics = []
        for f in series.frames:
            m = np.zeros((f.shape[0] * 2, f.shape[1] * 2), dtype=np.uint16)
            # Every sensor pixel sees the image (a 2× upsampled scene): the green channel is the scene again.
            up = np.repeat(np.repeat(f, 2, axis=0), 2, axis=1)
            m[:] = up
            mosaics.append(m)
        cfa_series = lc.Series(series.scene, mosaics, series.times, series.exposure, series.target_mags,
                               series.offsets)
        files, objects, rows = build(cfa_series, cfa="RGGB", filt=None, group="Target")
        for r in rows:
            r["color"]["layout"], r["color"]["pattern"] = "cfa", "RGGB"
        ra, dec = series.scene.target

        def solver(pixels, hints, *, config=None, scratch=None):
            for i, f in enumerate(series.frames):
                if np.allclose(pixels, f.astype(np.float32)):
                    return {"status": "solved"}, series.wcs(i)
            return {"status": "not-solved"}, None

        store = FakeStore(self.response(analysisTargets=[{"name": "Target", "raDeg": ra, "decDeg": dec}]),
                          files, rows)
        self.run_photometry(store, FakeS3(objects), solver)
        s = store.finished[1]["series"][0]
        self.assertTrue(s["ok"], s)
        self.assertEqual((s["measuredOn"], s["layout"], s["aavsoFilter"]), ("green-channel", "cfa", "TG"))
        rel = np.array([store.phot[(0, n)]["relativeFlux"] for n in range(10)])
        self.assertLess(float(np.std(rel)), 0.01)


class Saturation(unittest.TestCase):
    def test_saturated_candidates_and_target(self):
        series = lc.transit_series(frames=8, depth=0.0)
        scene = series.scene
        frames = [f.astype(np.float32) for f in series.frames]
        w = series.wcs(0)
        tx, ty = w.all_world2pix([[*scene.target]], 0)[0]
        ref = photometry.build_reference(frames[0], series.frames[0], 65535.0, (tx, ty))
        ms = [photometry.measure_frame(f, raw, 65535.0, ref, is_reference=(i == 0))
              for i, (f, raw) in enumerate(zip(frames, series.frames))]
        # Saturate candidate 0 in one frame and the target in another (their uncalibrated peaks).
        ms[3].peak[1] = 60000.0
        ms[6].peak[0] = 65000.0
        r = photometry.solve_series(ms, [[] for _ in ms], ref)
        self.assertTrue(r.ok)
        self.assertNotIn(0, r.ensemble)
        self.assertEqual(r.excluded[6], ["target-saturated"])
        self.assertFalse(r.used[6])


class Nothing(TaskBase):
    def test_not_a_photometry_case_or_not_analyzed(self):
        for item in ({"status": "analyzed"}, {"status": "analyzing", "photometryCase": "transit"},
                     {"status": "analyzed", "photometryCase": "deep"}):
            store = FakeStore(item, [], [])
            self.assertEqual(self.run_photometry(store, FakeS3({}), TrueSolver(None)), 0)
            self.assertIsNone(store.finished)

    def test_already_done_for_this_run(self):
        store = FakeStore(self.response(photometryRun=1, photometryStatus="done"), [], [])
        self.run_photometry(store, FakeS3({}), TrueSolver(None))
        self.assertIsNone(store.finished)
        store = FakeStore(self.response(photometryRun=1, photometryStatus="done", analysisRuns=2), [], [])
        self.run_photometry(store, FakeS3({}), TrueSolver(None))
        self.assertEqual(store.finished[0], "none")
        self.assertIn("no timed science frames", store.finished[1]["message"])


# ------------------------------------------------------------------------------------------ DynamoStore


class ConditionalFailed(Exception):
    response = {"Error": {"Code": "ConditionalCheckFailedException"}}


class FakeDynamo:
    def __init__(self, fail_updates: bool = False):
        self.calls: list[tuple[str, dict]] = []
        self.fail_updates = fail_updates

    def query(self, **kw):
        self.calls.append(("query", kw))
        return {"Items": [{"pk": {"S": "REQ#x"}, "sk": {"S": "COMP#00"}, "state": {"S": "ok"}}]}

    def put_item(self, **kw):
        self.calls.append(("put_item", kw))

    def update_item(self, **kw):
        self.calls.append(("update_item", kw))
        if self.fail_updates:
            raise ConditionalFailed()


class Dynamo(unittest.TestCase):
    def store(self, client, requests_table="requests"):
        return task.DynamoStore(client, "responses", REQ, KEY, clock=lambda: "2026-12-10T00:00:00.000Z",
                                requests_table=requests_table)

    def test_comparisons_query_the_requests_table_in_the_request_partition(self):
        client = FakeDynamo()
        items = self.store(client).comparisons()
        self.assertEqual(items[0]["state"], "ok")
        kind, kw = client.calls[0]
        self.assertEqual(kw["TableName"], "requests")
        self.assertEqual(kw["ExpressionAttributeValues"][":pk"], {"S": f"REQ#{REQ}"})
        self.assertEqual(kw["ExpressionAttributeValues"][":p"], {"S": "COMP#"})
        self.assertEqual(self.store(FakeDynamo(), requests_table=None).comparisons(), [])

    def test_rows_keys_and_conditions(self):
        client = FakeDynamo()
        s = self.store(client)
        self.assertTrue(s.photometry_begin(2))
        s.put_photometry_rows(2, 1, [{"n": 7, "used": True}])
        self.assertTrue(s.photometry_finish(2, "done", {"status": "done"}))
        begin, put, finish = (kw for _, kw in client.calls)
        self.assertIn("attribute_exists(photometryCase)", begin["ConditionExpression"])
        self.assertIn("#s = :analyzed", begin["ConditionExpression"])
        self.assertEqual(put["Item"]["sk"], {"S": f"PHOT#{KEY}#01#000007"})
        self.assertEqual(put["Item"]["run"], {"N": "2"})
        self.assertEqual(json.loads(put["Item"]["row"]["S"]), {"n": 7, "used": True})
        self.assertIn("photometryRun = :run", finish["ConditionExpression"])
        self.assertFalse(self.store(FakeDynamo(fail_updates=True)).photometry_begin(1))


class Main(unittest.TestCase):
    def test_photometry_needs_its_environment(self):
        import os
        from unittest import mock

        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(SystemExit):
                task.main(["photometry"])

    def test_errors_are_logged_by_class_name(self):
        events: list[dict] = []

        class Broken:
            def query(self, **kw):
                raise RuntimeError("secret key REQ#abc")

        code = task.run_photometry(REQ, KEY, "b", "t", None, Broken(), FakeS3({}), lambda: False, log=events.append)
        self.assertEqual(code, 1)
        self.assertEqual(events[-1], {"event": "photometry", "outcome": "error", "error": "RuntimeError"})


if __name__ == "__main__":
    unittest.main()
