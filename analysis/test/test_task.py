# SPDX-License-Identifier: Apache-2.0
"""The analyze task (frame_analysis.task; T-082): rows written per unit and marked final, resuming after an
interruption without reading finished files again, the response's status and summary, per-file failures as rows,
SIGTERM between units, hints from the request and the train, and DynamoStore's requests to ResponsesTable. No AWS:
the store, S3 and DynamoDB clients are fakes."""
from __future__ import annotations

import io
import json
import re
import sys
import tempfile
import unittest
import zipfile
from unittest import mock
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import quality, schema, task  # noqa: E402
import test_quality  # noqa: E402
from synth import frames  # noqa: E402

H, W = 256, 384
REQ, KEY = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"


def fits_bytes(data, header=None) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        return frames.write_fits(Path(tmp) / "f.fits", data, header).read_bytes()


class FakeS3:
    """get_object (whole or ranged) over in-memory objects; FAIL: keys whose reads raise."""

    def __init__(self, objects: dict[str, bytes], fail: set[str] | None = None):
        self.objects, self.fail = objects, fail or set()
        self.reads: list[str] = []

    def head_object(self, *, Bucket: str, Key: str) -> dict:
        return {"ContentLength": len(self.objects[Key])}

    def get_object(self, *, Bucket: str, Key: str, Range: str | None = None) -> dict:
        self.reads.append(Key)
        if Key in self.fail:
            raise ConnectionError("read failed for " + Key)
        data = self.objects[Key]
        if Range:
            a, b = map(int, re.fullmatch(r"bytes=(\d+)-(\d+)", Range).groups())
            data = data[a:b + 1]
        return {"Body": io.BytesIO(data)}


class FakeStore:
    def __init__(self, response: dict[str, Any] | None, files: list[dict[str, Any]],
                 rows: dict[tuple[str, int], list[dict]] | None = None):
        self.item = response
        self._files = files
        self.units: dict[tuple[str, int], list[dict]] = dict(rows or {})
        self.progress_calls: list[tuple[int, int, int]] = []
        self.finished: dict[str, Any] | None = None
        self.allow_progress = True

    def response(self):
        return self.item

    def files(self):
        return self._files

    def done_units(self):
        return set(self.units)

    def rows(self):
        return [r for k in sorted(self.units) for r in self.units[k]]

    def replace_rows(self, rows):
        it = iter(rows)
        for k in sorted(self.units):
            self.units[k] = [next(it) for _ in self.units[k]]

    def begin(self):
        if self.item["status"] not in ("submitted", "analyzing"):
            return False
        self.item["status"] = "analyzing"
        return True

    def put_rows(self, file_id, unit, rows):
        self.units[(file_id, unit)] = rows

    def progress(self, files, files_done, rows):
        self.progress_calls.append((files, files_done, rows))
        return self.allow_progress

    def finish(self, result, files, rows):
        if self.item["status"] != "analyzing":
            return False
        self.item.update(status="analyzed", summary=result)
        self.finished = result
        return True


def response(status="submitted", **extra) -> dict[str, Any]:
    return {"status": status, "trainSummary": {"imageScaleArcsecPerPx": 1.5},
            "analysisTargets": [{"name": "M 57", "raDeg": 283.396, "decDeg": 33.029}], **extra}


def file_item(fid, category, name, data: bytes, group="", master=False) -> dict[str, Any]:
    return {"id": fid, "category": category, "group": group, "name": name, "bytes": len(data),
            "s3Key": f"responses/{REQ}/{KEY}/{category}/{group or '_'}/{fid}-{name}", **({"master": True} if master else {})}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.scratch = Path(self.tmp.name)
        self.events: list[dict] = []
        self.sleeps: list[float] = []

    def tearDown(self):
        self.tmp.cleanup()

    def run_task(self, store, s3, stopping=lambda: False) -> int:
        run = task.Run(store=store, s3=s3, bucket="bucket", scratch=self.scratch, solver=None, stopping=stopping,
                       log=self.events.append, sleep=self.sleeps.append)
        return run.analyze()

    def logged(self) -> str:
        return json.dumps(self.events)


