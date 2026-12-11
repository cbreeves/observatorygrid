# SPDX-License-Identifier: Apache-2.0
"""The Fargate tasks' entry point (docs/design/frame-analysis.md §3, §6, §8). The image puts `analyze` and `archive`
on PATH (analysis/Dockerfile); each runs `python -m frame_analysis.task <command>`, with REQUEST_ID and RESPONSE_ID
from the state machine and OBSERVATIONS_BUCKET and RESPONSES_TABLE from the task definition.

`analyze`:

1. The response must be `submitted` or `analyzing` (an admin's re-run sets `analyzing` before it starts the
   execution); it becomes `analyzing`. Anything else (removed, already analyzed) ends the task with nothing to do.
2. Each file item is a unit; a zip's entries are a unit each. A unit whose rows are already in the table (a retried
   task: Spot interruption, design §8) is skipped. The others are streamed from S3 to the scratch directory one at a
   time (a zip through ranged reads, one entry on disk at a time), analyzed, written as rows and deleted.
3. Rows go to ResponsesTable as each unit finishes, `ANALYSIS#<key>#<fileId>#<unit>#<n>` under the request's
   partition, the unit's last row marked `final`, so the UI fills in live and a retry knows what is done. Progress
   (files done, rows written) is set on the response after every unit.
4. The quality flags (quality.apply) are set on every row and the rows rewritten; the summary is computed from them
   and written on the response with status `analyzed`.

A file that cannot be read gets a row with the reason; the run goes on (§8). A SIGTERM (Spot's two-minute notice,
or the execution stopped by moderation) stops at the next unit boundary with exit code 3, so Step Functions retries
and the next attempt resumes. Logs hold counts and error class names only: never a key, a file name, a header
value or a coordinate (§6).

`archive` (T-083, frame_analysis.archive): the response, if `analyzed` or `analysis-failed`, becomes one Glacier
Instant Retrieval object (a tar of its files with the analysis, LICENSE.txt and manifest.json; in zip mode the zip
copied in place with those beside it), then `archived`, then its originals are deleted. A failure aborts the upload
and leaves the originals (exit 1); SIGTERM aborts it too (exit 3); Step Functions retries either.
`photometry` (T-104, frame_analysis.photometry_task): for a response whose request needs a light curve, the
differential photometry of its science frames, written as `PHOT#` rows and a summary on the response; the status
stays `analyzed` (the photometry has its own `photometryStatus`). REQUESTS_TABLE (the comparison stars) comes from
the photometry task definition.
`check` imports the package and its dependencies and prints their versions (the container smoke test).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import signal
import sys
import tempfile
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from . import analyze, astap, quality, summary
from .readers import MAX_FILE_BYTES

ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
ZIP_CATEGORY = "archive"
#: Bytes per read while streaming an object to disk.
DOWNLOAD_CHUNK = 8 * 1024 * 1024
#: Attempts at reading an object before its file gets an `unreadable` row.
DOWNLOAD_ATTEMPTS = 3
#: Exit code when a SIGTERM stopped the run between units (Step Functions retries the task).
EXIT_INTERRUPTED = 3


# ------------------------------------------------------------------------------------------ keys


def req_pk(request_id: str) -> str:
    return f"REQ#{request_id}"


def resp_sk(key: str) -> str:
    return f"RESP#{key}"


def file_prefix(key: str) -> str:
    return f"FILE#{key}#"


def row_prefix(key: str) -> str:
    return f"ANALYSIS#{key}#"


def phot_prefix(key: str) -> str:
    return f"PHOT#{key}#"


def phot_sk(key: str, series: int, n: int) -> str:
    """A photometry row's sort key (docs/design/photometry.md §4): the series, then the frame's place in time."""
    return f"{phot_prefix(key)}{series:02d}#{n:06d}"


def row_sk(key: str, file_id: str, unit: int, n: int) -> str:
    """A row's sort key: the file, the unit (0 for a file, N + 1 for a zip's Nth entry) and the row within it."""
    return f"{row_prefix(key)}{file_id}#{unit:06d}#{n:04d}"


def unit_of(sk: str) -> tuple[str, int]:
    """(fileId, unit) of a row's sort key."""
    _, _, file_id, unit, _ = sk.split("#")
    return file_id, int(unit)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# ------------------------------------------------------------------------------------------ storage


