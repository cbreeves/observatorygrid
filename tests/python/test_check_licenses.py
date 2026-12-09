# SPDX-License-Identifier: Apache-2.0
"""tools/check_licenses.py: SPDX evaluation, Python metadata mapping, exceptions, and the CLI against a
scratch npm package (no network: a fake license checker prints the JSON)."""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import check_licenses as cl  # noqa: E402

ALLOWED, NOTES = cl.load_allowed()
FROM_RULE_1 = ["Apache-2.0", "MIT", "MIT-0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Zlib",
               "Python-2.0", "CC0-1.0", "Unlicense", "BlueOak-1.0.0", "MPL-2.0"]
BSD3 = ("Redistribution and use in source and binary forms, with or without modification, are permitted "
        "provided that ... Neither the name of the copyright holder nor the names of its contributors may "
        "be used to endorse or promote products")


def ok(expr):
    return cl.evaluate(cl.parse(expr), ALLOWED)[0]


class AllowList(unittest.TestCase):
    def test_matches_claude_md_rule_1(self):
        self.assertEqual(sorted(ALLOWED.values()), sorted(FROM_RULE_1))
        self.assertIn("unmodified", NOTES["MPL-2.0"])

    def test_exceptions_file_is_complete(self):
        for e in cl.load_exceptions():
            self.assertTrue(e["reason"].strip() and e["version"] and e["declared"] and e["license"], e)


class Spdx(unittest.TestCase):
    def test_single_ids(self):
        self.assertTrue(ok("MIT"))
        self.assertTrue(ok("apache-2.0"))  # ids compare case-insensitively
        self.assertFalse(ok("GPL-3.0-only"))
        self.assertFalse(ok("GPL-2.0+"))
        self.assertFalse(ok("CC-BY-3.0"))

    def test_or_needs_one_allowed_branch(self):
        self.assertTrue(ok("GPL-2.0-or-later OR MIT"))
        self.assertTrue(ok("(Apache-2.0 OR GPL-3.0)"))
        self.assertFalse(ok("GPL-2.0 OR AGPL-3.0"))

    def test_and_needs_every_part(self):
        self.assertTrue(ok("MIT AND BSD-3-Clause"))
        self.assertFalse(ok("MIT AND CC-BY-3.0"))
        self.assertFalse(ok("(MIT AND CC-BY-3.0)"))

    def test_precedence_and_nesting(self):
        self.assertTrue(ok("MPL-2.0 AND (Apache-2.0 OR MIT)"))
        self.assertFalse(ok("GPL-3.0 AND (Apache-2.0 OR MIT)"))
        self.assertTrue(ok("GPL-3.0 AND LGPL-2.1 OR MIT"))  # AND binds tighter than OR

    def test_with_exception_is_its_own_term(self):
        self.assertFalse(ok("Apache-2.0 WITH LLVM-exception"))
        self.assertTrue(ok("Apache-2.0 WITH LLVM-exception OR MIT"))

    def test_relied_on_licenses_reported_for_notes(self):
        self.assertEqual(cl.evaluate(cl.parse("MPL-2.0 AND MIT"), ALLOWED), (True, {"MPL-2.0", "MIT"}))
        self.assertEqual(cl.evaluate(cl.parse("GPL-3.0 OR MPL-2.0"), ALLOWED), (True, {"MPL-2.0"}))

    def test_malformed(self):
        for bad in ("", "MIT AND", "(MIT", "MIT)", "MIT OR OR ISC", "Apache 2.0 / MIT", "MIT WITH"):
            with self.subTest(bad=bad), self.assertRaises(cl.LicenseError):
                cl.parse(bad)


class PythonMetadata(unittest.TestCase):
    def lic(self, expression="UNKNOWN", meta="UNKNOWN", classifier="UNKNOWN", text=""):
        return cl.python_license({"License-Expression": expression, "License-Metadata": meta,
                                  "License-Classifier": classifier}, text)

    def test_expression_wins(self):
        self.assertEqual(self.lic("Apache-2.0 OR BSD-2-Clause", "GPL", "GNU General Public License (GPL)"),
                         "Apache-2.0 OR BSD-2-Clause")

    def test_metadata_aliases_and_spdx(self):
        self.assertEqual(self.lic(meta="MIT License"), "MIT")
        self.assertEqual(self.lic(meta="Apache License 2.0"), "Apache-2.0")
        self.assertEqual(self.lic(meta="PSFL"), "PSF-2.0")
        self.assertEqual(self.lic(meta="MPL-2.0 AND MIT"), "MPL-2.0 AND MIT")

    def test_declared_spdx_metadata_is_not_overridden_by_classifiers(self):
        self.assertEqual(self.lic(meta="GPL-3.0-only", classifier="MIT License"), "GPL-3.0-only")

    def test_classifiers_all_must_hold(self):
        self.assertEqual(self.lic(classifier="MIT License"), "MIT")
        self.assertEqual(self.lic(classifier="Apache Software License; MIT License", text="Apache License Version 2.0"),
                         "Apache-2.0 AND MIT")
        self.assertEqual(self.lic(meta="Artistic License", classifier="Artistic License; GNU General Public License (GPL)"),
                         cl.UNKNOWN)
        self.assertEqual(self.lic(meta="Dual License", classifier="Freely Distributable; MIT License"), cl.UNKNOWN)

    def test_family_names_need_the_license_text(self):
        self.assertEqual(self.lic(meta="BSD"), cl.UNKNOWN)
        self.assertEqual(self.lic(meta="BSD", text=BSD3), "BSD-3-Clause")
        self.assertEqual(self.lic(classifier="BSD License", text=BSD3), "BSD-3-Clause")
        self.assertEqual(self.lic(classifier="Apache Software License"), cl.UNKNOWN)
        self.assertEqual(self.lic(classifier="Apache Software License", text="Apache License, Version 1.1"), cl.UNKNOWN)

    def test_from_text(self):
        two = "Redistribution and use in source and binary forms ... 1. ... 2. ... THIS SOFTWARE IS PROVIDED"
        self.assertEqual(cl.from_text("bsd", two), "BSD-2-Clause")
        self.assertEqual(cl.from_text("bsd", BSD3), "BSD-3-Clause")
        self.assertEqual(cl.from_text("bsd", BSD3 + " All advertising materials mentioning"), "BSD-4-Clause")
        self.assertIsNone(cl.from_text("bsd", BSD3 + " GNU General Public License"))
        self.assertIsNone(cl.from_text("bsd", "All rights reserved."))

    def test_license_text_reads_dist_info_in_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "some_pkg-1.0.dist-info"
            (dist / "licenses").mkdir(parents=True)
            (dist / "LICENSE.txt").write_text("first")
            (dist / "licenses" / "NOTICE").write_text("second")
            (dist / "licenses" / "AUTHORS.md").write_text("not a license")
            (dist / "METADATA").write_text("not a license")
            self.assertEqual(cl.license_text(Path(tmp), "Some-Pkg", "1.0"), "first\nsecond")
            self.assertEqual(cl.license_text(Path(tmp), "some-pkg", "2.0"), "")