class FramesMode(Base):
    def setUp(self):
        super().setUp()
        img, _ = frames.stars(H, W, seed=3)
        self.sci = fits_bytes(img, {"EXPTIME": 30.0})
        self.bias = fits_bytes(frames.bias(H, W))
        self.files = [file_item("a1", "science", "secret_light.fits", self.sci, group="M 57/R"),
                      file_item("b2", "bias", "secret_bias.fits", self.bias, master=True)]
        self.s3 = FakeS3({f["s3Key"]: d for f, d in zip(self.files, (self.sci, self.bias))})

    def test_rows_status_summary_and_progress(self):
        store = FakeStore(response(), self.files)
        self.assertEqual(self.run_task(store, self.s3), 0)
        self.assertEqual(set(store.units), {("a1", 0), ("b2", 0)})
        sci, = store.units[("a1", 0)]
        bias, = store.units[("b2", 0)]
        self.assertEqual((sci["frameType"], sci["group"], sci["status"]), ("science", "M 57/R", "analyzed"))
        self.assertEqual(sci["science"]["solve"]["reason"]["code"], "solver-missing")
        self.assertAlmostEqual(sci["science"]["fwhmArcsec"], sci["science"]["fwhmPx"] * 1.5)  # the train's scale
        self.assertEqual(len(sci["sha256"]), 64)
        self.assertEqual((bias["frameType"], bias["stack"]["kind"]), ("bias", "master"))
        self.assertEqual(store.item["status"], "analyzed")
        self.assertEqual(store.finished["rows"], 2)
        schema.validate(store.finished, "summary")
        self.assertEqual(store.progress_calls[-1], (2, 2, 2))
        self.assertEqual(self.events[-1]["outcome"], "analyzed")
        self.assertNotIn("secret", self.logged())
        self.assertEqual(list(self.scratch.iterdir()), [])  # every download deleted

    def test_a_retry_skips_finished_files_and_summarizes_everything(self):
        earlier = {("a1", 0): [dict(task.analyze.base_row("a1", "secret_light.fits"), frameType="other",
                                    status="skipped", reason={"code": "unsupported-format", "message": "x"})]}
        store = FakeStore(response("analyzing"), self.files, earlier)
        self.assertEqual(self.run_task(store, self.s3), 0)
        self.assertEqual(self.s3.reads, [self.files[1]["s3Key"]])  # a1 not read again
        self.assertEqual(store.finished["rows"], 2)
        self.assertEqual(store.finished["skipped"], 1)

    def test_nothing_to_do_unless_submitted_or_analyzing(self):
        for status in ("removed", "analyzed", "archived", "licensed", "analysis-failed"):
            with self.subTest(status):
                store = FakeStore(response(status), self.files)
                self.assertEqual(self.run_task(store, self.s3), 0)
                self.assertEqual((store.units, store.item["status"], self.s3.reads), ({}, status, []))
        store = FakeStore(None, self.files)
        self.assertEqual(self.run_task(store, self.s3), 0)

    def test_a_status_change_meanwhile_stops_the_run(self):
        store = FakeStore(response(), self.files)
        store.allow_progress = False  # e.g. moderation removed the response
        self.assertEqual(self.run_task(store, self.s3), 0)
        self.assertEqual(len(store.units), 1)
        self.assertIsNone(store.finished)

    def test_an_unreadable_file_is_a_row_after_retries_and_the_run_goes_on(self):
        self.s3.fail = {self.files[0]["s3Key"]}
        store = FakeStore(response(), self.files)
        self.assertEqual(self.run_task(store, self.s3), 0)
        row, = store.units[("a1", 0)]
        self.assertEqual((row["status"], row["reason"]["code"]), ("failed", "unreadable"))
        self.assertEqual(self.s3.reads.count(self.files[0]["s3Key"]), task.DOWNLOAD_ATTEMPTS)
        self.assertEqual(self.sleeps, [2.0, 4.0])
        self.assertEqual(store.item["status"], "analyzed")
        self.assertIn("ConnectionError", self.logged())
        self.assertNotIn("secret", self.logged())
        self.assertNotIn("responses/", self.logged())

    def test_a_file_over_40_gb_is_skipped_unread(self):
        big = dict(self.files[0], bytes=task.MAX_FILE_BYTES + 1)
        store = FakeStore(response(), [big])
        self.run_task(store, self.s3)
        row, = store.units[("a1", 0)]
        self.assertEqual((row["status"], row["reason"]["code"]), ("skipped", "too-large"))
        self.assertEqual(self.s3.reads, [])

    def test_sigterm_stops_between_units_and_a_retry_resumes(self):
        store = FakeStore(response(), self.files)
        self.assertEqual(self.run_task(store, self.s3, stopping=lambda: True), task.EXIT_INTERRUPTED)
        self.assertEqual(set(store.units), {("a1", 0)})
        self.assertIsNone(store.finished)
        self.assertEqual(store.item["status"], "analyzing")
        self.s3.reads.clear()
        self.assertEqual(self.run_task(store, self.s3), 0)
        self.assertEqual(self.s3.reads, [self.files[1]["s3Key"]])
        self.assertEqual(store.item["status"], "analyzed")

    def test_text_files_get_a_skipped_row(self):
        txt = file_item("c3", "other", "notes.txt", b"hello")
        self.s3.objects[txt["s3Key"]] = b"hello"
        store = FakeStore(response(), [txt])
        self.run_task(store, self.s3)
        row, = store.units[("c3", 0)]
        self.assertEqual((row["status"], row["reason"]["code"]), ("skipped", "unsupported-format"))


