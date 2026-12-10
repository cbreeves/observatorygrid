# SPDX-License-Identifier: Apache-2.0
"""The archive task (docs/design/frame-analysis.md §4, §2 decision 4; T-083). After the analysis (finished or
failed), each response becomes one S3 Glacier Instant Retrieval object and its Standard-storage originals go.

Frames mode: every file is streamed from S3 into `responses/<requestId>/<responseId>/archive.tar` (POSIX pax), in
the files' own category/group layout (`science/M 57/R/<fileId>-<name>`, the S3 key below the response's prefix),
followed by `analysis.csv`, `analysis.json`, when the response has a finished photometry (T-104) `photometry.csv`,
`photometry.json` and `comparison-stars.csv`, `LICENSE.txt` (the accepted Observation License with its version and
licensees) and, last, `manifest.json` (each other member's name, size, SHA-256 and the offset of its data in the
tar). The tar is written by one multipart upload with `StorageClass: GLACIER_IR`, PART_BYTES parts, each with a
SHA-256 checksum that S3 verifies. Only after CompleteMultipartUpload succeeds: each file item gets `archive` (the
archive key and its member, offset, size and SHA-256), the response becomes `archived` with `archive` (what and
where), and then the originals are deleted. Any failure before completion aborts the upload and leaves the
originals as they were (exit 1; Step Functions retries the task).

Zip mode: the zip is the archive. It is copied in place to GLACIER_IR (CopyObject up to 5 GB, UploadPartCopy above),
after `analysis.csv`, `analysis.json`, the photometry files (if any), `LICENSE.txt` and `manifest.json` are stored beside it as small Standard
objects; nothing is deleted.

Retried tasks: an `archived` response only has its remaining originals deleted (the task stopped after the status
was set); a zip already in GLACIER_IR is not copied again. A response whose status changed meanwhile (moderation
removed it while the upload completed) gets its archive objects deleted again. Retention, removal and erasure delete
the objects named in ARCHIVE_NAMES (api/src/lib/response-files.ts `deleteArchive`, shared/responses/model.ts
`ARCHIVE_OBJECT_NAMES`; shared/test checks the two lists match).

Logs hold counts and error class names only: never a key, a file name or a name from the license (§6).
"""
from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import json
import tarfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol

from . import summary as summaries
from . import writers

#: The archive's object names below the response's prefix. Keep in step with shared/responses/model.ts.
ARCHIVE_TAR = "archive.tar"
SIDE_FILES = ("analysis.csv", "analysis.json", "photometry.csv", "photometry.json", "comparison-stars.csv",
              "LICENSE.txt", "manifest.json")
ARCHIVE_NAMES = (ARCHIVE_TAR, *SIDE_FILES)
STORAGE_CLASS = "GLACIER_IR"
#: Bytes per uploaded part (design §4); S3 allows 10,000 parts, so up to 1.28 TB (the response quota is 200 GB).
PART_BYTES = 128 * 1024 * 1024
#: CopyObject's limit; larger zips are copied part by part.
COPY_LIMIT = 5 * 1024**3
#: Bytes per read from an object being archived.
READ_CHUNK = 8 * 1024 * 1024
#: Attempts at one read (each one a ranged GET from where the last one stopped).
READ_ATTEMPTS = 3
#: Statuses after the analysis: the archive is made from these.
ARCHIVABLE = ("analyzed", "analysis-failed")
MANIFEST_VERSION = 1
LICENSES = Path(__file__).resolve().parent / "licenses"


class Interrupted(Exception):
    """A SIGTERM arrived; the upload was aborted."""


class ArchiveError(Exception):
    """The archive cannot be made as the response stands (the message is a code, never a name or key)."""


def b64sha256(data: bytes) -> str:
    return base64.b64encode(hashlib.sha256(data).digest()).decode("ascii")


# ------------------------------------------------------------------------------------------ store


class Store(Protocol):
    """What the archive reads and writes in ResponsesTable (task.DynamoStore; a fake in the tests)."""

    def response(self) -> dict[str, Any] | None: ...
    def files(self) -> list[dict[str, Any]]: ...
    def rows(self) -> list[dict[str, Any]]: ...
    def photometry_rows(self, run: int) -> list[dict[str, Any]]: ...
    def archive_file(self, file_id: str, pointer: dict[str, Any]) -> None: ...
    def archived(self, archive: dict[str, Any]) -> bool: ...


# ------------------------------------------------------------------------------------------ license


