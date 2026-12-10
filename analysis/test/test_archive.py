# SPDX-License-Identifier: Apache-2.0
"""The archive task (frame_analysis.archive; T-083, docs/design/frame-analysis.md §4): the tar's layout and
manifest offsets read back with Python's tarfile, part boundaries and per-part checksums of the multipart upload,
failures and interruptions that abort the upload and leave the originals, the zip copy paths, the status checks,
the retried task, and DynamoStore's two archive writes. No AWS: S3 and the store are fakes."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import re
import sys
import tarfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from frame_analysis import analyze, archive, photometry_writers, task  # noqa: E402

REQ, KEY = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
PREFIX = f"responses/{REQ}/{KEY}/"
LICENSE = {"version": "2026-12-09", "acceptedAt": "2026-12-09T10:00:00.000Z",
           "grantees": {"researcherName": "Dr Example", "institution": "Example Institute"}}


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class FakeS3:
    """Objects in memory with their storage class; multipart uploads (with checksums checked as S3 does), part
    copies, CopyObject, ranged GETs; FAIL_READ: keys whose GET raises; FAIL_PART: part numbers whose upload raises;
    DROP: keys whose first body read raises once (a dropped connection)."""

    def __init__(self, objects: dict[str, bytes] | None = None):
        self.objects: dict[str, bytes] = dict(objects or {})
        self.classes: dict[str, str] = {}
        self.uploads: dict[str, dict[str, Any]] = {}
        self.calls: list[tuple[str, dict]] = []
        self.fail_read: set[str] = set()
        self.fail_part: set[int] = set()
        self.drop: set[str] = set()
        self.aborted: list[str] = []
        self.completed: list[dict[str, Any]] = []

    def _call(self, name: str, kw: dict) -> None:
        self.calls.append((name, {k: v for k, v in kw.items() if k != "Body"}))

    def names(self) -> list[str]:
        return [c for c, _ in self.calls]

    def get_object(self, *, Bucket: str, Key: str, Range: str | None = None) -> dict:
        self._call("get_object", {"Key": Key, "Range": Range})
        if Key in self.fail_read:
            raise ConnectionError("read failed")
        data = self.objects[Key]
        if Range:
            start = int(re.fullmatch(r"bytes=(\d+)-", Range).group(1))
            data = data[start:]
        body = io.BytesIO(data)
        if Key in self.drop:
            self.drop.discard(Key)
            half = len(data) // 2
            reads = {"n": 0}

            class Dropping:
                def read(self, n=-1):
                    reads["n"] += 1
                    if body.tell() >= half:
                        raise ConnectionResetError("dropped")
                    return body.read(min(n, half - body.tell()))
            return {"Body": Dropping(), "ContentLength": len(data)}
        return {"Body": body, "ContentLength": len(data)}

    def head_object(self, *, Bucket: str, Key: str) -> dict:
        self._call("head_object", {"Key": Key})
        out = {"ContentLength": len(self.objects[Key])}
        if Key in self.classes:
            out["StorageClass"] = self.classes[Key]
        return out

    def put_object(self, **kw) -> dict:
        self._call("put_object", kw)
        body = kw["Body"]
        assert base64.b64encode(hashlib.sha256(body).digest()).decode() == kw["ChecksumSHA256"]
        self.objects[kw["Key"]] = body
        return {}

    def delete_object(self, *, Bucket: str, Key: str) -> dict:
        self._call("delete_object", {"Key": Key})
        self.objects.pop(Key, None)
        return {}

    def create_multipart_upload(self, **kw) -> dict:
        self._call("create_multipart_upload", kw)
        upload_id = f"u{len(self.uploads) + 1}"
        self.uploads[upload_id] = {"key": kw["Key"], "class": kw.get("StorageClass"), "parts": {}, "kw": kw}
        return {"UploadId": upload_id}

    def upload_part(self, **kw) -> dict:
        self._call("upload_part", kw)
        if kw["PartNumber"] in self.fail_part:
            raise ConnectionError("part failed")
        body = kw["Body"]
        if base64.b64encode(hashlib.sha256(body).digest()).decode() != kw["ChecksumSHA256"]:
            raise ValueError("BadDigest")
        assert kw["ContentLength"] == len(body)
        self.uploads[kw["UploadId"]]["parts"][kw["PartNumber"]] = body
        return {"ETag": f'"{sha(body)[:8]}"'}

    def upload_part_copy(self, **kw) -> dict:
        self._call("upload_part_copy", kw)
        a, b = map(int, re.fullmatch(r"bytes=(\d+)-(\d+)", kw["CopySourceRange"]).groups())
        body = self.objects[kw["CopySource"]["Key"]][a:b + 1]
        self.uploads[kw["UploadId"]]["parts"][kw["PartNumber"]] = body
        return {"CopyPartResult": {"ETag": f'"{sha(body)[:8]}"',
                                   "ChecksumSHA256": base64.b64encode(hashlib.sha256(body).digest()).decode()}}

    def complete_multipart_upload(self, **kw) -> dict:
        self._call("complete_multipart_upload", kw)
        upload = self.uploads.pop(kw["UploadId"])
        numbers = [p["PartNumber"] for p in kw["MultipartUpload"]["Parts"]]
        assert numbers == list(range(1, len(numbers) + 1)) and set(numbers) == set(upload["parts"])
        self.objects[upload["key"]] = b"".join(upload["parts"][n] for n in numbers)
        self.classes[upload["key"]] = upload["class"]
        self.completed.append({"key": upload["key"], "parts": [upload["parts"][n] for n in numbers],
                               "listed": kw["MultipartUpload"]["Parts"]})
        return {}

    def abort_multipart_upload(self, **kw) -> dict:
        self._call("abort_multipart_upload", kw)
        self.uploads.pop(kw["UploadId"], None)
        self.aborted.append(kw["Key"])
        return {}

    def copy_object(self, **kw) -> dict:
        self._call("copy_object", kw)
        self.objects[kw["Key"]] = self.objects[kw["CopySource"]["Key"]]
        self.classes[kw["Key"]] = kw["StorageClass"]
        return {}


class FakeStore:
    def __init__(self, response: dict[str, Any] | None, files: list[dict[str, Any]], rows: list[dict] | None = None):
        self.item, self._files, self._rows = response, files, rows or []
        self.pointers: dict[str, dict] = {}
        self.phot: list[dict] = []

    def response(self):
        return self.item

    def files(self):
        return self._files

    def rows(self):
        return self._rows

    def photometry_rows(self, run):
        return [r for r in self.phot if r.get("run", run) == run]

    def archive_file(self, file_id, pointer):
        self.pointers[file_id] = pointer

    def archived(self, info):
        if self.item["status"] not in ("analyzed", "analysis-failed"):
            return False
        self.item.update(status="archived", archive=info)
        return True


def file_item(fid: str, category: str, name: str, data: bytes, group: str = "") -> dict[str, Any]:
    return {"id": fid, "category": category, "group": group, "name": name, "bytes": len(data),
            "uploadedAt": "2026-12-09T22:00:00.000Z", "s3Key": f"{PREFIX}{category}/{group or '_'}/{fid}-{name}"}


def response(status="analyzed", mode="frames", **extra) -> dict[str, Any]:
    return {"status": status, "mode": mode, "license": LICENSE, **extra}


def failed_row(fid: str, name: str) -> dict[str, Any]:
    return analyze.not_analyzed(analyze.base_row(fid, name), "unreadable", "The file could not be read from storage.")


class Base(unittest.TestCase):
    def setUp(self):
        self.events: list[dict] = []
        self.stop = {"requested": False}

    def archiver(self, store, s3, **kw) -> archive.Archiver:
        return archive.Archiver(store=store, s3=s3, bucket="bucket", request_id=REQ, key=KEY,
                                clock=lambda: "2026-12-10T08:00:00.000Z", stopping=lambda: self.stop["requested"],
                                log=self.events.append, sleep=lambda s: None, **kw)

    def logged(self) -> str:
        return json.dumps(self.events)


class Tar(Base):
    def setUp(self):
        super().setUp()
        self.data = {
            "a1": bytes(range(256)) * 41 + b"x",  # not a multiple of 512: padding before the next member
            "b2": b"B" * 3000,
            "c3": "Résumé ünïcode".encode() * 7,
        }
        self.files = [
            file_item("b2", "bias", "secret_bias.fits", self.data["b2"]),
            file_item("a1", "science", "secret_light.fits", self.data["a1"], group="M 57/R"),
            file_item("c3", "other", "a" * 120 + "-notes-ünï.txt", self.data["c3"]),  # long, non-ASCII: pax header
        ]
        self.s3 = FakeS3({f["s3Key"]: self.data[f["id"]] for f in self.files})
        self.rows = [failed_row("a1", "secret_light.fits")]
        self.store = FakeStore(response(), self.files, self.rows)

    def run_archive(self, **kw) -> int:
        return self.archiver(self.store, self.s3, **kw).run()

    def tar_bytes(self) -> bytes:
        return self.s3.objects[PREFIX + archive.ARCHIVE_TAR]

    def test_layout_manifest_offsets_and_status(self):
        self.assertEqual(self.run_archive(part_bytes=4096), 0)
        blob = self.tar_bytes()
        self.assertEqual(self.s3.classes[PREFIX + "archive.tar"], "GLACIER_IR")
        with tarfile.open(fileobj=io.BytesIO(blob), mode="r") as tar:
            members = tar.getmembers()
            names = [m.name for m in members]
            self.assertEqual(names, [
                "science/M 57/R/a1-secret_light.fits", "bias/_/b2-secret_bias.fits",
                f"other/_/c3-{'a' * 120}-notes-ünï.txt", "analysis.csv", "analysis.json", "LICENSE.txt",
                "manifest.json",
            ])
            manifest = json.loads(tar.extractfile("manifest.json").read())
            for m in members[:-1]:
                entry = next(e for e in manifest["members"] if e["name"] == m.name)
                content = tar.extractfile(m).read()
                self.assertEqual(entry["offset"], m.offset_data)
                self.assertEqual(entry["size"], m.size)
                self.assertEqual(entry["sha256"], sha(content))
                # The offset alone finds the bytes (a ranged read of the archive).
                self.assertEqual(blob[entry["offset"]:entry["offset"] + entry["size"]], content)
            self.assertEqual(manifest["mode"], "tar")
            self.assertEqual(manifest["license"]["version"], "2026-12-09")
            self.assertEqual(len(manifest["members"]), 6)
            self.assertNotIn("manifest.json", [e["name"] for e in manifest["members"]])
            files = {e["fileId"]: e for e in manifest["members"] if e["kind"] == "file"}
            for fid, data in self.data.items():
                self.assertEqual(files[fid]["sha256"], sha(data))
            licence = tar.extractfile("LICENSE.txt").read().decode()
            self.assertIn("License version: 2026-12-09", licence)
            self.assertIn("Licensee (researcher): Dr Example", licence)
            self.assertIn("Licensee (institution): Example Institute", licence)
            self.assertIn("Observation License", licence)
            doc = json.loads(tar.extractfile("analysis.json").read())
            self.assertEqual(len(doc["rows"]), 1)
            self.assertTrue(tar.extractfile("analysis.csv").read().decode().startswith("fileId,"))
            self.assertEqual(members[0].mode, 0o644)
            self.assertEqual(members[0].uid, 0)
        # Status, pointers, then the originals deleted (after the upload completed).
        self.assertEqual(self.store.item["status"], "archived")
        info = self.store.item["archive"]
        self.assertEqual((info["mode"], info["key"], info["storageClass"], info["files"], info["members"]),
                         ("tar", PREFIX + "archive.tar", "GLACIER_IR", 3, 7))
        self.assertEqual(info["bytes"], len(blob))
        for f in self.files:
            self.assertNotIn(f["s3Key"], self.s3.objects)
            p = self.store.pointers[f["id"]]
            self.assertEqual(blob[p["offset"]:p["offset"] + p["size"]], self.data[f["id"]])
            self.assertEqual(p["key"], PREFIX + "archive.tar")
        names = self.s3.names()
        self.assertLess(names.index("complete_multipart_upload"), names.index("delete_object"))
        self.assertEqual(set(self.s3.objects), {PREFIX + "archive.tar"})
        self.assertNotIn("secret", self.logged())
        self.assertNotIn(KEY, self.logged())
        self.assertNotIn("Example", self.logged())

    def test_part_boundaries_and_checksums(self):
        part = 1024  # parts much smaller than the files: every file spans part boundaries
        self.assertEqual(self.run_archive(part_bytes=part), 0)
        done, = self.s3.completed
        sizes = [len(p) for p in done["parts"]]
        self.assertTrue(all(s == part for s in sizes[:-1]))
        self.assertTrue(0 < sizes[-1] <= part)
        self.assertEqual(sum(sizes), len(self.tar_bytes()))
        self.assertEqual(len(self.tar_bytes()) % tarfile.RECORDSIZE, 0)
        for body, listed in zip(done["parts"], done["listed"]):
            self.assertEqual(listed["ChecksumSHA256"], base64.b64encode(hashlib.sha256(body).digest()).decode())
        create = next(kw for n, kw in self.s3.calls if n == "create_multipart_upload")
        self.assertEqual((create["StorageClass"], create["ChecksumAlgorithm"]), ("GLACIER_IR", "SHA256"))
        parts = [kw for n, kw in self.s3.calls if n == "upload_part"]
        self.assertTrue(all(kw["ChecksumAlgorithm"] == "SHA256" for kw in parts))

    def test_default_part_size_is_128_mb(self):
        self.assertEqual(archive.PART_BYTES, 128 * 1024 * 1024)
        self.assertEqual(self.run_archive(), 0)
        self.assertEqual(len(self.s3.completed[0]["parts"]), 1)

    def test_a_failed_read_aborts_and_leaves_the_originals(self):
        self.s3.fail_read.add(self.files[2]["s3Key"])
        with self.assertRaises(ConnectionError):
            self.run_archive(part_bytes=1024)
        self.assertEqual(self.s3.aborted, [PREFIX + "archive.tar"])
        self.assertNotIn("complete_multipart_upload", self.s3.names())
        self.assertNotIn("delete_object", self.s3.names())
        for f in self.files:
            self.assertEqual(self.s3.objects[f["s3Key"]], self.data[f["id"]])
        self.assertNotIn(PREFIX + "archive.tar", self.s3.objects)
        self.assertEqual(self.store.item["status"], "analyzed")
        self.assertEqual(self.store.pointers, {})
        # Three attempts (the first and two ranged retries) before giving up.
        reads = [kw for n, kw in self.s3.calls if n == "get_object" and kw["Key"] == self.files[2]["s3Key"]]
        self.assertEqual(len(reads), archive.READ_ATTEMPTS)

    def test_a_failed_part_aborts(self):
        self.s3.fail_part.add(3)
        with self.assertRaises(ConnectionError):
            self.run_archive(part_bytes=1024)
        self.assertEqual(self.s3.aborted, [PREFIX + "archive.tar"])
        self.assertEqual(len(self.s3.objects), 3)
        self.assertEqual(self.store.item["status"], "analyzed")

    def test_a_dropped_connection_resumes_with_a_range(self):
        self.s3.drop.add(self.files[1]["s3Key"])
        self.assertEqual(self.run_archive(), 0)
        reads = [kw for n, kw in self.s3.calls if n == "get_object" and kw["Key"] == self.files[1]["s3Key"]]
        self.assertEqual(reads[0]["Range"], None)
        self.assertRegex(reads[1]["Range"], r"^bytes=\d+-$")
        with tarfile.open(fileobj=io.BytesIO(self.tar_bytes())) as tar:
            self.assertEqual(tar.extractfile("science/M 57/R/a1-secret_light.fits").read(), self.data["a1"])

    def test_an_object_of_another_size_fails(self):
        self.s3.objects[self.files[0]["s3Key"]] += b"extra"
        with self.assertRaises(archive.ArchiveError):
            self.run_archive()
        self.assertEqual(self.s3.aborted, [PREFIX + "archive.tar"])
        self.s3.objects[self.files[0]["s3Key"]] = self.data["b2"][:-1]
        with self.assertRaises(archive.ArchiveError):
            self.run_archive()
        self.assertEqual(len(self.s3.aborted), 2)

    def test_sigterm_aborts_and_leaves_the_originals(self):
        reads = {"n": 0}

        def stopping():
            reads["n"] += 1
            return reads["n"] > 2

        a = archive.Archiver(store=self.store, s3=self.s3, bucket="bucket", request_id=REQ, key=KEY,
                             clock=lambda: "2026-12-10T08:00:00.000Z", stopping=stopping, log=self.events.append,
                             sleep=lambda s: None, part_bytes=1024)
        with self.assertRaises(archive.Interrupted):
            a.run()
        self.assertEqual(self.s3.aborted, [PREFIX + "archive.tar"])
        self.assertEqual(len(self.s3.objects), 3)
        self.assertEqual(self.store.item["status"], "analyzed")

    def test_analysis_failed_responses_are_archived_with_a_computed_summary(self):
        self.store.item["status"] = "analysis-failed"
        self.assertEqual(self.run_archive(), 0)
        self.assertEqual(self.store.item["status"], "archived")
        with tarfile.open(fileobj=io.BytesIO(self.tar_bytes())) as tar:
            doc = json.loads(tar.extractfile("analysis.json").read())
        self.assertEqual(doc["summary"]["rows"], 1)
        self.assertEqual(doc["summary"]["failed"], 1)

    def test_other_statuses_do_nothing(self):
        for status in ("submitted", "analyzing", "removed", "files-expired", "draft"):
            self.store.item["status"] = status
            self.assertEqual(self.run_archive(), 0)
        self.assertEqual(self.s3.calls, [])
        self.assertEqual(archive.Archiver(store=FakeStore(None, []), s3=self.s3, bucket="b", request_id=REQ,
                                          key=KEY, clock=lambda: "", log=self.events.append).run(), 0)

    def test_removed_while_archiving_deletes_the_new_archive(self):
        store = self.store

        def archived(info):
            store.item["status"] = "removed"
            return False
        store.archived = archived
        self.assertEqual(self.run_archive(), 0)
        self.assertNotIn(PREFIX + "archive.tar", self.s3.objects)
        deleted = [kw["Key"] for n, kw in self.s3.calls if n == "delete_object"]
        self.assertEqual(set(deleted), {PREFIX + n for n in archive.ARCHIVE_NAMES})
        self.assertIn("status-changed", self.logged())

    def test_a_retried_task_after_the_status_finishes_deleting(self):
        self.assertEqual(self.run_archive(), 0)
        # As if the first task stopped before deleting: the originals are back; the status is archived.
        for f in self.files:
            self.s3.objects[f["s3Key"]] = self.data[f["id"]]
        self.s3.calls.clear()
        self.assertEqual(self.run_archive(), 0)
        self.assertEqual([n for n, _ in self.s3.calls], ["delete_object"] * 3)
        self.assertEqual(set(self.s3.objects), {PREFIX + "archive.tar"})

    def test_license_problems_fail_before_anything_is_written(self):
        for record, code in ((None, "license-missing"), ({"version": "1999-01-01"}, "license-text-missing"),
                             ({"version": "../x"}, "license-version-invalid")):
            self.store.item["license"] = record
            with self.assertRaises(archive.ArchiveError) as caught:
                self.run_archive()
            self.assertEqual(str(caught.exception), code)
        self.assertEqual(self.s3.calls, [])

    def test_a_key_outside_the_response_fails(self):
        self.files[0]["s3Key"] = f"responses/{REQ}/other/bias/_/b2-x.fits"
        with self.assertRaises(archive.ArchiveError):
            self.run_archive()
        self.assertEqual(self.s3.calls, [])


class Zip(Base):
    def setUp(self):
        super().setUp()
        self.zip = b"PK\x03\x04" + bytes(range(256)) * 20
        self.file = file_item("z1", "archive", "archive.zip", self.zip)
        self.s3 = FakeS3({self.file["s3Key"]: self.zip})
        self.store = FakeStore(response(mode="zip"), [self.file], [failed_row("z1", "archive.zip")])

    def test_small_zip_is_copied_in_place_with_side_files(self):
        self.assertEqual(self.archiver(self.store, self.s3).run(), 0)
        key = self.file["s3Key"]
        self.assertEqual(self.s3.classes[key], "GLACIER_IR")
        self.assertEqual(self.s3.objects[key], self.zip)
        copy = next(kw for n, kw in self.s3.calls if n == "copy_object")
        self.assertEqual((copy["CopySource"]["Key"], copy["Key"], copy["MetadataDirective"]), (key, key, "COPY"))
        self.assertNotIn("upload_part_copy", self.s3.names())
        self.assertNotIn("delete_object", self.s3.names())
        for name in archive.SIDE_FILES:
            if name in photometry_writers.PHOTOMETRY_FILES:  # only with photometry (below)
                self.assertNotIn(PREFIX + name, self.s3.objects)
                continue
            self.assertIn(PREFIX + name, self.s3.objects)
            self.assertNotIn(PREFIX + name, self.s3.classes)  # small objects stay in Standard
        manifest = json.loads(self.s3.objects[PREFIX + "manifest.json"])
        self.assertEqual(manifest["mode"], "zip")
        zip_entry = manifest["members"][0]
        self.assertEqual((zip_entry["key"], zip_entry["size"], zip_entry["sha256"]), (key, len(self.zip), sha(self.zip)))
        self.assertEqual({m["name"] for m in manifest["members"][1:]}, {"analysis.csv", "analysis.json", "LICENSE.txt"})
        # The side files are stored before the copy.
        names = self.s3.names()
        self.assertLess(max(i for i, n in enumerate(names) if n == "put_object"), names.index("copy_object"))
        self.assertEqual(self.store.item["status"], "archived")
        self.assertEqual(self.store.item["archive"]["mode"], "zip")
        self.assertEqual(self.store.pointers["z1"]["sha256"], sha(self.zip))

    def test_large_zip_is_copied_by_parts(self):
        a = self.archiver(self.store, self.s3, copy_limit=1000, part_bytes=1024)
        self.assertEqual(a.run(), 0)
        copies = [kw for n, kw in self.s3.calls if n == "upload_part_copy"]
        self.assertEqual(len(copies), -(-len(self.zip) // 1024))
        self.assertEqual(copies[0]["CopySourceRange"], "bytes=0-1023")
        self.assertEqual(copies[-1]["CopySourceRange"], f"bytes={1024 * (len(copies) - 1)}-{len(self.zip) - 1}")
        self.assertEqual(self.s3.objects[self.file["s3Key"]], self.zip)
        self.assertEqual(self.s3.classes[self.file["s3Key"]], "GLACIER_IR")
        self.assertNotIn("copy_object", self.s3.names())
        create = next(kw for n, kw in self.s3.calls if n == "create_multipart_upload")
        self.assertEqual(create["StorageClass"], "GLACIER_IR")

    def test_a_failed_part_copy_aborts_and_keeps_the_zip(self):
        def boom(**kw):
            raise ConnectionError("copy failed")
        self.s3.upload_part_copy = boom
        with self.assertRaises(ConnectionError):
            self.archiver(self.store, self.s3, copy_limit=1000, part_bytes=1024).run()
        self.assertEqual(self.s3.aborted, [self.file["s3Key"]])
        self.assertEqual(self.s3.objects[self.file["s3Key"]], self.zip)
        self.assertNotIn(self.file["s3Key"], self.s3.classes)
        self.assertEqual(self.store.item["status"], "analyzed")

    def test_a_zip_already_in_glacier_is_not_copied_again(self):
        self.s3.classes[self.file["s3Key"]] = "GLACIER_IR"
        self.assertEqual(self.archiver(self.store, self.s3).run(), 0)
        self.assertEqual(self.s3.names(), ["head_object"])
        self.assertEqual(self.store.item["status"], "archived")

    def test_a_zip_mode_response_with_other_files_fails(self):
        self.store._files = [self.file, file_item("x", "science", "x.fits", b"x", group="M 1")]
        with self.assertRaises(archive.ArchiveError):
            self.archiver(self.store, self.s3).run()


PHOT_SUMMARY = {
    "schemaVersion": 1, "run": 1, "status": "done", "comparisonSources": ["aavso-vsp"],
    "series": [{"index": 0, "target": {"name": "=HYPERLINK(1)"}, "filter": "V", "ensemble": [
        {"id": "C1", "x": 10.5, "y": 20.25, "raDeg": 120.0, "decDeg": 30.0, "referenceFlux": 1000.0, "scatter": 0.002,
         "inEnsemble": True, "catalog": {"source": "aavso-vsp", "auid": "000-AAA-001", "label": "112", "chartId": "X1",
                                         "band": "V", "mag": 11.2, "magErr": 0.01}}],
        "check": {"id": "C2", "x": 1.0, "y": 2.0, "inEnsemble": False, "catalog": None}}],
}


def phot_row(n: int) -> dict[str, Any]:
    from frame_analysis.photometry_task import PHOT_ROW_FIELDS

    row: dict[str, Any] = {f: None for f in PHOT_ROW_FIELDS}
    row.update(series=0, n=n, fileId="a1", name="=cmd()" if n == 0 else "light.fits", used=n != 1,
               excluded=["clouds"] if n == 1 else [], relativeFlux=1.0 + n / 1000,
               calibration={"bias": True, "dark": False, "flat": True, "complete": False, "missing": ["dark"]})
    return row


class Photometry(Tar):
    def with_photometry(self, **extra):
        self.store.item.update({"photometryStatus": "done", "photometryRun": 1, "analysisRuns": 1,
                                "photometrySummary": json.dumps(PHOT_SUMMARY), **extra})
        self.store.phot = [phot_row(1), phot_row(0)]

    def test_photometry_files_in_the_tar(self):
        self.with_photometry()
        self.assertEqual(self.run_archive(), 0)
        with tarfile.open(fileobj=io.BytesIO(self.tar_bytes()), mode="r") as tar:
            names = tar.getnames()
            self.assertEqual(names[3:], ["analysis.csv", "analysis.json", "photometry.csv", "photometry.json",
                                         "comparison-stars.csv", "LICENSE.txt", "manifest.json"])
            lines = tar.extractfile("photometry.csv").read().decode().splitlines()
            doc = json.loads(tar.extractfile("photometry.json").read())
            comps = tar.extractfile("comparison-stars.csv").read().decode().splitlines()
            manifest = json.loads(tar.extractfile("manifest.json").read())
        self.assertTrue(lines[0].startswith("series,n,fileId,name,"))
        self.assertEqual(len(lines), 3)
        self.assertIn(",'=cmd(),", lines[1])  # rows in order; a formula-looking name is defused
        self.assertIn("clouds", lines[2])
        self.assertIn("bias=true dark=false flat=true complete=false missing=dark", lines[1])
        self.assertEqual(doc["summary"], PHOT_SUMMARY)
        self.assertEqual([r["n"] for r in doc["rows"]], [0, 1])
        self.assertEqual(len(doc["credits"]), 2)
        self.assertIn("APASS", doc["credits"][1])
        self.assertEqual(comps[0].split(",")[:5], ["series", "target", "filter", "id", "role"])
        self.assertTrue(comps[1].startswith("0,'=HYPERLINK(1),V,C1,ensemble,10.5,20.25,"))
        self.assertIn("000-AAA-001", comps[1])
        self.assertTrue(comps[2].startswith("0,'=HYPERLINK(1),V,C2,check,"))
        kinds = {m["name"]: m["kind"] for m in manifest["members"]}
        self.assertEqual(kinds["photometry.json"], "photometry")
        self.assertEqual(kinds["comparison-stars.csv"], "photometry")

    def test_no_photometry_files_unless_finished_for_this_run(self):
        for extra in ({"photometryStatus": "running"}, {"analysisRuns": 2}):
            self.setUp()
            self.with_photometry(**extra)
            self.assertEqual(self.run_archive(), 0)
            with tarfile.open(fileobj=io.BytesIO(self.tar_bytes()), mode="r") as tar:
                self.assertNotIn("photometry.csv", tar.getnames())

    def test_zip_mode_side_files(self):
        z = b"PK\x03\x04" + bytes(range(256)) * 4
        f = file_item("z1", "archive", "archive.zip", z)
        self.s3 = FakeS3({f["s3Key"]: z})
        self.store = FakeStore(response(mode="zip"), [f], [failed_row("z1", "archive.zip")])
        self.with_photometry()
        self.assertEqual(self.archiver(self.store, self.s3).run(), 0)
        for name in photometry_writers.PHOTOMETRY_FILES:
            self.assertIn(PREFIX + name, self.s3.objects)
        self.assertEqual(self.s3.objects[PREFIX + "photometry.csv"].decode().count("\n"), 3)



class Command(Base):
    """task.run_archive: exit codes and logs."""

    def _run(self, store, s3) -> int:
        with mock.patch.object(task, "DynamoStore", lambda *a, **k: store):
            return task.run_archive(REQ, KEY, "bucket", "table", object(), s3, lambda: self.stop["requested"],
                                    log=self.events.append)

    def test_exit_codes(self):
        data = b"d" * 100
        f = file_item("a", "bias", "secret.fits", data)
        s3 = FakeS3({f["s3Key"]: data})
        self.assertEqual(self._run(FakeStore(response(), [f]), s3), 0)
        s3 = FakeS3({f["s3Key"]: data})
        s3.fail_read.add(f["s3Key"])
        self.assertEqual(self._run(FakeStore(response(), [f]), s3), 1)
        self.assertEqual(self.events[-1], {"event": "archive", "outcome": "error", "error": "ConnectionError"})
        self.assertEqual(self._run(FakeStore(response(license=None), [f]), FakeS3()), 1)
        self.assertEqual(self.events[-1]["error"], "license-missing")
        self.stop["requested"] = True
        self.assertEqual(self._run(FakeStore(response(), [f]), FakeS3({f["s3Key"]: data})), task.EXIT_INTERRUPTED)
        self.assertNotIn("secret", self.logged())

    def test_main_runs_the_archive(self):
        env = {"REQUEST_ID": REQ, "RESPONSE_ID": KEY, "OBSERVATIONS_BUCKET": "b", "RESPONSES_TABLE": "t"}
        with mock.patch.dict("os.environ", env), mock.patch.object(task, "run_archive", return_value=0) as ran, \
                mock.patch("boto3.client"):
            self.assertEqual(task.main(["archive"]), 0)
        self.assertEqual(ran.call_args.args[:4], (REQ, KEY, "b", "t"))


class ConditionalFailed(Exception):
    response = {"Error": {"Code": "ConditionalCheckFailedException"}}


class Dynamo(unittest.TestCase):
    def setUp(self):
        self.calls: list[dict] = []
        self.fail = False
        outer = self

        class Client:
            def update_item(self, **kw):
                outer.calls.append(kw)
                if outer.fail:
                    raise ConditionalFailed()
        self.store = task.DynamoStore(Client(), "Responses", REQ, KEY, clock=lambda: "2026-12-10T00:00:00.000Z")

    def test_archive_file_points_the_item_at_its_member(self):
        self.store.archive_file("f1", {"key": PREFIX + "archive.tar", "member": "bias/_/f1-x.fits", "offset": 1536,
                                       "size": 10, "sha256": "ab"})
        kw, = self.calls
        self.assertEqual(kw["Key"], {"pk": {"S": f"REQ#{REQ}"}, "sk": {"S": f"FILE#{KEY}#f1"}})
        self.assertEqual(kw["ConditionExpression"], "attribute_exists(pk)")
        self.assertEqual(kw["ExpressionAttributeValues"][":a"]["M"]["offset"], {"N": "1536"})
        self.assertNotIn("ExpressionAttributeNames", kw)
        self.fail = True
        self.store.archive_file("f1", {})  # a file deleted meanwhile: no error

    def test_archived_is_conditional_on_the_analysis_having_ended(self):
        self.assertTrue(self.store.archived({"mode": "tar", "bytes": 10}))
        kw, = self.calls
        self.assertEqual(kw["Key"], {"pk": {"S": f"REQ#{REQ}"}, "sk": {"S": f"RESP#{KEY}"}})
        self.assertEqual(kw["ConditionExpression"], "#s IN (:analyzed, :failed)")
        self.assertEqual(kw["ExpressionAttributeValues"][":archived"], {"S": "archived"})
        self.fail = True
        self.assertFalse(self.store.archived({"mode": "tar"}))


if __name__ == "__main__":
    unittest.main()