class Quality(Base):
    """The analyze path applies quality.apply before the summary (T-122)."""

    def setUp(self):
        super().setUp()
        self.files, objects = [], {}
        for i in range(4):
            data = fits_bytes(test_quality.light(i, trail=(i == 3)), {"EXPTIME": 30.0})
            f = file_item(f"f{i}", "science", f"light{i}.fits", data, group="M 57/R")
            self.files.append(f)
            objects[f["s3Key"]] = data
        self.s3 = FakeS3(objects)

    def flags(self, store):
        return {fid: store.units[(fid, 0)][0]["flags"] for fid, _ in sorted(store.units)}

    def test_rows_carry_quality_and_the_summary_counts_the_flags(self):
        store = FakeStore(response(), self.files)
        self.assertEqual(self.run_task(store, self.s3), 0)
        rows = [store.units[(f["id"], 0)][0] for f in self.files]
        self.assertTrue(all(r["quality"] is not None for r in rows))
        self.assertIn("trail", rows[3]["flags"])
        self.assertNotIn("trail", rows[0]["flags"])
        self.assertEqual(store.finished["flagged"]["trail"], 1)
        schema.validate(store.finished, "summary")

    def test_a_rerun_gives_the_same_rows_and_summary(self):
        store = FakeStore(response(), self.files)
        self.run_task(store, self.s3)
        first, summary_first = self.flags(store), dict(store.finished)
        store.item["status"] = "analyzing"
        self.run_task(store, self.s3)
        self.assertEqual(self.flags(store), first)
        self.assertEqual(store.finished["flagged"], summary_first["flagged"])


class ZipMode(Base):
    def setUp(self):
        super().setUp()
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("bias/b1.fits", fits_bytes(frames.bias(H, W)))
            z.writestr("tool.exe", b"MZ")
            z.writestr("darks/d1.fits", fits_bytes(frames.bias(H, W)))
        self.data = buf.getvalue()
        self.file = file_item("z9", "archive", "archive.zip", self.data)
        self.s3 = FakeS3({self.file["s3Key"]: self.data})

    def test_one_unit_per_entry(self):
        store = FakeStore(response(), [self.file])
        self.assertEqual(self.run_task(store, self.s3), 0)
        self.assertEqual(sorted(store.units), [("z9", 1), ("z9", 2), ("z9", 3)])
        self.assertEqual(store.units[("z9", 1)][0]["entry"], "bias/b1.fits")
        self.assertEqual(store.units[("z9", 2)][0]["reason"]["code"], "executable")
        self.assertEqual(store.finished["rows"], 3)
        self.assertEqual(store.progress_calls[-1], (1, 1, 3))

    def test_a_retry_skips_entries_already_written(self):
        store = FakeStore(response(), [self.file])
        self.run_task(store, self.s3, stopping=lambda: True)
        self.assertEqual(sorted(store.units), [("z9", 1)])
        first = store.units[("z9", 1)]
        self.run_task(store, self.s3)
        # Not written again by the unit loop (only rewritten with its flags), so the same row, now with quality.
        self.assertEqual(store.units[("z9", 1)], [dict(first[0], quality=quality.empty_quality())])
        self.assertEqual(sorted(store.units), [("z9", 1), ("z9", 2), ("z9", 3)])

    def test_a_zip_that_cannot_be_opened_is_unit_zero(self):
        self.s3.objects[self.file["s3Key"]] = b"not a zip" * 10
        store = FakeStore(response(), [dict(self.file, bytes=90)])
        self.run_task(store, self.s3)
        self.assertEqual(sorted(store.units), [("z9", 0)])
        self.assertEqual(store.units[("z9", 0)][0]["status"], "failed")