def license_text(record: Any) -> str:
    """LICENSE.txt: the accepted Observation License, its version, when it was accepted and the licensees. The
    observer's name is not written (erasure pseudonymizes it on the response; the archive cannot be rewritten)."""
    if not isinstance(record, dict) or not isinstance(record.get("version"), str):
        raise ArchiveError("license-missing")
    version = record["version"]
    if not version.replace("-", "").isalnum():
        raise ArchiveError("license-version-invalid")
    path = LICENSES / f"observation-license-{version}.txt"
    if not path.is_file():
        raise ArchiveError("license-text-missing")
    grantees = record.get("grantees") if isinstance(record.get("grantees"), dict) else {}
    lines = [
        f"License version: {version}",
        f"Accepted: {record.get('acceptedAt', '')}",
        f"Licensee (researcher): {grantees.get('researcherName', '')}",
    ]
    if grantees.get("institution"):
        lines.append(f"Licensee (institution): {grantees['institution']}")
    return "\n".join(lines) + "\n\n" + path.read_text(encoding="utf-8")


# ------------------------------------------------------------------------------------------ S3 streams


class ObjectReader(io.RawIOBase):
    """Reads one S3 object front to back, hashing it (SHA-256) and counting bytes. A failed read is retried as a
    ranged GET from where it stopped (READ_ATTEMPTS in all per read). STOPPING is checked on every read, so a
    SIGTERM interrupts a long file within one READ_CHUNK."""

    def __init__(self, s3: Any, bucket: str, key: str, size: int, stopping: Callable[[], bool],
                 sleep: Callable[[float], None]):
        super().__init__()
        self.s3, self.bucket, self.key, self.size = s3, bucket, key, size
        self.stopping, self.sleep = stopping, sleep
        self.digest = hashlib.sha256()
        self.count = 0
        self._body: Any = None

    def readable(self) -> bool:
        return True

    def _open(self) -> None:
        args: dict[str, Any] = {"Bucket": self.bucket, "Key": self.key}
        if self.count:
            args["Range"] = f"bytes={self.count}-"
        out = self.s3.get_object(**args)
        length = out.get("ContentLength")
        if length is not None and int(length) != self.size - self.count:
            raise ArchiveError("size-mismatch")
        self._body = out["Body"]

    def read(self, n: int = -1) -> bytes:
        """Up to N bytes (at most READ_CHUNK), fewer only at the end of the object: tarfile requires full reads."""
        n = READ_CHUNK if n is None or n < 0 else min(n, READ_CHUNK)
        out = bytearray()
        while len(out) < n and self.count < self.size:
            out += self._read_some(n - len(out))
        return bytes(out)

    def _read_some(self, n: int) -> bytes:
        if self.stopping():
            raise Interrupted
        for attempt in range(1, READ_ATTEMPTS + 1):
            try:
                if self._body is None:
                    self._open()
                chunk = self._body.read(min(n, self.size - self.count))
                if not chunk:
                    raise ArchiveError("size-mismatch")
                break
            except (ArchiveError, Interrupted):
                raise
            except Exception:  # noqa: BLE001 — a dropped connection: read again from where it stopped
                self._body = None
                if attempt == READ_ATTEMPTS:
                    raise
                self.sleep(2.0 ** attempt)
        self.digest.update(chunk)
        self.count += len(chunk)
        return chunk

    def readinto(self, b: Any) -> int:
        chunk = self.read(len(b))
        b[:len(chunk)] = chunk
        return len(chunk)