class Store(Protocol):
    """The response's items in ResponsesTable (DynamoStore; a fake in the tests)."""

    def response(self) -> dict[str, Any] | None: ...
    def files(self) -> list[dict[str, Any]]: ...
    def done_units(self) -> set[tuple[str, int]]: ...
    def rows(self) -> list[dict[str, Any]]: ...
    def replace_rows(self, rows: list[dict[str, Any]]) -> None: ...
    def begin(self) -> bool: ...
    def put_rows(self, file_id: str, unit: int, rows: list[dict[str, Any]]) -> None: ...
    def progress(self, files: int, files_done: int, rows: int) -> bool: ...
    def finish(self, summary: dict[str, Any], files: int, rows: int) -> bool: ...
    # -- photometry (frame_analysis.photometry_task; docs/design/photometry.md)

    def comparisons(self) -> list[dict[str, Any]]:
        """The request's comparison-star items (RequestsTable, REQ#<id> / COMP#…; T-102). The task role may Query
        RequestsTable in REQ# partitions only. Without the table configured: none (differential photometry)."""
        if not self.requests_table:
            return []
        items = self._query("pk = :pk AND begins_with(sk, :p)", {":pk": req_pk(self.request_id), ":p": "COMP#"},
                            table=self.requests_table)
        return [self._plain(i) for i in items]

    def photometry_begin(self, run: int) -> bool:
        at = self.clock()
        return self._update(
            "SET photometryStatus = :running, photometryRun = :run, photometryStartedAt = :at, "
            "photometryProgress = :p REMOVE photometrySummary, photometryAt",
            "#s = :analyzed AND attribute_exists(photometryCase)",
            {":running": "running", ":run": run, ":at": at, ":analyzed": "analyzed",
             ":p": {"series": 0, "seriesDone": 0, "frames": 0, "framesDone": 0}},
        )

    def photometry_progress(self, run: int, progress: dict[str, int]) -> bool:
        return self._update(
            "SET photometryProgress = :p", "#s = :analyzed AND photometryRun = :run AND photometryStatus = :running",
            {":p": dict(progress), ":analyzed": "analyzed", ":run": run, ":running": "running"},
        )

    def photometry_rows(self, run: int) -> list[dict[str, Any]]:
        """The PHOT# rows of analysis run RUN (a re-run's photometry overwrites the same keys; rows left from an
        earlier run with more frames are skipped)."""
        items = self._prefix(phot_prefix(self.key), projection="#r, #n", names={"#r": "row", "#n": "run"})
        return [json.loads(i["row"]["S"]) for i in items if i.get("run", {}).get("N") == str(run)]

    def put_photometry_rows(self, run: int, series: int, rows: list[dict[str, Any]]) -> None:
        at = self.clock()
        for row in rows:
            item = {
                "pk": req_pk(self.request_id), "sk": phot_sk(self.key, series, int(row["n"])),
                "responseId": self.key, "run": run, "writtenAt": at,
                "row": json.dumps(row, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
            }
            self.client.put_item(TableName=self.table, Item={k: self._value(v) for k, v in item.items()})

    def photometry_finish(self, run: int, status: str, result: dict[str, Any]) -> bool:
        at = self.clock()
        return self._update(
            "SET photometryStatus = :st, photometryAt = :at, photometrySummary = :sum",
            "#s = :analyzed AND photometryRun = :run",
            {":st": status, ":at": at, ":analyzed": "analyzed", ":run": run,
             ":sum": json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))},
        )

    def archive_file(self, file_id: str, pointer: dict[str, Any]) -> None: ...
    def archived(self, archive: dict[str, Any]) -> bool: ...


def _conditional_failed(err: Exception) -> bool:
    response = getattr(err, "response", None)
    return isinstance(response, dict) and response.get("Error", {}).get("Code") == "ConditionalCheckFailedException"