class Hints(unittest.TestCase):
    def test_target_for_a_group(self):
        targets = [{"name": "M 57", "raDeg": 1, "decDeg": 2}, {"name": "NGC_7000", "raDeg": 3, "decDeg": 4}]
        self.assertEqual(task.target_for("m57/R", targets), (1.0, 2.0))
        self.assertEqual(task.target_for("NGC 7000", targets), (3.0, 4.0))
        self.assertIsNone(task.target_for("M 31", targets))
        self.assertIsNone(task.target_for(None, targets))
        self.assertEqual(task.target_for("anything", targets[:1]), (1.0, 2.0))  # the only target
        self.assertIsNone(task.target_for("x", [{"name": "x"}]))

    def test_scale_of(self):
        self.assertEqual(task.scale_of({"trainSummary": {"imageScaleArcsecPerPx": 1.25}}), 1.25)
        for bad in ({}, {"trainSummary": "text"}, {"trainSummary": {"imageScaleArcsecPerPx": 0}},
                    {"trainSummary": {"imageScaleArcsecPerPx": "x"}}):
            self.assertIsNone(task.scale_of(bad))

    def test_keys(self):
        sk = task.row_sk(KEY, "f1", 12, 3)
        self.assertEqual(sk, f"ANALYSIS#{KEY}#f1#000012#0003")
        self.assertEqual(task.unit_of(sk), ("f1", 12))


class ConditionalFailed(Exception):
    response = {"Error": {"Code": "ConditionalCheckFailedException"}}


class FakeDynamo:
    def __init__(self, pages=None, fail_update=False):
        self.calls: list[tuple[str, dict]] = []
        self.pages = list(pages or [])
        self.fail_update = fail_update

    def query(self, **kw):
        self.calls.append(("query", kw))
        return self.pages.pop(0) if self.pages else {"Items": []}

    def put_item(self, **kw):
        self.calls.append(("put_item", kw))

    def update_item(self, **kw):
        self.calls.append(("update_item", kw))
        if self.fail_update:
            raise ConditionalFailed()


