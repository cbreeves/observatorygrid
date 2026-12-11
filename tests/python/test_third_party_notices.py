# SPDX-License-Identifier: Apache-2.0
"""Tests of the third-party notices generator (tools/third-party-notices.mjs) and its CI check
(tools/check_notices.py), T-123. The generator runs through its CLI with Node (a CI prerequisite)."""
from __future__ import annotations

import json
import os
import shutil
import subprocess  # nosec B404: runs node on the repository's own script
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

import check_notices  # noqa: E402

GENERATOR = ROOT / "tools" / "third-party-notices.mjs"
NODE = shutil.which("node") or "node"  # tools/ci.sh checks that Node is installed
MIT = "MIT License\n\nCopyright (c) 2020 Jane Example\n\nPermission is hereby granted, free of charge, ..."


def package(root: Path, name: str, version: str, license: str, files: dict[str, str]) -> Path:
    d = root / "node_modules" / name
    d.mkdir(parents=True)
    (d / "package.json").write_text(json.dumps({"name": name, "version": version, "license": license,
                                                "repository": f"github:example/{name.split('/')[-1]}"}))
    for f, text in files.items():
        (d / f).parent.mkdir(parents=True, exist_ok=True)
        (d / f).write_text(text)
    return d


class Repo(unittest.TestCase):
    """A temporary repository with an api/dist bundle, its modules and node_modules."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.api = self.tmp / "api"
        self.lists = self.tmp / "build" / "notices"
        self.mit = package(self.api, "left-pad", "1.3.0", "MIT", {"LICENSE": MIT, "index.js": "x"})
        self.scoped = package(self.api, "@scope/apache", "2.0.0", "Apache-2.0",
                              {"LICENSE.txt": "Apache License\nVersion 2.0", "NOTICE": "Copyright 2019 Example Corp.",
                               "dist/a.js": "x", "dist/b.js": "y"})
        self.comment = package(self.api, "commented", "0.1.0", "ISC",
                               {"index.js": "/*! @license ISC\n * Copyright (c) 2021 Someone\n * Permission to use ... */\nx"})
        self.mpl = package(self.api, "mozilla-thing", "3.1.0", "MPL-2.0", {"LICENSE": "Mozilla Public License Version 2.0"})
        nested = self.mit / "node_modules" / "inner"
        nested.mkdir(parents=True)
        (nested / "package.json").write_text(json.dumps({"name": "inner", "version": "0.0.1", "license": "BSD-3-Clause"}))
        (nested / "LICENSE").write_text("BSD 3-Clause License\n\nCopyright (c) 2018, Inner Authors")
        (nested / "i.js").write_text("z")
        self.modules = ["src/handlers/x.ts", "node_modules/left-pad/index.js", "node_modules/@scope/apache/dist/a.js",
                        "node_modules/@scope/apache/dist/b.js", "node_modules/commented/index.js",
                        "node_modules/mozilla-thing/index.js", "node_modules/left-pad/node_modules/inner/i.js",
                        "virtual:helper"]
        self.bundle = self.api / "dist" / "x"
        self.bundle.mkdir(parents=True)
        (self.bundle / "index.mjs").write_text("bundle")
        self.notices = self.bundle / "THIRD-PARTY-NOTICES.txt"

    def generate(self, modules=None) -> subprocess.CompletedProcess:
        env = {**os.environ, "OG_NOTICES_LIST_DIR": str(self.lists)}
        return subprocess.run(  # nosec B603: fixed node invocation of the repository's script
            [NODE, str(GENERATOR), "--id", "api-x", "--title", "test bundle", "--out", str(self.notices),
             "--base", str(self.api), *(self.modules if modules is None else modules)],
            env=env, capture_output=True, text=True, check=False)


class GeneratorTest(Repo):
    def test_every_package_with_its_licence_text(self):
        r = self.generate()
        self.assertEqual(r.returncode, 0, r.stderr)
        text = self.notices.read_text()
        for entry in ("left-pad@1.3.0", "@scope/apache@2.0.0", "commented@0.1.0", "mozilla-thing@3.1.0", "inner@0.0.1"):
            self.assertIn(f"\n{entry}\n", text)
        self.assertIn("Packages (5):", text)
        self.assertIn("Permission is hereby granted", text)
        self.assertIn("BSD 3-Clause License", text)
        self.assertIn("Apache License\nVersion 2.0", text)
        self.assertIn("-- NOTICE --\nCopyright 2019 Example Corp.", text)
        self.assertIn("Copyright (c) 2021 Someone", text)  # from the /*! @license */ comment
        self.assertIn("  Copyright (c) 2020 Jane Example", text)  # copyright line under the package
        self.assertIn("  Source: https://github.com/example/left-pad", text)
        self.assertIn("Source code form: unmodified; available from https://github.com/example/mozilla-thing", text)
        self.assertNotIn("Source code form", text.split("left-pad@1.3.0")[2].split("=" * 78)[0])

    def test_same_text_is_written_once(self):
        package(self.api, "left-pad-2", "1.0.0", "MIT", {"LICENSE": MIT, "i.js": "x"})
        r = self.generate([*self.modules, "node_modules/left-pad-2/i.js"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.notices.read_text().count("Permission is hereby granted"), 1)

    def test_module_list_for_the_check(self):
        self.assertEqual(self.generate().returncode, 0)
        data = json.loads((self.lists / "api-x.json").read_text())
        self.assertEqual(Path(data["notices"]), self.notices)
        self.assertIn(str(self.api / "node_modules" / "left-pad" / "index.js"), data["modules"])
        self.assertNotIn("virtual:helper", data["modules"])

    def test_missing_licence_text_fails(self):
        package(self.api, "bare", "1.0.0", "MIT", {"i.js": "/* no licence here */"})
        r = self.generate([*self.modules, "node_modules/bare/i.js"])
        self.assertEqual(r.returncode, 1)
        self.assertIn("bare@1.0.0", r.stderr)
        self.assertIn("overrides.json", r.stderr)
        self.assertFalse(self.notices.exists())

    def test_override_from_the_repository(self):
        # @aws-sdk/nested-clients is in tools/third-party-notices/overrides.json (it ships no LICENSE).
        package(self.api, "@aws-sdk/nested-clients", "9.9.9", "Apache-2.0", {"i.js": "x"})
        r = self.generate([*self.modules, "node_modules/@aws-sdk/nested-clients/i.js"])
        self.assertEqual(r.returncode, 0, r.stderr)
        section = self.notices.read_text().split("\n@aws-sdk/nested-clients@9.9.9\n")[1]
        self.assertIn("Apache License", section)


class CheckTest(Repo):
    def setUp(self):
        super().setUp()
        r = self.generate()
        self.assertEqual(r.returncode, 0, r.stderr)

    def errors(self):
        return check_notices.check(self.tmp)[0]

    def test_generated_notices_pass(self):
        self.assertEqual(check_notices.check(self.tmp), ([], 1))

    def test_package_missing_from_notices_fails(self):
        text = self.notices.read_text().replace("\ninner@0.0.1\n", "\n")
        self.notices.write_text(text)
        self.assertEqual(self.errors(), [
            "api-x: inner@0.0.1 is bundled but has no entry with licence text in api/dist/x/THIRD-PARTY-NOTICES.txt"])

    def test_entry_without_licence_text_fails(self):
        sections = self.notices.read_text().split("=" * 78)
        sections = [s.split("-" * 78)[0] + "-" * 78 + "\n\n" if "left-pad@1.3.0" in s else s for s in sections]
        self.notices.write_text(("=" * 78).join(sections))
        self.assertIn("left-pad@1.3.0 is bundled", " ".join(self.errors()))

    def test_missing_module_list_fails(self):
        (self.lists / "api-x.json").unlink()
        self.assertIn("build/notices/api-x.json is missing", self.errors()[0])

    def test_stale_module_list_fails(self):
        os.utime(self.lists / "api-x.json", (1, 1))
        self.assertIn("is older than api/dist/x/index.mjs", self.errors()[0])

    def test_missing_notices_file_fails(self):
        self.notices.unlink()
        self.assertIn("THIRD-PARTY-NOTICES.txt is missing", self.errors()[0])

    def test_site_bundle_is_checked(self):
        site = self.tmp / "site" / "dist"
        site.mkdir(parents=True)
        (site / "index.html").write_text("<html>")
        self.assertIn("site: build/notices/site.json is missing (the build did not generate notices)", self.errors())

    def test_no_bundles_fails(self):
        shutil.rmtree(self.api / "dist")
        self.assertIn("no bundles found", self.errors()[0])

    def test_cli(self):
        self.assertEqual(check_notices.main(["--root", str(self.tmp)]), 0)
        self.notices.write_text("empty")
        self.assertEqual(check_notices.main(["--root", str(self.tmp)]), 1)


class PackageDirTest(unittest.TestCase):
    def test_package_dir(self):
        self.assertEqual(check_notices.package_dir("/r/node_modules/a/node_modules/@s/b/x/y.js"),
                         Path("/r/node_modules/a/node_modules/@s/b"))
        self.assertEqual(check_notices.package_dir("/r/node_modules/a/i.js"), Path("/r/node_modules/a"))
        self.assertIsNone(check_notices.package_dir("/r/src/x.ts"))
        self.assertIsNone(check_notices.package_dir("/r/node_modules/@s"))


if __name__ == "__main__":
    unittest.main()