class DynamoStore:
    """ResponsesTable through boto3's low-level DynamoDB client. The task role allows Query, PutItem and UpdateItem
    in REQ# partitions only (infrastructure/analysis.yaml TaskRole): no GetItem, Scan or batch writes."""

    def __init__(self, client: Any, table: str, request_id: str, key: str, clock: Callable[[], str] = now_iso,
                 requests_table: str | None = None):
        from boto3.dynamodb.types import TypeDeserializer, TypeSerializer

        self.client, self.table, self.request_id, self.key, self.clock = client, table, request_id, key, clock
        self.requests_table = requests_table
        self._out, self._in = TypeSerializer(), TypeDeserializer()

    def _value(self, v: Any) -> dict:
        return self._out.serialize(v)

    def _plain(self, item: dict) -> dict[str, Any]:
        return {k: self._in.deserialize(v) for k, v in item.items()}

    def _key(self) -> dict:
        return {"pk": {"S": req_pk(self.request_id)}, "sk": {"S": resp_sk(self.key)}}

    def _query(self, condition: str, values: dict[str, Any], projection: str | None = None,
               names: dict[str, str] | None = None, table: str | None = None) -> Iterable[dict]:
        args: dict[str, Any] = {
            "TableName": table or self.table, "KeyConditionExpression": condition, "ConsistentRead": True,
            "ExpressionAttributeValues": {k: self._value(v) for k, v in values.items()},
        }
        if projection:
            args["ProjectionExpression"] = projection
        if names:
            args["ExpressionAttributeNames"] = names
        while True:
            page = self.client.query(**args)
            yield from page.get("Items", [])
            if not page.get("LastEvaluatedKey"):
                return
            args["ExclusiveStartKey"] = page["LastEvaluatedKey"]

    def _prefix(self, prefix: str, **kw: Any) -> Iterable[dict]:
        return self._query("pk = :pk AND begins_with(sk, :p)", {":pk": req_pk(self.request_id), ":p": prefix}, **kw)

    def response(self) -> dict[str, Any] | None:
        items = list(self._query("pk = :pk AND sk = :sk", {":pk": req_pk(self.request_id), ":sk": resp_sk(self.key)}))
        return self._plain(items[0]) if items else None

    def files(self) -> list[dict[str, Any]]:
        return [self._plain(i) for i in self._prefix(file_prefix(self.key))]

    def done_units(self) -> set[tuple[str, int]]:
        items = self._prefix(row_prefix(self.key), projection="sk, #f", names={"#f": "final"})
        return {unit_of(i["sk"]["S"]) for i in items if i.get("final", {}).get("BOOL")}

    def rows(self) -> list[dict[str, Any]]:
        items = self._prefix(row_prefix(self.key), projection="#r", names={"#r": "row"})
        return [json.loads(i["row"]["S"]) for i in items]

    def replace_rows(self, rows: list[dict[str, Any]]) -> None:
        """Rewrites the `row` JSON of every analysis row, in the order `rows()` returned them (same sort keys), so
        the rows carry their quality flags; only rows that changed are written. The status and `final` marks stay."""
        items = list(self._prefix(row_prefix(self.key), projection="sk, #r", names={"#r": "row"}))
        if len(items) != len(rows):
            raise ValueError("the rows changed while the flags were applied")
        for item, row in zip(items, rows):
            text = json.dumps(row, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            if text == item["row"]["S"]:
                continue
            self.client.update_item(
                TableName=self.table, Key={"pk": {"S": req_pk(self.request_id)}, "sk": item["sk"]},
                UpdateExpression="SET #r = :r", ConditionExpression="attribute_exists(pk)",
                ExpressionAttributeNames={"#r": "row"}, ExpressionAttributeValues={":r": {"S": text}},
            )

    def _update(self, expression: str, condition: str, values: dict[str, Any],
                names: dict[str, str] | None = None) -> bool:
        try:
            self.client.update_item(
                TableName=self.table, Key=self._key(), UpdateExpression=expression, ConditionExpression=condition,
                ExpressionAttributeNames={"#s": "status", **(names or {})},
                ExpressionAttributeValues={k: self._value(v) for k, v in values.items()},
            )
        except Exception as err:  # noqa: BLE001 — botocore's ClientError; only the conditional failure is expected
            if _conditional_failed(err):
                return False
            raise
        return True

    def begin(self) -> bool:
        at = self.clock()
        return self._update(
            "SET #s = :analyzing, updatedAt = :at, analysisStartedAt = if_not_exists(analysisStartedAt, :at)",
            "#s IN (:submitted, :analyzing)",
            {":analyzing": "analyzing", ":submitted": "submitted", ":at": at},
        )

    def put_rows(self, file_id: str, unit: int, rows: list[dict[str, Any]]) -> None:
        at = self.clock()
        for n, row in enumerate(rows):
            item: dict[str, Any] = {
                "pk": req_pk(self.request_id), "sk": row_sk(self.key, file_id, unit, n), "responseId": self.key,
                "fileId": file_id, "rowStatus": row["status"], "final": n == len(rows) - 1, "writtenAt": at,
                # The row as JSON: floats stay floats (no Decimal round trip) and the API returns it as written.
                "row": json.dumps(row, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
            }
            if row.get("frameType"):
                item["frameType"] = row["frameType"]
            self.client.put_item(TableName=self.table, Item={k: self._value(v) for k, v in item.items()})

    def progress(self, files: int, files_done: int, rows: int) -> bool:
        return self._update(
            "SET analysisProgress = :p", "#s = :analyzing",
            {":p": {"files": files, "filesDone": files_done, "rows": rows}, ":analyzing": "analyzing"},
        )

    def finish(self, result: dict[str, Any], files: int, rows: int) -> bool:
        at = self.clock()
        return self._update(
            "SET #s = :analyzed, analyzedAt = :at, updatedAt = :at, analysisSummary = :sum, analysisProgress = :p",
            "#s = :analyzing",
            {":analyzed": "analyzed", ":analyzing": "analyzing", ":at": at,
             ":sum": json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
             ":p": {"files": files, "filesDone": files, "rows": rows}},
        )

    # -- photometry (frame_analysis.photometry_task; docs/design/photometry.md)

    def comparisons(self) -> list[dict[str, Any]]:
        """The request's comparison-star items (RequestsTable, REQ#<id> / COMP#…; T-102). The task role may Query
        RequestsTable in REQ# partitions only. Without the table configured: none (differential photometry)."""
        if not self.requests_table:
            return []
        items = self._query("pk = :pk AND begins_with(sk, :p)", {":pk": req_pk(self.request_id), ":p": "COMP#"},
                            table=self.requests_table)
        return [self._plain(i) for i in items]

    def photometry_begin(self, run: int) -> bool:
        at = self.clock()
        return self._update(
            "SET photometryStatus = :running, photometryRun = :run, photometryStartedAt = :at, "
            "photometryProgress = :p REMOVE photometrySummary, photometryAt",
            "#s = :analyzed AND attribute_exists(photometryCase)",
            {":running": "running", ":run": run, ":at": at, ":analyzed": "analyzed",
             ":p": {"series": 0, "seriesDone": 0, "frames": 0, "framesDone": 0}},
        )

    def photometry_progress(self, run: int, progress: dict[str, int]) -> bool:
        return self._update(
            "SET photometryProgress = :p", "#s = :analyzed AND photometryRun = :run AND photometryStatus = :running",
            {":p": dict(progress), ":analyzed": "analyzed", ":run": run, ":running": "running"},
        )

    def photometry_rows(self, run: int) -> list[dict[str, Any]]:
        """The PHOT# rows of analysis run RUN (a re-run's photometry overwrites the same keys; rows left from an
        earlier run with more frames are skipped)."""
        items = self._prefix(phot_prefix(self.key), projection="#r, #n", names={"#r": "row", "#n": "run"})
        return [json.loads(i["row"]["S"]) for i in items if i.get("run", {}).get("N") == str(run)]

    def put_photometry_rows(self, run: int, series: int, rows: list[dict[str, Any]]) -> None:
        at = self.clock()
        for row in rows:
            item = {
                "pk": req_pk(self.request_id), "sk": phot_sk(self.key, series, int(row["n"])),
                "responseId": self.key, "run": run, "writtenAt": at,
                "row": json.dumps(row, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
            }
            self.client.put_item(TableName=self.table, Item={k: self._value(v) for k, v in item.items()})

    def photometry_finish(self, run: int, status: str, result: dict[str, Any]) -> bool:
        at = self.clock()
        return self._update(
            "SET photometryStatus = :st, photometryAt = :at, photometrySummary = :sum",
            "#s = :analyzed AND photometryRun = :run",
            {":st": status, ":at": at, ":analyzed": "analyzed", ":run": run,
             ":sum": json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))},
        )

    def archive_file(self, file_id: str, pointer: dict[str, Any]) -> None:
        """The file item keeps its metadata and points at its member of the archive (design §4)."""
        try:
            self.client.update_item(
                TableName=self.table,
                Key={"pk": {"S": req_pk(self.request_id)}, "sk": {"S": f"{file_prefix(self.key)}{file_id}"}},
                UpdateExpression="SET archive = :a", ConditionExpression="attribute_exists(pk)",
                ExpressionAttributeValues={":a": self._value(pointer)},
            )
        except Exception as err:  # noqa: BLE001 — a file deleted meanwhile (removal) is not an error here
            if not _conditional_failed(err):
                raise

    def archived(self, archive: dict[str, Any]) -> bool:
        at = self.clock()
        return self._update(
            "SET #s = :archived, archivedAt = :at, updatedAt = :at, archive = :a",
            "#s IN (:analyzed, :failed)",
            {":archived": "archived", ":analyzed": "analyzed", ":failed": "analysis-failed", ":at": at,
             ":a": archive},
        )


# ------------------------------------------------------------------------------------------ hints


def _norm(name: str) -> str:
    return re.sub(r"[\s_\-.]+", "", name).casefold()


def target_for(group: str | None, targets: list[dict[str, Any]]) -> tuple[float, float] | None:
    """The request target a science group points at (its first part, compared without case, spaces, `_ - .`); with
    one target, that one; otherwise none (the solver then falls back to a header WCS, if any)."""
    usable = [t for t in targets if isinstance(t, dict) and t.get("raDeg") is not None and t.get("decDeg") is not None]
    if group:
        wanted = _norm(group.split("/")[0])
        for t in usable:
            if wanted and _norm(str(t.get("name", ""))) == wanted:
                return float(t["raDeg"]), float(t["decDeg"])
    if len(usable) == 1:
        return float(usable[0]["raDeg"]), float(usable[0]["decDeg"])
    return None


def scale_of(response: dict[str, Any]) -> float | None:
    """The committed train's image scale (″/px), from the response's train summary snapshot."""
    train = response.get("trainSummary")
    value = train.get("imageScaleArcsecPerPx") if isinstance(train, dict) else None
    try:
        scale = float(value) if value is not None else None
    except (TypeError, ValueError):
        return None
    return scale if scale and scale > 0 else None


# ------------------------------------------------------------------------------------------ the run


class Interrupted(Exception):
    """A SIGTERM arrived; the run stopped between units."""


@dataclass
class Run:
    store: Store
    s3: Any
    bucket: str
    scratch: Path
    solver: astap.SolverConfig | None = astap.SolverConfig()
    stopping: Callable[[], bool] = lambda: False
    log: Callable[[dict[str, Any]], None] = lambda event: print(json.dumps(event), flush=True)
    sleep: Callable[[float], None] = time.sleep

    def analyze(self) -> int:
        response = self.store.response()
        status = response.get("status") if response else None
        if status not in ("submitted", "analyzing"):
            self.log({"event": "analyze", "outcome": "nothing-to-do", "status": status})
            return 0
        if not self.store.begin():
            self.log({"event": "analyze", "outcome": "nothing-to-do", "status": "changed"})
            return 0
        targets = response.get("analysisTargets") or []
        scale = scale_of(response)
        files = sorted(self.store.files(), key=lambda f: str(f.get("id")))
        done = self.store.done_units()
        written, files_done, resumed = 0, 0, len(done)
        try:
            for f in files:
                file_id = str(f["id"])
                context = analyze.Context(target=target_for(f.get("group"), targets) if f.get("category") in (
                    "science", ZIP_CATEGORY) else None, scale_arcsec=scale, solver=self.solver, scratch=self.scratch)
                for unit, rows in self._units(f, context, done):
                    self.store.put_rows(file_id, unit, rows)
                    written += len(rows)
                    if not self.store.progress(len(files), files_done, written):
                        self.log({"event": "analyze", "outcome": "stopped", "status": "changed"})
                        return 0
                    if self.stopping():
                        raise Interrupted
                files_done += 1
                self.store.progress(len(files), files_done, written)
                if self.stopping():
                    raise Interrupted
        except Interrupted:
            self.log({"event": "analyze", "outcome": "interrupted", "rows": written, "filesDone": files_done})
            return EXIT_INTERRUPTED
        # The flags and completeness need the whole set (quality.py, §3.3): applied to every row, a resumed run's
        # included, then written back so the rows carry them; a re-run recomputes them from scratch (idempotent).
        rows = quality.apply(self.store.rows())
        self.store.replace_rows(rows)
        result = summary.summarize(rows)
        finished = self.store.finish(result, len(files), len(rows))
        self.log({"event": "analyze", "outcome": "analyzed" if finished else "status-changed", "files": len(files),
                  "rows": len(rows), "written": written, "resumedUnits": resumed, "failed": result["failed"],
                  "skipped": result["skipped"]})
        return 0

    def _units(self, f: dict[str, Any], context: analyze.Context,
               done: set[tuple[str, int]]) -> Iterable[tuple[int, list[dict[str, Any]]]]:
        file_id, name, size = str(f["id"]), str(f.get("name", "")), int(f.get("bytes", 0))
        if f.get("category") == ZIP_CATEGORY:
            from .zipstream import S3RangeReader

            reader = S3RangeReader(self.s3, self.bucket, str(f["s3Key"]), size=size)
            yield from analyze.zip_units(reader, size, file_id=file_id, context=context, scratch=self.scratch,
                                         skip=lambda unit: (file_id, unit) in done)
            return
        if (file_id, 0) in done:
            return
        category = f.get("category") if f.get("category") in analyze.CATEGORIES else None
        row = analyze.base_row(file_id, name, group=f.get("group") or None)
        if size > MAX_FILE_BYTES:
            yield 0, [analyze.not_analyzed(row, "too-large", "The file is larger than 40 GB.")]
            return
        with tempfile.TemporaryDirectory(prefix="file-", dir=self.scratch) as tmp:
            # The stored name is never used on the file system; the reader is chosen by NAME's extension.
            dest = Path(tmp) / "data"
            digest = self._download(str(f["s3Key"]), dest)
            if digest is None:
                yield 0, [analyze.not_analyzed(row, "unreadable", "The file could not be read from storage.")]
                return
            yield 0, analyze.analyze_file(dest, file_id=file_id, name=name, context=context,
                                          group=f.get("group") or None, category=category, sha256=digest,
                                          master=bool(f.get("master")))

    def _download(self, key: str, dest: Path) -> str | None:
        """Streams the object to DEST and returns its SHA-256; None when every attempt failed."""
        for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
            digest = hashlib.sha256()
            try:
                body = self.s3.get_object(Bucket=self.bucket, Key=key)["Body"]
                with open(dest, "wb") as out:
                    while chunk := body.read(DOWNLOAD_CHUNK):
                        digest.update(chunk)
                        out.write(chunk)
                return digest.hexdigest()
            except Exception as err:  # noqa: BLE001 — any read failure is retried, then becomes a row (design §8)
                self.log({"event": "analyze", "download": "failed", "attempt": attempt, "error": type(err).__name__})
                dest.unlink(missing_ok=True)
                if attempt < DOWNLOAD_ATTEMPTS:
                    self.sleep(2.0 ** attempt)
        return None


# ------------------------------------------------------------------------------------------ main


def _env(name: str, pattern: re.Pattern[str] | None = None) -> str:
    value = os.environ.get(name, "")
    if not value or (pattern and not pattern.fullmatch(value)):
        raise SystemExit(f"{name} is missing or invalid")
    return value


def check() -> int:
    import astropy
    import boto3
    import numpy

    print(json.dumps({"check": "ok", "python": sys.version.split()[0], "numpy": numpy.__version__,
                      "astropy": astropy.__version__, "boto3": boto3.__version__}))
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="frame_analysis.task", description="The analysis image's tasks.")
    ap.add_argument("command", choices=("analyze", "photometry", "archive", "check"))
    args = ap.parse_args(argv)
    if args.command == "check":
        return check()
    request_id, key = _env("REQUEST_ID", ID), _env("RESPONSE_ID", ID)
    bucket, table = _env("OBSERVATIONS_BUCKET"), _env("RESPONSES_TABLE")
    stop = {"requested": False}

    def on_term(signum: int, frame: Any) -> None:
        stop["requested"] = True

    signal.signal(signal.SIGTERM, on_term)
    import boto3
    from botocore.config import Config

    config = Config(retries={"mode": "standard", "max_attempts": 5})
    if args.command == "photometry":
        return run_photometry(request_id, key, bucket, table, os.environ.get("REQUESTS_TABLE") or None,
                              boto3.client("dynamodb", config=config), boto3.client("s3", config=config),
                              lambda: stop["requested"])
    if args.command == "archive":
        return run_archive(request_id, key, bucket, table, boto3.client("dynamodb", config=config),
                           boto3.client("s3", config=config), lambda: stop["requested"])
    try:
        with tempfile.TemporaryDirectory(prefix="analyze-", dir=os.environ.get("SCRATCH_DIR") or None) as scratch:
            run = Run(store=DynamoStore(boto3.client("dynamodb", config=config), table, request_id, key),
                      s3=boto3.client("s3", config=config), bucket=bucket, scratch=Path(scratch),
                      stopping=lambda: stop["requested"])
            return run.analyze()
    except Exception as err:  # noqa: BLE001 — the class name only: messages may hold keys or names (§6)
        print(json.dumps({"event": "analyze", "outcome": "error", "error": type(err).__name__}), flush=True)
        return 1