class MultipartWriter(io.RawIOBase):
    """A write-only file that becomes one S3 object in GLACIER_IR by multipart upload: PART_BYTES parts, each sent
    with its SHA-256 (S3 rejects a part whose bytes don't match). `tell()` is the bytes written so far (tarfile
    reads it). `complete()` sends the last part and completes; `abort()` discards everything."""

    def __init__(self, s3: Any, bucket: str, key: str, part_bytes: int = PART_BYTES,
                 content_type: str = "application/x-tar"):
        super().__init__()
        self.s3, self.bucket, self.key, self.part_bytes = s3, bucket, key, part_bytes
        out = s3.create_multipart_upload(Bucket=bucket, Key=key, StorageClass=STORAGE_CLASS,
                                         ChecksumAlgorithm="SHA256", ContentType=content_type)
        self.upload_id: str = out["UploadId"]
        self.parts: list[dict[str, Any]] = []
        self._buf = bytearray()
        self._written = 0

    def writable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._written

    def write(self, b: Any) -> int:
        data = memoryview(b).cast("B")
        self._buf += data
        self._written += len(data)
        while len(self._buf) >= self.part_bytes:
            part = bytes(self._buf[:self.part_bytes])
            del self._buf[:self.part_bytes]
            self._send(part)
        return len(data)

    def _send(self, part: bytes) -> None:
        number = len(self.parts) + 1
        checksum = b64sha256(part)
        out = self.s3.upload_part(Bucket=self.bucket, Key=self.key, UploadId=self.upload_id, PartNumber=number,
                                  Body=part, ContentLength=len(part), ChecksumAlgorithm="SHA256",
                                  ChecksumSHA256=checksum)
        self.parts.append({"PartNumber": number, "ETag": out["ETag"], "ChecksumSHA256": checksum})

    def complete(self) -> None:
        if self._buf or not self.parts:
            self._send(bytes(self._buf))
            self._buf.clear()
        self.s3.complete_multipart_upload(Bucket=self.bucket, Key=self.key, UploadId=self.upload_id,
                                          MultipartUpload={"Parts": self.parts})

    def abort(self) -> None:
        """Discards the upload. A failing abort is left to the bucket's lifecycle rule (incomplete uploads are
        aborted after 7 days), so the error that led here is the one raised."""
        self._buf.clear()
        with contextlib.suppress(Exception):
            self.s3.abort_multipart_upload(Bucket=self.bucket, Key=self.key, UploadId=self.upload_id)


# ------------------------------------------------------------------------------------------ the archive


def _kind(name: str) -> str:
    if name.startswith("analysis"):
        return "analysis"
    if name.startswith(("photometry", "comparison-stars")):
        return "photometry"
    return "license"


def _epoch(iso: Any) -> int:
    try:
        return int(datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp())
    except ValueError:
        return 0


def _info(name: str, size: int, mtime: int) -> tarfile.TarInfo:
    info = tarfile.TarInfo(name)
    info.size, info.mtime, info.mode = size, mtime, 0o644
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    return info