class Dynamo(unittest.TestCase):
    def store(self, client):
        return task.DynamoStore(client, "Responses", REQ, KEY, clock=lambda: "2026-12-10T00:00:00.000Z")

    def test_queries_stay_in_the_request_partition_and_page(self):
        sk1, sk2 = task.row_sk(KEY, "f", 0, 0), task.row_sk(KEY, "g", 1, 0)
        client = FakeDynamo([{"Items": [{"sk": {"S": sk1}, "final": {"BOOL": True}}], "LastEvaluatedKey": {"x": 1}},
                             {"Items": [{"sk": {"S": sk2}, "final": {"BOOL": False}}]}])
        self.assertEqual(self.store(client).done_units(), {("f", 0)})
        first, second = (kw for _, kw in client.calls)
        self.assertEqual(first["ExpressionAttributeValues"], {":pk": {"S": f"REQ#{REQ}"}, ":p": {"S": f"ANALYSIS#{KEY}#"}})
        self.assertTrue(first["ConsistentRead"])
        self.assertEqual(second["ExclusiveStartKey"], {"x": 1})

    def test_response_and_files(self):
        client = FakeDynamo([{"Items": [{"status": {"S": "submitted"}, "bytes": {"N": "5"}}]},
                             {"Items": [{"id": {"S": "f"}, "bytes": {"N": "7"}}]}])
        s = self.store(client)
        self.assertEqual(s.response()["status"], "submitted")
        self.assertEqual(int(s.files()[0]["bytes"]), 7)
        self.assertEqual(client.calls[0][1]["ExpressionAttributeValues"][":sk"], {"S": f"RESP#{KEY}"})
        self.assertEqual(client.calls[1][1]["ExpressionAttributeValues"][":p"], {"S": f"FILE#{KEY}#"})

    def test_rows_are_json_with_the_last_marked_final(self):
        client = FakeDynamo()
        rows = [dict(task.analyze.base_row("f", "a.fits"), frameType="bias"), task.analyze.base_row("f", "a.fits")]
        self.store(client).put_rows("f", 2, rows)
        items = [kw["Item"] for op, kw in client.calls]
        self.assertEqual([i["sk"]["S"] for i in items], [task.row_sk(KEY, "f", 2, 0), task.row_sk(KEY, "f", 2, 1)])
        self.assertEqual([i["final"]["BOOL"] for i in items], [False, True])
        self.assertEqual(items[0]["pk"], {"S": f"REQ#{REQ}"})
        self.assertEqual(items[0]["frameType"], {"S": "bias"})
        self.assertNotIn("frameType", items[1])
        self.assertEqual(json.loads(items[0]["row"]["S"]), rows[0])

    def test_replace_rows_rewrites_only_changed_rows_in_the_partition(self):
        rows = [dict(task.analyze.base_row("f", "a.fits")), dict(task.analyze.base_row("f", "b.fits"))]
        text = [json.dumps(r, ensure_ascii=False, allow_nan=False, separators=(",", ":")) for r in rows]
        sks = [task.row_sk(KEY, "f", 0, n) for n in range(2)]
        client = FakeDynamo(pages=[{"Items": [{"sk": {"S": sks[0]}, "row": {"S": text[0]}},
                                              {"sk": {"S": sks[1]}, "row": {"S": text[1]}}]}])
        changed = [rows[0], dict(rows[1], flags=["trail"])]
        self.store(client).replace_rows(changed)
        updates = [kw for op, kw in client.calls if op == "update_item"]
        self.assertEqual(len(updates), 1)
        self.assertEqual(updates[0]["Key"], {"pk": {"S": f"REQ#{REQ}"}, "sk": {"S": sks[1]}})
        self.assertEqual(json.loads(updates[0]["ExpressionAttributeValues"][":r"]["S"]), changed[1])
        with self.assertRaises(ValueError):
            self.store(FakeDynamo()).replace_rows(changed)

    def test_status_updates_are_conditional(self):
        client = FakeDynamo()
        s = self.store(client)
        self.assertTrue(s.begin())
        self.assertTrue(s.progress(3, 1, 4))
        self.assertTrue(s.finish({"rows": 4}, 3, 4))
        (_, begin), (_, progress), (_, finish) = client.calls
        self.assertEqual(begin["Key"], {"pk": {"S": f"REQ#{REQ}"}, "sk": {"S": f"RESP#{KEY}"}})
        self.assertEqual(begin["ConditionExpression"], "#s IN (:submitted, :analyzing)")
        self.assertEqual(progress["ConditionExpression"], "#s = :analyzing")
        self.assertEqual(finish["ConditionExpression"], "#s = :analyzing")
        self.assertEqual(finish["ExpressionAttributeValues"][":analyzed"], {"S": "analyzed"})
        self.assertEqual(json.loads(finish["ExpressionAttributeValues"][":sum"]["S"]), {"rows": 4})
        failing = self.store(FakeDynamo(fail_update=True))
        self.assertFalse(failing.begin())
        self.assertFalse(failing.finish({}, 0, 0))

    def test_other_errors_propagate(self):
        class Boom(FakeDynamo):
            def update_item(self, **kw):
                raise RuntimeError("throttled")
        with self.assertRaises(RuntimeError):
            self.store(Boom()).begin()


class Main(unittest.TestCase):
    def test_analyze_and_archive_need_their_environment(self):
        # The archive is no longer a placeholder (T-083; analysis/test/test_archive.py): both commands need ids.
        for command in ("analyze", "archive"):
            with mock.patch.dict("os.environ", {"REQUEST_ID": "../x", "RESPONSE_ID": KEY}, clear=True):
                with self.assertRaises(SystemExit):
                    task.main([command])
            with mock.patch.dict("os.environ", {"REQUEST_ID": REQ, "RESPONSE_ID": KEY}, clear=True):
                with self.assertRaises(SystemExit):
                    task.main([command])

    def test_check(self):
        self.assertEqual(task.main(["check"]), 0)


if __name__ == "__main__":
    unittest.main()
