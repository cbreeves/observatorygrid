# SPDX-License-Identifier: Apache-2.0
"""Rows, summary and writers (frame_analysis.analyze, summary, writers, schema; T-080), end to end on synthetic
files: a zip-mode archive read through ranged reads, frames-mode files with categories, and the rule that header
values never appear as measured results (docs/design/frame-analysis.md decision 1)."""
from __future__ import annotations

import csv
import io
import json
import math
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from astap_stub import Stub, solved_ini  # noqa: E402
from frame_analysis import analyze, astap, schema, stats, summary, writers, zipstream  # noqa: E402
from synth import frames, starfield  # noqa: E402
from test_zipstream import FakeS3  # noqa: E402

H, W = 512, 768
FIELD = starfield.Field(ra=283.396, dec=33.029, scale=1.5, rotation=12.0, width=W, height=H)
MEASURED = ("image", "science", "bias", "dark", "flat")


def fits_bytes(data: np.ndarray, header: dict | None = None) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        return frames.write_fits(Path(tmp) / "f.fits", data, header).read_bytes()


def numbers(obj) -> list[float]:
    """Every number inside OBJ (recursively)."""
    if isinstance(obj, bool) or obj is None:
        return []
    if isinstance(obj, (int, float)):
        return [float(obj)]
    if isinstance(obj, dict):
        return [n for v in obj.values() for n in numbers(v)]
    if isinstance(obj, list):
        return [n for v in obj for n in numbers(v)]
    return []


def strings(obj) -> list[str]:
    if isinstance(obj, str):
        return [obj]
    if isinstance(obj, dict):
        return [s for v in obj.values() for s in strings(v)]
    if isinstance(obj, list):
        return [s for v in obj for s in strings(v)]
    return []


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        (self.dir / "stub").mkdir()
        self.stub = Stub(self.dir / "stub", ini=solved_ini(FIELD))
        self.ctx = analyze.Context(target=(FIELD.ra, FIELD.dec), scale_arcsec=1.52,
                                   solver=astap.SolverConfig(executable=str(self.stub.path)), scratch=self.dir)

    def tearDown(self):
        self.tmp.cleanup()