def run_photometry(request_id: str, key: str, bucket: str, table: str, requests_table: str | None, dynamodb: Any,
                   s3: Any, stopping: Callable[[], bool], log: Callable[[dict[str, Any]], None] | None = None,
                   solver: astap.SolverConfig | None = astap.SolverConfig()) -> int:
    """The photometry command (frame_analysis.photometry_task): exit 0 when done (or nothing to do), 3 when
    interrupted (Step Functions retries; the run starts over and rewrites the same rows), 1 on failure."""
    from . import photometry_task

    emit = log or (lambda event: print(json.dumps(event), flush=True))
    store = DynamoStore(dynamodb, table, request_id, key, requests_table=requests_table)
    try:
        with tempfile.TemporaryDirectory(prefix="photometry-", dir=os.environ.get("SCRATCH_DIR") or None) as scratch:
            fetch = Run(store=store, s3=s3, bucket=bucket, scratch=Path(scratch), log=emit)
            run = photometry_task.PhotometryRun(store=store, s3=s3, bucket=bucket, scratch=Path(scratch),
                                                download=fetch._download, solver=solver, stopping=stopping,
                                                log=emit)
            return run.run()
    except Exception as err:  # noqa: BLE001 — the class name only: messages may hold keys or names (§6)
        emit({"event": "photometry", "outcome": "error", "error": type(err).__name__})
        return 1


def run_archive(request_id: str, key: str, bucket: str, table: str, dynamodb: Any, s3: Any,
                stopping: Callable[[], bool], log: Callable[[dict[str, Any]], None] | None = None) -> int:
    """The archive command: exit 0 when archived (or nothing to do), 3 when interrupted, 1 on failure (the upload
    aborted, the originals untouched)."""
    from . import archive

    emit = log or (lambda event: print(json.dumps(event), flush=True))
    archiver = archive.Archiver(store=DynamoStore(dynamodb, table, request_id, key), s3=s3, bucket=bucket,
                                request_id=request_id, key=key, clock=now_iso, stopping=stopping, log=emit)
    try:
        return archiver.run()
    except archive.Interrupted:
        emit({"event": "archive", "outcome": "interrupted"})
        return EXIT_INTERRUPTED
    except archive.ArchiveError as err:
        emit({"event": "archive", "outcome": "error", "error": str(err)})
        return 1
    except Exception as err:  # noqa: BLE001 — the class name only: messages may hold keys or names (§6)
        emit({"event": "archive", "outcome": "error", "error": type(err).__name__})
        return 1


if __name__ == "__main__":
    sys.exit(main())