class Check(unittest.TestCase):
    EXC = [{"ecosystem": "python", "package": "ply", "version": "3.11", "declared": "UNKNOWN",
            "license": "BSD-3-Clause", "reason": "header"}]

    def pkg(self, name, lic, version="1.0", eco="npm"):
        return cl.Package(eco, "x", name, version, lic)

    def test_failures_notes_and_exceptions(self):
        failures, notes, unused = cl.check(
            [self.pkg("a", "MIT"), self.pkg("b", "GPL-3.0"), self.pkg("c", cl.UNKNOWN),
             self.pkg("d", "MPL-2.0"), self.pkg("e", "MIT AND ("), self.pkg("ply", cl.UNKNOWN, "3.11", "python")],
            ALLOWED, NOTES, self.EXC)
        self.assertEqual(len(failures), 3)
        self.assertIn("npm b@1.0 (x): GPL-3.0 is not on", failures[0])
        self.assertIn("unknown or missing", failures[1])
        self.assertIn("unexpected end of", failures[2])
        self.assertEqual(notes, ["npm d@1.0 (x): MPL-2.0, allowed as an unmodified dependency only"])
        self.assertEqual(unused, [])

    def test_exception_needs_same_version_and_declared_license(self):
        for p in (self.pkg("ply", cl.UNKNOWN, "3.12", "python"), self.pkg("ply", "GPL-3.0", "3.11", "python"),
                  self.pkg("ply", cl.UNKNOWN, "3.11", "npm")):
            with self.subTest(p=p):
                failures, _, unused = cl.check([p], ALLOWED, NOTES, self.EXC)
                self.assertEqual(len(failures), 1)
                self.assertEqual(len(unused), 1)

    def test_exception_without_reason_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.json"
            path.write_text(json.dumps({"exceptions": [dict(self.EXC[0], reason="")]}))
            with self.assertRaises(SystemExit):
                cl.load_exceptions(path)


class NpmCli(unittest.TestCase):
    """The CLI on a scratch package.json, with a stand-in for license-checker-rseidelsohn."""

    def run_cli(self, deps: dict) -> tuple[int, str]:
        with tempfile.TemporaryDirectory() as tmp:
            pkg = Path(tmp)
            (pkg / "package.json").write_text(json.dumps({"name": "scratch", "version": "0.0.0"}))
            (pkg / "node_modules").mkdir()
            report = {"scratch@0.0.0": {"licenses": "UNLICENSED"}, **deps}
            fake = pkg / "fake-checker"
            fake.write_text(f"#!/bin/sh\ncat <<'EOF'\n{json.dumps(report)}\nEOF\n")
            os.chmod(fake, 0o755)
            real = cl.npm_packages
            out = io.StringIO()
            with mock.patch.object(cl, "npm_packages", lambda d: real(d, checker=[str(fake)])), redirect_stdout(out):
                rc = cl.main(["--npm", str(pkg)])
            return rc, out.getvalue()

    def test_gpl_dependency_fails(self):
        rc, out = self.run_cli({"left-pad@1.3.0": {"licenses": "WTFPL"}, "copyleft@2.0.0": {"licenses": "GPL-3.0"},
                                "fine@1.0.0": {"licenses": "MIT"}})
        self.assertEqual(rc, 1)
        self.assertIn("copyleft@2.0.0", out)
        self.assertIn("left-pad@1.3.0", out)
        self.assertNotIn("fine@1.0.0", out)

    def test_guessed_missing_and_array_licenses(self):
        rc, out = self.run_cli({"guessed@1.0.0": {"licenses": "MIT*"}, "none@1.0.0": {},
                                "both@1.0.0": {"licenses": ["MIT", "Apache-2.0"]}})
        self.assertEqual(rc, 1)
        self.assertIn("guessed@1.0.0", out)
        self.assertIn("none@1.0.0", out)
        self.assertNotIn("both@1.0.0", out)

    def test_clean_tree_passes(self):
        rc, out = self.run_cli({"a@1.0.0": {"licenses": "(MIT OR GPL-3.0)"}, "b@1.0.0": {"licenses": "ISC"}})
        self.assertEqual(rc, 0, out)
        self.assertIn("licenses: 2 npm + 0 python packages OK", out)


if __name__ == "__main__":
    unittest.main()