class ZipModeTest(Base):
    def build(self) -> dict[str, bytes]:
        files: dict[str, bytes] = {}
        for i in range(3):
            img, _ = frames.stars(H, W, fwhm=3.0 + 0.2 * i, seed=40 + i)
            files[f"lights/M57_{i}.fits"] = fits_bytes(img, {"EXPTIME": 120.0, "FILTER": "R", "IMAGETYP": "Light"})
        for i, (exp, cur) in enumerate(((60.0, 30.0), (120.0, 60.0), (120.0, 60.0))):
            d, _ = frames.dark(current=cur, seed=20 + i)
            files[f"darks/d_{int(exp)}_{i}.fits"] = fits_bytes(d, {"EXPTIME": exp})
        files["Bias/b1.fits"] = fits_bytes(frames.bias(read_noise=5.0, seed=8))
        files["Bias/b2.fits"] = fits_bytes(frames.bias(read_noise=7.0, seed=9))
        files["flats/R/f1.fits"] = fits_bytes(frames.flat(), {"FILTER": "R"})
        files["flats/R/f2.fits.fz"] = b""  # replaced below with a compressed one
        with tempfile.TemporaryDirectory() as tmp:
            files["flats/R/f2.fits.fz"] = frames.write_fits(Path(tmp) / "f.fz", frames.flat(seed=5), {"FILTER": "R"},
                                                            compressed=True).read_bytes()
        files["calib/unnamed_001.fits"] = fits_bytes(frames.bias(seed=10))  # statistics decide
        files["=HYPERLINK(evil).fits"] = fits_bytes(frames.bias(seed=11))
        files["notes.txt"] = b"seeing was good"
        files["tools/run.exe"] = b"MZ" * 100
        files["broken.fits"] = b"SIMPLE  = T" + b"\0" * 100
        return files

    def test_a_zip_is_analyzed_entry_by_entry(self):
        files = self.build()
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as z:
            for name, data in files.items():
                z.writestr(name, data)
            z.writestr("darks/", b"")
        s3 = FakeS3({"k": buf.getvalue()})
        reader = zipstream.S3RangeReader(s3, "b", "k", chunk=256 * 1024)
        rows = list(analyze.analyze_zip(reader, reader.size, file_id="file-1", context=self.ctx))
        by = {r["entry"]: r for r in rows}
        self.assertEqual(set(by), set(files))
        for r in rows:
            schema.validate(r, "row")
            self.assertEqual(r["fileId"], "file-1")

        def kind(entry):
            r = by[entry]
            return r["status"], r["frameType"], r["typeMethod"]

        for i in range(3):
            self.assertEqual(kind(f"lights/M57_{i}.fits"), ("analyzed", "science", "name"))
        self.assertEqual(kind("darks/d_60_0.fits"), ("analyzed", "dark", "name"))
        self.assertEqual(kind("Bias/b1.fits"), ("analyzed", "bias", "name"))
        self.assertEqual(kind("flats/R/f2.fits.fz"), ("analyzed", "flat", "name"))
        self.assertEqual(kind("calib/unnamed_001.fits"), ("analyzed", "bias", "statistics"))
        self.assertEqual((by["notes.txt"]["status"], by["notes.txt"]["reason"]["code"]), ("skipped", "unsupported-format"))
        self.assertEqual(by["tools/run.exe"]["reason"]["code"], "executable")
        self.assertEqual(by["broken.fits"]["status"], "failed")

        sci = by["lights/M57_1.fits"]
        self.assertAlmostEqual(sci["science"]["fwhmPx"], 3.2, delta=0.1)
        self.assertEqual(sci["science"]["solve"]["status"], "solved")
        self.assertTrue(sci["science"]["solve"]["targetInField"])
        # FWHM in arcseconds from the solution's scale, not the train's 1.52″.
        self.assertAlmostEqual(sci["science"]["fwhmArcsec"], sci["science"]["fwhmPx"] * FIELD.scale, places=6)
        self.assertEqual(sci["group"], "lights")
        self.assertEqual(sci["name"], "M57_1.fits")
        self.assertEqual(sci["headerHints"]["exposureSeconds"], 120.0)
        self.assertRegex(sci["sha256"], "^[0-9a-f]{64}$")
        self.assertEqual(sci["flags"], [])
        self.assertEqual(sum(r["status"] == "analyzed" for r in rows), 12, [(r["entry"], r["reason"]) for r in rows if r["status"] != "analyzed"])

        s = summary.summarize(rows)
        self.assertEqual((s["rows"], s["analyzed"], s["failed"], s["skipped"]), (15, 12, 1, 2))
        self.assertEqual(s["byType"], {"science": 3, "bias": 4, "dark": 3, "flat": 2, "dark-flat": 0, "other": 0,
                                       "unknown": 3})
        (g,) = s["groups"]
        self.assertEqual((g["target"], g["filter"], g["frames"]), ("lights", "R", 3))
        self.assertEqual(g["integrationSecondsFromHeader"], 360.0)
        self.assertAlmostEqual(g["medianFwhmPx"], 3.2, delta=0.1)
        self.assertEqual(g["solvedFraction"], 1.0)
        cal = s["calibration"]
        self.assertEqual(cal["darkExposuresSecondsFromHeader"], [60.0, 120.0])
        self.assertEqual(cal["flatFilters"], ["R"])
        self.assertAlmostEqual(cal["darkSignal"]["slopeAduPerSecond"], 0.5, delta=0.02)
        self.assertAlmostEqual(cal["darkSignal"]["interceptAdu"], 500.0, delta=1.5)
        self.assertEqual(cal["darkSignal"]["frames"], 3)
        self.assertIsNotNone(cal["medianReadNoiseAdu"])

        # Writers: JSON valid against the schema; CSV with the shared columns and formula-safe names.
        jpath, cpath = writers.write(self.dir, rows, s)
        doc = json.loads(jpath.read_text())
        schema.validate(doc)
        self.assertEqual(doc["summary"], s)
        self.assertEqual(len(doc["rows"]), 15)
        table = list(csv.reader(io.StringIO(cpath.read_text())))
        self.assertEqual(table[0], schema.csv_columns())
        self.assertEqual(len(table), 16)
        names = [row[table[0].index("name")] for row in table[1:]]
        self.assertIn("'=HYPERLINK(evil).fits", names)
        col = table[0].index("science.fwhmPx")
        light = next(row for row in table[1:] if row[table[0].index("entry")] == "lights/M57_1.fits")
        self.assertAlmostEqual(float(light[col]), sci["science"]["fwhmPx"])
        self.assertEqual(light[table[0].index("science.solve.targetInField")], "true")

    def test_an_archive_over_the_limits_gives_one_row(self):
        blob = io.BytesIO()
        with zipfile.ZipFile(blob, "w", compression=zipfile.ZIP_DEFLATED) as z:
            z.writestr("bomb.fits", b"\0" * 5_000_000)
        rows = list(analyze.analyze_zip(io.BytesIO(blob.getvalue()), len(blob.getvalue()), file_id="f",
                                        context=self.ctx))
        self.assertEqual([(r["status"], r["reason"]["code"]) for r in rows], [("skipped", "zip-limit")])


