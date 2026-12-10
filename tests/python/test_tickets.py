# SPDX-License-Identifier: Apache-2.0
"""Tests for tools/tickets/tickets.py (run: python3 -m unittest discover tests/python)."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools" / "tickets"))
import tickets as tk  # noqa: E402

TICKET = """---
id: T-007
title: Profile photo upload
milestone: M1 Accounts
status: todo
depends: [T-003, T-005]
size: M
model: opus
human_input: none
---
# T-007: Profile photo upload

status: this line is body text, not frontmatter
"""


class ParseTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / "T-007-profile-photo.md"
        self.path.write_text(TICKET)

    def tearDown(self):
        self.dir.cleanup()

    def test_frontmatter_fields(self):
        t = tk.parse(self.path)
        self.assertEqual(t["id"], "T-007")
        self.assertEqual(t["title"], "Profile photo upload")
        self.assertEqual(t["depends"], ["T-003", "T-005"])
        self.assertEqual(t["model"], "opus")
        self.assertEqual(t["path"], self.path)

    def test_empty_depends(self):
        self.path.write_text(TICKET.replace("[T-003, T-005]", "[]"))
        self.assertEqual(tk.parse(self.path)["depends"], [])

    def test_no_frontmatter_is_not_a_ticket(self):
        self.path.write_text("# just notes\n")
        self.assertIsNone(tk.parse(self.path))

    def test_set_status_changes_only_the_frontmatter(self):
        tk.set_frontmatter_status(self.path, "done")
        text = self.path.read_text()
        self.assertIn("\nstatus: done\n", text)
        self.assertIn("status: this line is body text", text)


class ReadyTest(unittest.TestCase):
    def ts(self, **statuses):
        return {tid: {"id": tid, "status": st, "depends": [], "path": Path("x")}
                for tid, st in statuses.items()}

    def test_ready_needs_todo_done_deps_no_human_and_committed(self):
        ts = self.ts(**{"T-001": "done", "T-002": "todo", "T-003": "todo"})
        ts["T-002"]["depends"] = ["T-001"]
        ts["T-003"]["depends"] = ["T-002"]
        with mock.patch.object(tk, "committed", return_value=True):
            self.assertTrue(tk.is_ready(ts["T-002"], ts))
            self.assertFalse(tk.is_ready(ts["T-003"], ts))   # dependency not done
            self.assertFalse(tk.is_ready(ts["T-001"], ts))   # not todo
            ts["T-002"]["human_input"] = "required"
            self.assertFalse(tk.is_ready(ts["T-002"], ts))
        ts["T-002"]["human_input"] = "none"
        with mock.patch.object(tk, "committed", return_value=False):
            self.assertFalse(tk.is_ready(ts["T-002"], ts))   # worktrees start from HEAD

    def test_unknown_dependency_is_never_done(self):
        ts = self.ts(**{"T-002": "todo"})
        ts["T-002"]["depends"] = ["T-999"]
        with mock.patch.object(tk, "committed", return_value=True):
            self.assertFalse(tk.is_ready(ts["T-002"], ts))


class SchedulerTest(unittest.TestCase):
    def test_runs_launched_elsewhere_are_waited_for(self):
        ts = {"T-001": {"status": "in-progress"}, "T-002": {"status": "in-progress"},
              "T-003": {"status": "todo"}, "T-004": {"status": "done"}}
        self.assertEqual(tk.in_progress_elsewhere(ts, {"T-002": object()}), ["T-001"])
        self.assertEqual(tk.in_progress_elsewhere(ts, {}), ["T-001", "T-002"])

    def test_only_one_scheduler_holds_the_lock(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / ".git").mkdir()
            with mock.patch.object(tk, "ROOT", Path(d)):
                with tk.scheduler_lock() as first:
                    self.assertTrue(first)
                    with tk.scheduler_lock() as second:
                        self.assertFalse(second)
                with tk.scheduler_lock() as again:
                    self.assertTrue(again)


class LinkSharedTest(unittest.TestCase):
    def test_links_missing_tool_dirs_into_an_existing_worktree(self):
        with tempfile.TemporaryDirectory() as d:
            root, wt = Path(d) / "main", Path(d) / "wt"
            (root / "tools" / "bin").mkdir(parents=True)
            (wt / "tools").mkdir(parents=True)
            (wt / "tools" / ".venv").mkdir()  # already there (a real dir): left alone
            with mock.patch.object(tk, "ROOT", root), \
                    mock.patch.object(tk, "SHARED_IGNORED", ["tools/.venv", "tools/bin", "absent/dir"]):
                tk.link_shared(wt)
                tk.link_shared(wt)  # idempotent
            self.assertTrue((wt / "tools" / "bin").is_symlink())
            self.assertEqual((wt / "tools" / "bin").resolve(), (root / "tools" / "bin").resolve())
            self.assertFalse((wt / "tools" / ".venv").is_symlink())
            self.assertFalse((wt / "absent").exists())


class RenderTest(unittest.TestCase):
    def test_tool_use_and_result_lines(self):
        line = '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"description":"Run the gate"}}]}}'
        self.assertEqual(tk.render(line), "🔧 Bash: Run the gate")
        res = tk.render('{"type":"result","subtype":"success","num_turns":3,"duration_ms":120000,'
                        '"total_cost_usd":1.5,"result":"done"}')
        self.assertIn("turns=3", res)
        self.assertIn("cost=$1.50", res)

    def test_non_json_is_shown_short(self):
        self.assertEqual(tk.render("plain text"), "plain text")


class MergeBackCiFixTest(unittest.TestCase):
    """merge_back when tools/ci.sh fails on a combination that merged cleanly. A throwaway repository
    stands in for the main tree; Claude sessions and tools/ci.sh are stubbed, so nothing real runs."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = Path(self.dir.name) / "main"
        self.root.mkdir()
        real_git = tk.git
        # tk.git's default cwd is bound to the real repository: point every call at the throwaway one.
        self.git = lambda *args, cwd=None, check=False: real_git(*args, cwd=cwd or self.root, check=check)
        g = self.git
        g("init", "-q", "-b", "develop", check=True)
        g("config", "user.email", "t@example.test"); g("config", "user.name", "t")
        self.write(self.root, "a.txt", "base\n"); g("add", "."); g("commit", "-qm", "base", check=True)
        self.wt = Path(self.dir.name) / "wt"
        g("worktree", "add", "-q", "-b", "ticket/T-900", str(self.wt), check=True)
        self.write(self.wt, "b.txt", "ticket\n"); g("add", ".", cwd=self.wt); g("commit", "-qm", "ticket", cwd=self.wt, check=True)
        self.write(self.root, "c.txt", "meanwhile\n"); g("add", "."); g("commit", "-qm", "meanwhile", check=True)
        self.patches = [mock.patch.object(tk, "ROOT", self.root), mock.patch.object(tk, "RUNS", self.root / "runs"),
                        mock.patch.object(tk, "git", self.git), mock.patch.object(tk, "link_shared", lambda wt: None)]
        for p in self.patches: p.start()
        self.t = {"id": "T-900", "title": "Test ticket"}
        self.a = mock.Mock(mode="auto", budget=None)

    def tearDown(self):
        for p in self.patches: p.stop()
        self.dir.cleanup()

    @staticmethod
    def write(d, name, text):
        (d / name).write_text(text)

    def run_merge(self, ci_results, session):
        results = iter(ci_results)
        def run_ci(tid, wt):
            log = tk.new_log(tid, "-ci").with_suffix(".log"); log.write_text("ci output\n")
            return next(results), log
        with mock.patch.object(tk, "run_ci", run_ci), mock.patch.object(tk, "claude", session) as claude:
            ok, note = tk.merge_back(self.t, self.wt, "ticket/T-900", self.a, None)
        return ok, note, claude

    def merged(self):
        return self.git("log", "-1", "--format=%s", "develop").stdout.strip() == "Merge T-900: Test ticket"

    def test_clean_merge_and_ci_ok_merges_without_a_session(self):
        session = mock.Mock(side_effect=AssertionError("no session expected"))
        ok, note, _ = self.run_merge([True], session)
        self.assertTrue(ok, note); self.assertTrue(self.merged())

    def test_a_committed_fix_that_passes_ci_is_merged(self):
        def session(prompt, cwd, log, a, model, timeout=None):
            self.assertIn("tools/ci.sh now fails", prompt); self.assertIn("never weaken", prompt)
            self.assertEqual(timeout, tk.MERGE_RESOLVE_TIMEOUT)
            self.write(cwd, "b.txt", "fixed\n"); self.git("commit", "-qam", "fix", cwd=cwd, check=True)
            return 0
        ok, note, claude = self.run_merge([False, True], mock.Mock(side_effect=session))
        self.assertTrue(ok, note); self.assertTrue(self.merged()); self.assertEqual(claude.call_count, 1)
        self.assertEqual((self.root / "b.txt").read_text(), "fixed\n")

    def test_a_fix_that_still_fails_ci_is_not_merged(self):
        def session(prompt, cwd, log, a, model, timeout=None):
            self.write(cwd, "b.txt", "tried\n"); self.git("commit", "-qam", "try", cwd=cwd, check=True)
            return 0
        ok, note, _ = self.run_merge([False, False], mock.Mock(side_effect=session))
        self.assertFalse(ok); self.assertIn("still fails after the fix session", note); self.assertFalse(self.merged())

    def test_a_session_that_commits_nothing_is_not_merged(self):
        ok, note, _ = self.run_merge([False], mock.Mock(return_value=0))
        self.assertFalse(ok); self.assertIn("committed nothing", note); self.assertFalse(self.merged())

    def test_uncommitted_changes_are_not_merged(self):
        def session(prompt, cwd, log, a, model, timeout=None):
            self.write(cwd, "b.txt", "half done\n")
            return 0
        ok, note, _ = self.run_merge([False], mock.Mock(side_effect=session))
        self.assertFalse(ok); self.assertIn("uncommitted changes", note); self.assertFalse(self.merged())

    def test_a_timed_out_session_is_not_merged(self):
        ok, note, _ = self.run_merge([False], mock.Mock(return_value=124))
        self.assertFalse(ok); self.assertIn("timed out", note); self.assertFalse(self.merged())


if __name__ == "__main__":
    unittest.main()