@dataclass
class Archiver:
    store: Store
    s3: Any
    bucket: str
    request_id: str
    key: str
    clock: Callable[[], str]
    stopping: Callable[[], bool] = lambda: False
    log: Callable[[dict[str, Any]], None] = lambda event: print(json.dumps(event), flush=True)
    sleep: Callable[[float], None] = time.sleep
    part_bytes: int = PART_BYTES
    copy_limit: int = COPY_LIMIT

    @property
    def prefix(self) -> str:
        return f"responses/{self.request_id}/{self.key}/"

    def _member_name(self, f: dict[str, Any]) -> str:
        """The file's path in the tar: its S3 key below the response's prefix (category/group/fileId-name)."""
        s3_key = str(f.get("s3Key", ""))
        name = s3_key[len(self.prefix):] if s3_key.startswith(self.prefix) else ""
        parts = name.split("/")
        if not name or len(parts) < 3 or any(p in ("", ".", "..") for p in parts) or name in ARCHIVE_NAMES:
            raise ArchiveError("file-key-invalid")
        return name

    # -------------------------------------------------------------------------------------- entry point

    def run(self) -> int:
        response = self.store.response()
        status = response.get("status") if response else None
        if status == "archived":
            return self._finish(response)
        if status not in ARCHIVABLE:
            self.log({"event": "archive", "outcome": "nothing-to-do", "status": status})
            return 0
        files = sorted(self.store.files(), key=lambda f: str(f.get("id")))
        rows = self.store.rows()
        stored = response.get("analysisSummary")
        result = json.loads(stored) if isinstance(stored, str) and stored else summaries.summarize(rows)
        side = {
            "analysis.csv": writers.to_csv(rows).encode("utf-8"),
            "analysis.json": writers.to_json(rows, result).encode("utf-8"),
            **self._photometry(response),
            "LICENSE.txt": license_text(response.get("license")).encode("utf-8"),
        }
        zipped = response.get("mode") == "zip" or any(f.get("category") == "archive" for f in files)
        if zipped:
            archive = self._zip(response, files, side)
        else:
            archive = self._tar(response, files, side)
        for file_id, pointer in archive.pop("pointers").items():
            self.store.archive_file(file_id, pointer)
        if not self.store.archived(archive):
            # Removed (moderation) or expired while the archive was written: what was just stored goes too.
            if not zipped:
                self._delete([self.prefix + ARCHIVE_TAR])
            self._delete([self.prefix + n for n in SIDE_FILES])
            self.log({"event": "archive", "outcome": "status-changed"})
            return 0
        return self._finish({**response, "archive": archive}, files)

    def _photometry(self, response: dict[str, Any]) -> dict[str, bytes]:
        """photometry.csv, photometry.json and comparison-stars.csv when the response's photometry finished for its
        latest analysis run (docs/design/photometry.md §4); nothing otherwise."""
        from . import photometry_writers

        stored = response.get("photometrySummary")
        run = response.get("photometryRun")
        if (response.get("photometryStatus") not in ("done", "failed") or not isinstance(stored, str) or not stored
                or run != (response.get("analysisRuns") or 1)):
            return {}
        rows = sorted(self.store.photometry_rows(int(run)), key=lambda r: (r.get("series", 0), r.get("n", 0)))
        return photometry_writers.files(rows, json.loads(stored))

    def _finish(self, response: dict[str, Any], files: list[dict[str, Any]] | None = None) -> int:
        """Deletes the originals of a tar archive (idempotent; a retried task finishes what was left)."""
        archive = response.get("archive") if isinstance(response.get("archive"), dict) else {}
        deleted = 0
        if archive.get("mode") == "tar":
            files = files if files is not None else self.store.files()
            keys = [str(f["s3Key"]) for f in files if f.get("s3Key") and f.get("category") != "archive"]
            deleted = self._delete(keys)
        self.log({"event": "archive", "outcome": "archived", "mode": archive.get("mode"),
                  "members": archive.get("members"), "bytes": archive.get("bytes"), "originalsDeleted": deleted})
        return 0

    def _delete(self, keys: list[str]) -> int:
        for k in keys:
            self.s3.delete_object(Bucket=self.bucket, Key=k)
        return len(keys)

    # -------------------------------------------------------------------------------------- frames mode

    def _tar(self, response: dict[str, Any], files: list[dict[str, Any]],
             side: dict[str, bytes]) -> dict[str, Any]:
        key = self.prefix + ARCHIVE_TAR
        names = [self._member_name(f) for f in files]
        at = self.clock()
        members: list[dict[str, Any]] = []
        pointers: dict[str, dict[str, Any]] = {}
        writer = MultipartWriter(self.s3, self.bucket, key, self.part_bytes)
        try:
            tar = tarfile.open(fileobj=writer, mode="w", format=tarfile.PAX_FORMAT)  # noqa: SIM115 — closed below
            tar.copybufsize = READ_CHUNK
            for f, name in zip(files, names):
                size = int(f.get("bytes", 0))
                reader = ObjectReader(self.s3, self.bucket, str(f["s3Key"]), size, self.stopping, self.sleep)
                offset = self._add(tar, _info(name, size, _epoch(f.get("uploadedAt"))), reader)
                if reader.count != size:
                    raise ArchiveError("size-mismatch")
                sha = reader.digest.hexdigest()
                entry = {"name": name, "size": size, "sha256": sha, "offset": offset, "kind": "file",
                         "fileId": str(f["id"]), "category": f.get("category"), "group": f.get("group") or ""}
                members.append(entry)
                pointers[str(f["id"])] = {"key": key, "member": name, "offset": offset, "size": size, "sha256": sha}
            mtime = _epoch(at)
            for name, data in side.items():
                offset = self._add(tar, _info(name, len(data), mtime), io.BytesIO(data))
                members.append({"name": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                                "offset": offset, "kind": _kind(name)})
            manifest = self._manifest(response, "tar", at, members)
            self._add(tar, _info("manifest.json", len(manifest), mtime), io.BytesIO(manifest))
            tar.close()
            if self.stopping():
                raise Interrupted
            writer.complete()
        except BaseException:
            writer.abort()
            raise
        return {"mode": "tar", "key": key, "storageClass": STORAGE_CLASS, "bytes": writer.tell(),
                "members": len(members) + 1, "files": len(files), "manifest": "manifest.json", "archivedAt": at,
                "pointers": pointers}

    @staticmethod
    def _add(tar: tarfile.TarFile, info: tarfile.TarInfo, data: Any) -> int:
        """Adds a member and returns the offset of its data in the tar (after its header and any pax header)."""
        offset = tar.offset + len(info.tobuf(tar.format, tar.encoding, tar.errors))
        tar.addfile(info, data)
        return offset

    def _manifest(self, response: dict[str, Any], mode: str, at: str, members: list[dict[str, Any]],
                  archive: dict[str, Any] | None = None) -> bytes:
        record = response.get("license") if isinstance(response.get("license"), dict) else {}
        doc: dict[str, Any] = {
            "manifestVersion": MANIFEST_VERSION, "requestId": self.request_id, "responseId": self.key, "mode": mode,
            "createdAt": at, "status": response.get("status"),
            "license": {"version": record.get("version"), "acceptedAt": record.get("acceptedAt"),
                        "file": "LICENSE.txt"},
        }
        if mode == "tar":
            doc["offsets"] = "each member's offset is where its data starts in archive.tar (after its headers)"
        if archive:
            doc["archive"] = archive
        doc["members"] = members
        return (json.dumps(doc, ensure_ascii=False, indent=1) + "\n").encode("utf-8")

    # -------------------------------------------------------------------------------------- zip mode

    def _zip(self, response: dict[str, Any], files: list[dict[str, Any]],
             side: dict[str, bytes]) -> dict[str, Any]:
        zips = [f for f in files if f.get("category") == "archive"]
        if len(zips) != 1 or len(files) != 1:
            raise ArchiveError("zip-files-invalid")
        f = zips[0]
        key, size = str(f["s3Key"]), int(f.get("bytes", 0))
        if not key.startswith(self.prefix):
            raise ArchiveError("file-key-invalid")
        at = self.clock()
        head = self.s3.head_object(Bucket=self.bucket, Key=key)
        if int(head.get("ContentLength", -1)) != size:
            raise ArchiveError("size-mismatch")
        already = head.get("StorageClass") == STORAGE_CLASS
        sha = None
        if not already:
            reader = ObjectReader(self.s3, self.bucket, key, size, self.stopping, self.sleep)
            while reader.read(READ_CHUNK):
                pass
            sha = reader.digest.hexdigest()
            members = [{"name": key[len(self.prefix):], "size": size, "sha256": sha, "kind": "file",
                        "fileId": str(f["id"]), "category": "archive", "key": key}]
            for name, data in side.items():
                members.append({"name": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                                "kind": _kind(name), "key": self.prefix + name})
            manifest = self._manifest(response, "zip", at, members, {"key": key, "storageClass": STORAGE_CLASS})
            for name, data in {**side, "manifest.json": manifest}.items():
                self._put(self.prefix + name, data)
            if self.stopping():
                raise Interrupted
            self._copy_in_place(key, size)
        pointer = {"key": key, "member": None, "offset": 0, "size": size, "sha256": sha}
        return {"mode": "zip", "key": key, "storageClass": STORAGE_CLASS, "bytes": size, "members": 1, "files": 1,
                "manifest": self.prefix + "manifest.json", "archivedAt": at,
                "pointers": {str(f["id"]): pointer}}

    def _put(self, key: str, data: bytes) -> None:
        content_type = {".csv": "text/csv; charset=utf-8", ".json": "application/json",
                        ".txt": "text/plain; charset=utf-8"}[key[key.rfind("."):]]
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=content_type,
                           ChecksumAlgorithm="SHA256", ChecksumSHA256=b64sha256(data))

    def _copy_in_place(self, key: str, size: int) -> None:
        source = {"Bucket": self.bucket, "Key": key}
        if size <= self.copy_limit:
            self.s3.copy_object(Bucket=self.bucket, Key=key, CopySource=source, StorageClass=STORAGE_CLASS,
                                MetadataDirective="COPY", ChecksumAlgorithm="SHA256")
            return
        upload = self.s3.create_multipart_upload(Bucket=self.bucket, Key=key, StorageClass=STORAGE_CLASS,
                                                 ChecksumAlgorithm="SHA256", ContentType="application/zip")
        upload_id = upload["UploadId"]
        parts: list[dict[str, Any]] = []
        try:
            for number, start in enumerate(range(0, size, self.part_bytes), start=1):
                if self.stopping():
                    raise Interrupted
                end = min(start + self.part_bytes, size) - 1
                out = self.s3.upload_part_copy(Bucket=self.bucket, Key=key, UploadId=upload_id, PartNumber=number,
                                               CopySource=source, CopySourceRange=f"bytes={start}-{end}")
                result = out["CopyPartResult"]
                part = {"PartNumber": number, "ETag": result["ETag"]}
                if result.get("ChecksumSHA256"):
                    part["ChecksumSHA256"] = result["ChecksumSHA256"]
                parts.append(part)
            self.s3.complete_multipart_upload(Bucket=self.bucket, Key=key, UploadId=upload_id,
                                              MultipartUpload={"Parts": parts})
        except BaseException:
            with contextlib.suppress(Exception):
                self.s3.abort_multipart_upload(Bucket=self.bucket, Key=key, UploadId=upload_id)
            raise