class FramesModeTest(Base):
    def file(self, name: str, data: np.ndarray, header: dict | None = None) -> Path:
        return frames.write_fits(self.dir / name, data, header)

    def test_category_decides_and_summary_groups_by_target_and_filter(self):
        rows = []
        for i, (group, filt) in enumerate((("M 57/R", None), ("M 57/R", None), ("M 57/G", "G"), ("NGC 7000", "Ha"))):
            img, _ = frames.stars(H, W, seed=60 + i)
            p = self.file(f"s{i}.fits", img, {"EXPTIME": 60.0, **({"FILTER": filt} if filt else {})})
            rows += analyze.analyze_file(p, file_id=f"f{i}", name=p.name, context=self.ctx, group=group,
                                         category="science")
        p = self.file("lights_named.fits", frames.bias())
        (dark,) = analyze.analyze_file(p, file_id="d", name=p.name, context=self.ctx, category="dark")
        self.assertEqual((dark["frameType"], dark["typeMethod"]), ("dark", "category"))
        self.assertIsNotNone(dark["dark"])
        self.assertIsNone(dark["science"])
        s = summary.summarize(rows + [dark])
        self.assertEqual([(g["target"], g["filter"], g["frames"]) for g in s["groups"]],
                         [("M 57", "G", 1), ("M 57", "R", 2), ("NGC 7000", "Ha", 1)])
        self.assertEqual(s["groups"][1]["integrationSecondsFromHeader"], 120.0)
        with self.assertRaises(ValueError):
            analyze.analyze_file(p, file_id="x", name="x.fits", context=self.ctx, category="nonsense")

    def test_imagetyp_disagreeing_with_the_category_is_flagged(self):
        p = self.file("b.fits", frames.bias(), {"IMAGETYP": "Flat Field"})
        (r,) = analyze.analyze_file(p, file_id="f", name="b.fits", context=self.ctx, category="bias")
        self.assertEqual(r["frameType"], "bias")
        self.assertEqual(r["flags"], ["image-type-mismatch"])
        self.assertEqual(r["headerHints"]["imageType"], "Flat Field")

    def test_header_wcs_is_a_hint_and_is_checked_against_the_solution(self):
        img, _ = frames.stars(H, W, seed=70)
        wcs = {"CTYPE1": "RA---TAN", "CTYPE2": "DEC--TAN", "CRPIX1": (W + 1) / 2, "CRPIX2": (H + 1) / 2,
               "CRVAL1": FIELD.ra + 2.0, "CRVAL2": FIELD.dec, "CDELT1": -FIELD.scale / 3600, "CDELT2": FIELD.scale / 3600}
        p = self.file("w.fits", img, wcs)
        ctx = analyze.Context(target=None, scale_arcsec=1.5, solver=self.ctx.solver, scratch=self.dir)
        (r,) = analyze.analyze_file(p, file_id="f", name="w.fits", context=ctx, category="science")
        solve = r["science"]["solve"]
        self.assertEqual(solve["hintSource"], "header-wcs")
        self.assertAlmostEqual(float(self.stub.arg("-ra")) * 15, FIELD.ra + 2.0, places=4)  # the hint
        self.assertAlmostEqual(solve["raDeg"], FIELD.ra, places=6)  # the result: from the solver, not the header
        self.assertIsNone(solve["targetInField"])
        self.assertEqual(r["flags"], ["header-wcs-mismatch"])
        self.assertTrue(r["headerHints"]["wcs"])

    def test_no_solver_and_no_hints(self):
        img, _ = frames.stars(H, W, seed=71)
        p = self.file("n.fits", img)
        for ctx, code in ((analyze.Context(target=(1.0, 2.0), scale_arcsec=1.0, solver=None), "solver-missing"),
                          (analyze.Context(target=None, scale_arcsec=1.0), "no-hints"),
                          (analyze.Context(target=(1.0, 2.0), scale_arcsec=None), "no-scale")):
            with self.subTest(code):
                (r,) = analyze.analyze_file(p, file_id="f", name="n.fits", context=ctx, category="science")
                self.assertEqual(r["science"]["solve"]["reason"]["code"], code)
                self.assertIsNotNone(r["science"]["fwhmPx"])  # science statistics regardless (design §3)
        (r,) = analyze.analyze_file(p, file_id="f", name="n.fits",
                                    context=analyze.Context(target=None, scale_arcsec=2.0, solver=None),
                                    category="science")
        self.assertAlmostEqual(r["science"]["fwhmArcsec"], r["science"]["fwhmPx"] * 2.0)  # the train's scale

    def test_an_unexpected_error_is_a_row_and_the_run_goes_on(self):
        p = self.file("b.fits", frames.bias())
        with mock.patch.object(stats, "image_stats", side_effect=RuntimeError("boom")):
            (r,) = analyze.analyze_file(p, file_id="f", name="b.fits", context=self.ctx, category="bias")
        self.assertEqual((r["status"], r["reason"]["code"]), ("failed", "internal-error"))
        self.assertNotIn("boom", r["reason"]["message"])
        (r,) = analyze.analyze_file(p, file_id="f", name="b.fits", context=self.ctx, category="bias")
        self.assertEqual(r["status"], "analyzed")


