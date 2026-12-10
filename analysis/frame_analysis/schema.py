# SPDX-License-Identifier: Apache-2.0
"""The results schema, read from analysis.schema.json: a copy of shared/responses/analysis.ts's JSON Schema
(kept current by shared/test/responses-analysis.test.ts). A small validator for the subset of JSON Schema
2020-12 that file uses (type, enum, const, $ref, anyOf, properties, required, additionalProperties, items,
minimum, maximum, minLength, maxLength, pattern), so every row and summary is checked before it is written
without another dependency."""
from __future__ import annotations

import json
import math
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

SCHEMA_PATH = Path(__file__).resolve().parent / "analysis.schema.json"


@lru_cache(maxsize=1)
def schema() -> dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def schema_version() -> int:
    return int(schema()["x-schemaVersion"])


def csv_columns() -> list[str]:
    return list(schema()["x-csvColumns"])


class SchemaError(ValueError):
    pass


_TYPES = {
    "object": lambda v: isinstance(v, dict),
    "array": lambda v: isinstance(v, list),
    "string": lambda v: isinstance(v, str),
    "boolean": lambda v: isinstance(v, bool),
    "null": lambda v: v is None,
    "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
    "number": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v),
}


def validate(value: Any, definition: str = "document") -> None:
    """Raises SchemaError naming the first path that does not match $defs[definition]."""
    _check(value, {"$ref": f"#/$defs/{definition}"}, definition)


def _resolve(ref: str) -> dict[str, Any]:
    if not ref.startswith("#/$defs/"):
        raise SchemaError(f"unsupported $ref {ref}")
    return schema()["$defs"][ref.removeprefix("#/$defs/")]


def _check(v: Any, s: dict[str, Any], path: str) -> None:
    if "$ref" in s:
        _check(v, _resolve(s["$ref"]), path)
    if "anyOf" in s:
        for alt in s["anyOf"]:
            try:
                _check(v, alt, path)
                break
            except SchemaError:
                continue
        else:
            raise SchemaError(f"{path}: matches none of the alternatives")
    if "const" in s and not _same(v, s["const"]):
        raise SchemaError(f"{path}: must be {s['const']!r}")
    if "enum" in s and not any(_same(v, e) for e in s["enum"]):
        raise SchemaError(f"{path}: {v!r} is not one of {s['enum']}")
    if "type" in s:
        types = s["type"] if isinstance(s["type"], list) else [s["type"]]
        if not any(_TYPES[t](v) for t in types):
            raise SchemaError(f"{path}: {type(v).__name__} is not {'/'.join(types)}")
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        if "minimum" in s and v < s["minimum"]:
            raise SchemaError(f"{path}: {v} < {s['minimum']}")
        if "maximum" in s and v > s["maximum"]:
            raise SchemaError(f"{path}: {v} > {s['maximum']}")
    if isinstance(v, str):
        if "minLength" in s and len(v) < s["minLength"]:
            raise SchemaError(f"{path}: shorter than {s['minLength']}")
        if "maxLength" in s and len(v) > s["maxLength"]:
            raise SchemaError(f"{path}: longer than {s['maxLength']}")
        if "pattern" in s and not re.search(s["pattern"], v):
            raise SchemaError(f"{path}: does not match {s['pattern']}")
    if isinstance(v, dict):
        props = s.get("properties", {})
        for key in s.get("required", []):
            if key not in v:
                raise SchemaError(f"{path}: missing {key}")
        if s.get("additionalProperties") is False:
            extra = sorted(set(v) - set(props))
            if extra:
                raise SchemaError(f"{path}: unexpected {', '.join(extra)}")
        for key, sub in props.items():
            if key in v:
                _check(v[key], sub, f"{path}.{key}")
    if isinstance(v, list) and "items" in s:
        for i, item in enumerate(v):
            _check(item, s["items"], f"{path}[{i}]")


def _same(a: Any, b: Any) -> bool:
    return a == b and type(a) is type(b) or (a is None and b is None) or (
        isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool)
        and not isinstance(b, bool) and a == b)