class HeaderNeverMeasuredTest(Base):
    """Decision 1: the same pixels under two different headers give identical measurements; the header's numbers
    and words appear only under headerHints (and in the hint the solver was given)."""

    HEADERS = (
        {"EXPTIME": 123.25, "FILTER": "Halpha", "IMAGETYP": "Flat Field", "DATE-OBS": "2026-01-02T03:04:05",
         "FWHM": 9.875, "HFR": 4.375, "MEDIAN": 4242.5, "SATURATE": 1234.0, "DATAMIN": 17.0, "DATAMAX": 999.0,
         "STARS": 777, "ECCENTR": 0.625, "SNR": 31.5, "CTYPE1": "RA---TAN", "CTYPE2": "DEC--TAN",
         "CRPIX1": 1.0, "CRPIX2": 1.0, "CRVAL1": 11.125, "CRVAL2": -22.375, "CDELT1": -0.0013, "CDELT2": 0.0013,
         "XPIXSZ": 3.76, "GAIN": 139.0, "CCD-TEMP": -10.5, "PLTSOLVD": True,
         "ROWORDER": "BOTTOM-UP", "XBAYROFF": 1},
        {"EXPTIME": 5.5, "FILTER": "L", "IMAGETYP": "Bias Frame", "DATE-OBS": "2025-12-31T23:59:59", "FWHM": 1.5,
         "MEDIAN": 12.0, "STARS": 3},
    )

    def rows_for(self, data: np.ndarray, category: str | None, header: dict, name: str) -> dict:
        p = frames.write_fits(self.dir / name, data, header)
        (r,) = analyze.analyze_file(p, file_id="f", name=name, context=self.ctx, category=category)
        self.assertEqual(r["status"], "analyzed", r)
        return r

    def test_measurements_do_not_depend_on_the_header(self):
        img, _ = frames.stars(H, W, seed=80)
        dark, _ = frames.dark()
        cases = [(img, "science"), (img, None), (frames.bias(), "bias"), (dark, "dark"), (frames.flat(), "flat"),
                 (frames.flat(), None)]
        for data, category in cases:
            with self.subTest(category=category):
                a = self.rows_for(data, category, self.HEADERS[0], "a.fits")
                b = self.rows_for(data, category, self.HEADERS[1], "b.fits")
                bare = self.rows_for(data, category, {}, "c.fits")
                for section in MEASURED:
                    self.assertEqual(a[section], b[section], section)
                    self.assertEqual(a[section], bare[section], section)
                header_numbers = {float(v) for v in self.HEADERS[0].values()
                                  if isinstance(v, (int, float)) and not isinstance(v, bool)}
                for section in MEASURED:
                    for n in numbers(a[section]):
                        self.assertNotIn(n, header_numbers, f"{section} holds a header value {n}")
                    for s in strings(a[section]):
                        self.assertNotIn(s, [str(v) for v in self.HEADERS[0].values()], section)
                # The hints are there, beside the measurements.
                self.assertEqual(a["headerHints"]["exposureSeconds"], 123.25)
                self.assertEqual(a["headerHints"]["filter"], "Halpha")
                self.assertEqual(a["headerHints"]["dateObs"], "2026-01-02T03:04:05")
                self.assertEqual(a["headerHints"]["sensorTemperatureC"], -10.5)
                self.assertEqual(bare["headerHints"], {"dateObs": None, "exposureSeconds": None, "filter": None,
                                                       "imageType": None, "wcs": False, "sensorTemperatureC": None,
                                                       "binning": None})
                # Without a category, IMAGETYP can't override what the pixels say.
                if category is None:
                    self.assertEqual(a["frameType"], b["frameType"])
                    self.assertNotEqual(a["typeMethod"], "header-hint")

    def test_summary_measured_fields_ignore_the_header(self):
        img, _ = frames.stars(H, W, seed=81)
        a = self.rows_for(img, "science", self.HEADERS[0], "a.fits")
        b = self.rows_for(img, "science", self.HEADERS[1], "b.fits")
        sa, sb = summary.summarize([a]), summary.summarize([b])
        for key in ("medianFwhmPx", "medianFwhmArcsec", "medianHfrPx", "medianSnr", "solvedFraction", "frames"):
            self.assertEqual(sa["groups"][0][key], sb["groups"][0][key], key)
        # Integration is the one header-derived total, and is named so.
        self.assertEqual(sa["groups"][0]["integrationSecondsFromHeader"], 123.25)

    def test_header_text_is_cleaned_and_bounded(self):
        img = frames.bias()
        r = self.rows_for(img, "bias", {"FILTER": "R" * 60, "IMAGETYP": "  bias  "}, "t.fits")
        self.assertEqual(r["headerHints"]["filter"], "R" * 40)
        self.assertEqual(r["headerHints"]["imageType"], "bias")


class SchemaTest(unittest.TestCase):
    def row(self) -> dict:
        return analyze.base_row("f", "a.fits")

    def test_a_base_row_is_valid_and_mistakes_are_caught(self):
        schema.validate(self.row(), "row")
        bad = [
            dict(self.row(), extra=1),
            {k: v for k, v in self.row().items() if k != "flags"},
            dict(self.row(), status="done"),
            dict(self.row(), frameType="light"),
            dict(self.row(), schemaVersion=1),
            dict(self.row(), index=-1),
            dict(self.row(), format="png"),
            dict(self.row(), color={"layout": "cfa", "pattern": "RGGX", "method": "statistics",
                                    "measuredOn": "superpixel"}),
            dict(self.row(), stack={"kind": "master", "method": "guess", "framesFromHeader": None}),
            dict(self.row(), video={"frames": 1}),
            dict(self.row(), fileId=""),
            dict(self.row(), sha256="xyz"),
            dict(self.row(), flags=["nope"]),
            dict(self.row(), reason={"code": "unreadable"}),
            dict(self.row(), image={"width": 1}),
            dict(self.row(), bias={"readNoiseAdu": math.nan, "noiseAdu": 1.0, "rowPatternAdu": 0.0,
                                   "columnPatternAdu": 0.0}),
            dict(self.row(), bias={"readNoiseAdu": True, "noiseAdu": 1.0, "rowPatternAdu": 0.0,
                                   "columnPatternAdu": 0.0}),
        ]
        for row in bad:
            with self.subTest(row=row), self.assertRaises(schema.SchemaError):
                schema.validate(row, "row")

    def test_version_and_columns_come_from_the_shared_schema(self):
        self.assertEqual(schema.schema_version(), 3)
        self.assertIn("science.fwhmPx", schema.csv_columns())
        self.assertEqual(analyze.base_row("f", "x")["schemaVersion"], schema.schema_version())

    def test_writers_reject_non_finite_numbers(self):
        r = dict(analyze.base_row("f", "x"), status="analyzed")
        s = summary.summarize([r])
        writers.to_json([r], s)
        with self.assertRaises(schema.SchemaError):
            writers.to_json([dict(r, bias={"readNoiseAdu": float("inf")})], s)


if __name__ == "__main__":
    unittest.main()
