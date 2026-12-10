#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""ObservatoryGrid ticket runner: list tickets, launch them headless with Claude Code, and monitor runs.

Usage:
  tickets.py status                 board of all tickets
  tickets.py ready                  todo tickets whose dependencies are all done
  tickets.py run T-004 [--bg] [--in-place] [--mode auto] [--model M] [--budget USD] [--force]
  tickets.py next [--bg] ...        run the first ready ticket
  tickets.py parallel [-j 2] [--max N] [--list] [--bg] ...
                                    keep up to -j ready tickets running at once, each in its own
                                    git worktree, merging each back when done
  tickets.py ps                     running tickets
  tickets.py tail T-004 [-f]        readable view of the latest run log
  tickets.py set T-004 todo         manually change a ticket's status (clears runner state)

Each run happens in its own git worktree (.worktrees/T-XXX, branch ticket/T-XXX). When the agent
marks the ticket done, the branch is merged into the main tree's current branch and the worktree is
removed. If the merge conflicts, the base branch is merged into the worktree, a Claude session
resolves the conflicts there (and runs tools/ci.sh), and the merge is retried. If the merge is clean but tools/ci.sh
fails on the combination, one Claude session fixes what the combination broke and CI must pass again before the
merge. Blocked or unfinished runs keep their worktree, and
re-running the ticket resumes in it. --in-place runs in the main tree instead (no parallelism).

The Claude Code CLI is found as $CLAUDE_BIN, then `claude` on PATH, then the newest VS Code extension's
bundled binary.
"""
import argparse, datetime, fcntl, glob, json, os, re, shutil, signal, subprocess, sys, time
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TICKETS = ROOT / "tickets"
RUNS = TICKETS / "runs"
WORKTREES = ROOT / ".worktrees"
SHARED_IGNORED = ["tools/.venv", "tools/bin", "local-infra/.venv"]  # symlinked into worktrees (read-mostly; tools/bin is
# gitleaks from tools/bootstrap-security.sh); node_modules are installed per worktree
STATUSES = ["todo", "in-progress", "done", "blocked", "needs-attention"]
ICON = {"todo": "·", "in-progress": "▶", "done": "✔", "blocked": "✖", "needs-attention": "!"}


# ---------------------------------------------------------------- tickets & runner state
def parse(path):
    m = re.match(r"^---\n(.*?)\n---\n", path.read_text(), re.S)
    if not m:
        return None
    meta = {}
    for line in m.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            meta[k.strip()] = v.strip()
    meta["depends"] = [d.strip() for d in meta.get("depends", "[]").strip("[]").split(",") if d.strip()]
    meta["path"] = path
    return meta


def load():
    """Tickets from the main tree, with runner state (in-progress/blocked/needs-attention) overlaid."""
    out = {}
    for f in sorted(TICKETS.glob("T-*.md")):
        t = parse(f)
        if not t:
            continue
        st = read_state(t["id"])
        if st:
            t["status"] = st["status"]
            t["note"] = st.get("note", "")
        out[t["id"]] = t
    return out


def state_file(tid):
    return RUNS / tid / "state.json"


def pid_alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except (ValueError, TypeError, ProcessLookupError, PermissionError):
        return False


def read_state(tid):
    f = state_file(tid)
    if not f.exists():
        return None
    st = json.loads(f.read_text())
    if st["status"] == "in-progress" and not pid_alive(st.get("pid")):
        st["status"], st["note"] = "needs-attention", "runner process died"
    return st


def write_state(tid, status, **kw):
    state_file(tid).parent.mkdir(parents=True, exist_ok=True)
    st = (read_state(tid) or {}) | {"status": status, "updated": now()} | kw
    # Write a temporary file and rename it over the old one, so a concurrent reader (status, the
    # scheduler, board.py) never sees half a file.
    tmp = state_file(tid).with_name(f"state.json.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(st, indent=1))
    os.replace(tmp, state_file(tid))


def clear_state(tid):
    state_file(tid).unlink(missing_ok=True)


def set_frontmatter_status(path, status):
    text = path.read_text()
    path.write_text(re.sub(r"^status:.*$", f"status: {status}", text, count=1, flags=re.M))


def running(tid):
    st = read_state(tid)
    return st["pid"] if st and st["status"] == "in-progress" else None


def committed(t):
    """Worktrees start from HEAD, so a ticket file that isn't committed yet can't run there."""
    rel = t["path"].relative_to(ROOT).as_posix()
    return git("cat-file", "-e", f"HEAD:{rel}").returncode == 0


def is_ready(t, all_t):
    return (t["status"] == "todo" and t.get("human_input", "none") != "required"
            and all(all_t.get(d, {}).get("status") == "done" for d in t["depends"])
            and committed(t))


def now():
    return datetime.datetime.now().isoformat(timespec="seconds")


# ---------------------------------------------------------------- git helpers
def git(*args, cwd=ROOT, check=False):
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args)} failed:\n{r.stdout}{r.stderr}")
    return r


@contextmanager
def merge_lock():
    lf = open(ROOT / ".git" / "observatorygrid-tickets-merge.lock", "w")
    fcntl.flock(lf, fcntl.LOCK_EX)
    try:
        yield
    finally:
        fcntl.flock(lf, fcntl.LOCK_UN)
        lf.close()


@contextmanager
def scheduler_lock():
    """One scheduler at a time: two would race to launch the same ready ticket. Yields False if
    another scheduler holds the lock (its pid is in the lock file)."""
    path = ROOT / ".git" / "observatorygrid-tickets-scheduler.lock"
    lf = open(path, "a+")
    try:
        fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lf.close()
        yield False
        return
    try:
        lf.seek(0); lf.truncate(); lf.write(str(os.getpid())); lf.flush()
        yield True
    finally:
        fcntl.flock(lf, fcntl.LOCK_UN)
        lf.close()


def other_scheduler_pid():
    try:
        return (ROOT / ".git" / "observatorygrid-tickets-scheduler.lock").read_text().strip() or "?"
    except OSError:
        return "?"


def in_progress_elsewhere(ts, mine):
    """Tickets running that this scheduler didn't launch (a `run --bg`, or an earlier scheduler)."""
    return sorted(tid for tid, t in ts.items() if t["status"] == "in-progress" and tid not in mine)


def base_branch():
    return git("rev-parse", "--abbrev-ref", "HEAD", check=True).stdout.strip()


def ensure_worktree(tid):
    wt, branch = WORKTREES / tid, f"ticket/{tid}"
    if not wt.exists():
        WORKTREES.mkdir(exist_ok=True)
        if git("rev-parse", "--verify", "--quiet", f"refs/heads/{branch}").returncode == 0:
            git("worktree", "add", str(wt), branch, check=True)
        else:
            git("worktree", "add", "-b", branch, str(wt), "HEAD", check=True)
    link_shared(wt)
    return wt, branch


def link_shared(wt):
    """Symlink the main tree's gitignored tool directories into a worktree, where missing. Also called
    before each CI run, so a worktree created before a tool was installed (e.g. tools/bin) still gets it."""
    for rel in SHARED_IGNORED:
        src, dst = ROOT / rel, wt / rel
        if src.exists() and not dst.exists() and not dst.is_symlink():
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.symlink_to(src)


def remove_worktree(tid, branch):
    git("worktree", "remove", "--force", str(WORKTREES / tid))
    git("branch", "-D", branch)


# ---------------------------------------------------------------- claude sessions
def build_prompt(t, worktree):
    rel = t["path"].relative_to(ROOT)
    extra = ""
    resumed = worktree and (git("status", "--porcelain", cwd=worktree).stdout.strip()
                            or git("rev-list", "--count", f"{base_branch()}..HEAD", cwd=worktree).stdout.strip() not in ("", "0"))
    if resumed:
        extra = ("\nThis worktree (branch ticket/" + t["id"] + ") holds work from an earlier run of this ticket that "
                 "was interrupted (e.g. a usage limit or a crash). Start by reviewing it (git status, git diff, "
                 "git log, the ticket's Progress log) and continue from there; don't start over or discard it "
                 "unless it is wrong. Commit on this branch; the runner merges it.")
    elif worktree:
        extra = ("\nYou are in a fresh git worktree on branch ticket/" + t["id"] + ". Gitignored files are not "
                 "present: node_modules/ and dist/ start empty; tools/check.sh and tools/ci.sh run npm ci "
                 "where needed. Commit on this branch; the runner merges it.")
    return (f"Work ticket {t['id']}: {t['title']}.\n"
            f"The ticket file is {rel}. Follow the ticket protocol in CLAUDE.md exactly: "
            f"do only this ticket's scope, run its Verify commands and tools/ci.sh (if it exists), "
            f"update the ticket's status and Progress log, then commit as described." + extra)


def claude_bin():
    """The Claude Code CLI: $CLAUDE_BIN, `claude` on PATH, or the newest VS Code extension's binary."""
    if os.environ.get("CLAUDE_BIN"):
        return os.environ["CLAUDE_BIN"]
    found = shutil.which("claude")
    if found:
        return found
    pattern = os.path.expanduser("~/.vscode/extensions/anthropic.claude-code-*/resources/native-binary/claude")
    bundled = sorted(glob.glob(pattern), key=os.path.getmtime)
    if bundled:
        return bundled[-1]
    sys.exit("Claude Code CLI not found: install it, put `claude` on PATH, or set CLAUDE_BIN")


def claude(prompt, cwd, log, a, model, timeout=None):
    """Run a headless Claude session. With `timeout` (seconds) the session and everything it started
    are killed when it runs out (returns 124), so a stuck tool call can't hold the merge queue."""
    cmd = [claude_bin(), "-p", prompt, "--output-format", "stream-json", "--verbose", "--permission-mode", a.mode]
    if model: cmd += ["--model", model]
    if a.budget: cmd += ["--max-budget-usd", str(a.budget)]
    env = os.environ.copy()
    with open(log, "w") as lf:
        p = subprocess.Popen(cmd, cwd=cwd, stdout=lf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env,
                             start_new_session=True)
        try:
            return p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            print(f"{now()} claude session exceeded {timeout}s; killing it", flush=True)
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
            return 124
        except KeyboardInterrupt:
            os.killpg(p.pid, signal.SIGINT)
            return p.wait()


def new_log(tid, suffix=""):
    d = RUNS / tid
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}{suffix}.jsonl"


MERGE_RESOLVE_TIMEOUT = 45 * 60  # seconds for a conflict-resolution session
CI_TIMEOUT = 90 * 60


def run_ci(tid, wt):
    """tools/ci.sh in the worktree; output saved next to the run logs. Returns (ok, log path)."""
    link_shared(wt)
    log = new_log(tid, "-ci").with_suffix(".log")
    with open(log, "w") as lf:
        try:
            rc = subprocess.run(["tools/ci.sh"], cwd=wt, stdout=lf, stderr=subprocess.STDOUT, timeout=CI_TIMEOUT,
                                env=os.environ | {"CI_VERBOSE": "1"}).returncode  # keep the full output in the saved log
        except subprocess.TimeoutExpired:
            rc = 124
    return rc == 0, log


def merge_back(t, wt, branch, a, model):
    """Merge the ticket branch into the main tree. Returns (ok, note).

    Nothing reaches the base branch untested: the base is merged into the worktree first (Claude
    resolves conflicts, with a timeout), tools/ci.sh must pass on that exact combination, and only
    then is the branch merged into the base, under the merge lock, if the base hasn't moved since.
    If CI fails on a combination that merged cleanly, fix_ci_after_merge gets one fix session.
    CI runs outside the lock so other tickets can merge meanwhile; if the base moved, repeat."""
    tid = t["id"]
    msg = f"Merge {tid}: {t['title']}"
    for attempt in range(1, 4):
        base = base_branch()
        base_head = git("rev-parse", base).stdout.strip()
        r = git("merge", "--no-edit", base, cwd=wt)
        if r.returncode != 0:
            if not git("diff", "--name-only", "--diff-filter=U", cwd=wt).stdout.strip():
                git("merge", "--abort", cwd=wt)
                return False, f"could not merge {base} into worktree: {(r.stdout + r.stderr).strip()[:300]}"
            log = new_log(tid, "-merge")
            print(f"{now()} {tid}: resolving conflicts with {base} (log {log.relative_to(ROOT)})", flush=True)
            prompt = (f"This git worktree (branch {branch}, ticket {tid}) is in the middle of merging {base}, and "
                      f"there are conflicts. Resolve them keeping the intent of both sides (read the ticket file "
                      f"and the conflicting commits), then run tools/ci.sh until it passes and commit the merge. "
                      f"Do not change anything unrelated to the conflicts, except fixing tools/ci.sh failures the "
                      f"merge exposes. Run tools/ci.sh in the foreground (never poll for it with pgrep). "
                      f"If you cannot resolve them, run `git merge --abort` and explain why in your final message.")
            rc = claude(prompt, wt, log, a, model, timeout=MERGE_RESOLVE_TIMEOUT)
            if git("rev-parse", "-q", "--verify", "MERGE_HEAD", cwd=wt).returncode == 0 or \
               git("diff", "--name-only", "--diff-filter=U", cwd=wt).stdout.strip():
                git("merge", "--abort", cwd=wt)
                return False, ("merge conflict resolution timed out" if rc == 124 else
                               "merge conflicts not resolved") + f"; see {log.relative_to(ROOT)}"
        # The base may have moved already (e.g. while conflicts were being resolved): testing this
        # combination would be wasted, since it couldn't be merged. Merge the new base first.
        if git("rev-parse", base).stdout.strip() != base_head:
            print(f"{now()} {tid}: {base} moved before CI started; merging it again (attempt {attempt})", flush=True)
            continue
        print(f"{now()} {tid}: running tools/ci.sh on the branch merged with {base}", flush=True)
        ok, cilog = run_ci(tid, wt)
        if not ok:
            ok, note = fix_ci_after_merge(t, wt, branch, base, cilog, a, model)
            if not ok:
                return False, note
            # The fix took time: if the base moved meanwhile, merge it again and re-test.
            if git("rev-parse", base).stdout.strip() != base_head:
                print(f"{now()} {tid}: {base} moved during the CI fix; merging it again (attempt {attempt})", flush=True)
                continue
        with merge_lock():
            if git("rev-parse", base).stdout.strip() != base_head:
                print(f"{now()} {tid}: {base} moved while CI ran; retrying (attempt {attempt})", flush=True)
                continue
            r3 = git("merge", "--no-ff", "--no-edit", "-m", msg, branch)
            if r3.returncode == 0:
                return True, ""
            git("merge", "--abort")
            return False, f"merge into {base} failed: {(r3.stdout + r3.stderr).strip()[:300]}"
    return False, f"{base_branch()} kept moving during CI; run `tickets.py merge {tid}` to retry"


def fix_ci_after_merge(t, wt, branch, base, cilog, a, model):
    """tools/ci.sh failed on the ticket branch merged with the base, although each passed on its own:
    the two changed different lines that don't fit together (e.g. one made a field required that the
    other's new code doesn't pass). One Claude session, with the same timeout as conflict resolution,
    fixes only what the combination broke and commits; then CI must pass again. Returns (ok, note)."""
    tid = t["id"]
    log = new_log(tid, "-cifix")
    rel_ci = cilog.relative_to(ROOT)
    print(f"{now()} {tid}: tools/ci.sh fails with {base} merged in; fixing (log {log.relative_to(ROOT)})", flush=True)
    head = git("rev-parse", "HEAD", cwd=wt).stdout.strip()
    prompt = (f"This git worktree (branch {branch}, ticket {tid}) has just merged {base} without textual "
              f"conflicts, but tools/ci.sh now fails: the ticket's changes and changes that reached {base} "
              f"meanwhile don't fit together. The failing output is in {rel_ci} (relative to the main tree "
              f"{ROOT}). Read it, the ticket file and the commits on both sides, and fix only what the "
              f"combination broke, keeping the intent of both sides. Follow CLAUDE.md: never weaken, skip or "
              f"delete tests (rule 5); if the failure isn't caused by the merge, or fixing it needs a human, "
              f"change nothing and explain why in your final message. Run tools/ci.sh in the foreground until "
              f"it passes (never poll for it with pgrep), add a short entry to the ticket's Progress log, and "
              f"commit as \"{tid}: fix tools/ci.sh after merging {base}\".")
    rc = claude(prompt, wt, log, a, model, timeout=MERGE_RESOLVE_TIMEOUT)
    rel_log = log.relative_to(ROOT)
    if rc == 124:
        return False, f"tools/ci.sh fails with {base} merged in; the fix session timed out; see {rel_ci} and {rel_log}"
    if git("status", "--porcelain", "--untracked-files=no", cwd=wt).stdout.strip():
        return False, f"tools/ci.sh fails with {base} merged in; the fix session left uncommitted changes; see {rel_log}"
    if git("rev-parse", "HEAD", cwd=wt).stdout.strip() == head:
        return False, f"tools/ci.sh fails with {base} merged in; the fix session committed nothing; see {rel_ci} and {rel_log}"
    print(f"{now()} {tid}: re-running tools/ci.sh after the fix", flush=True)
    ok, cilog2 = run_ci(tid, wt)
    if not ok:
        return False, f"tools/ci.sh still fails after the fix session; see {cilog2.relative_to(ROOT)} and {rel_log}"
    return True, ""


# ---------------------------------------------------------------- commands
def check_runnable(t, ts, force):
    tid = t["id"]
    if running(tid):
        return f"{tid} is already running (pid {running(tid)})"
    if t.get("human_input", "none") == "required" and not force:
        return f"{tid} needs a human (human_input: required). Do it yourself, then `tickets.py set {tid} done`."
    if not force:
        if t["status"] not in ("todo", "needs-attention", "blocked"):
            return f"{tid} status is {t['status']}; use --force to run anyway"
        missing = [d for d in t["depends"] if ts.get(d, {}).get("status") != "done"]
        if missing:
            return f"{tid} depends on unfinished tickets: {', '.join(missing)} (use --force to override)"
    if not committed(t):
        return f"{tid}: {t['path'].relative_to(ROOT)} isn't committed; commit it first (worktrees start from HEAD)"
    return None


def passthrough(a):
    args = ["--mode", a.mode]
    if a.model: args += ["--model", a.model]
    if a.budget: args += ["--budget", str(a.budget)]
    if getattr(a, "in_place", False): args += ["--in-place"]
    return args


def cmd_run(a):
    ts = load()
    t = ts.get(a.id) or sys.exit(f"unknown ticket {a.id}")
    err = check_runnable(t, ts, a.force)
    if err:
        sys.exit(err)
    if not a.in_place and git("rev-parse", "--verify", "--quiet", "HEAD").returncode != 0:
        sys.exit("worktree runs need at least one commit; commit first or use --in-place")

    if a.bg:  # re-launch ourselves detached so the post-run steps (merge, status) still happen
        args = [sys.executable, __file__, "run", a.id, *passthrough(a)] + (["--force"] if a.force else [])
        (RUNS / a.id).mkdir(parents=True, exist_ok=True)
        with open(RUNS / a.id / "runner.out", "a") as out:
            p = subprocess.Popen(args, cwd=ROOT, stdout=out, stderr=out, start_new_session=True)
        print(f"{a.id} started in background (pid {p.pid}). Monitor: tools/tickets/tickets.py tail {a.id} -f")
        return

    tid = a.id
    model = a.model or t.get("model")
    write_state(tid, "in-progress", pid=os.getpid(), started=now(), note="")
    try:
        if a.in_place:
            cwd, wt, branch = ROOT, None, None
        else:
            wt, branch = ensure_worktree(tid)
            cwd = wt
            write_state(tid, "in-progress", worktree=str(wt.relative_to(ROOT)), branch=branch)
        log = new_log(tid)
        print(f"{now()} {tid}: running headless (model: {model or 'default'}, "
              f"{'in place' if a.in_place else f'worktree {wt.relative_to(ROOT)}'}), log {log.relative_to(ROOT)}",
              flush=True)
        rc = claude(build_prompt(t, wt), cwd, log, a, model)

        final = parse(cwd / t["path"].relative_to(ROOT))["status"]
        if final == "done" and wt:
            ok, note = merge_back(t, wt, branch, a, model)
            if ok:
                remove_worktree(tid, branch)
                clear_state(tid)
            else:
                write_state(tid, "needs-attention", note=note)
                final = "needs-attention"
        elif final == "done":
            clear_state(tid)
        elif final == "blocked":
            write_state(tid, "blocked", note="see Progress log" + (f" in {wt.relative_to(ROOT)}" if wt else ""))
        else:
            write_state(tid, "needs-attention", note=f"session ended (exit {rc}) without a final status")
            final = "needs-attention"
    except Exception as e:  # never leave a stale in-progress state behind
        write_state(tid, "needs-attention", note=f"runner error: {e}")
        raise
    print(f"{now()} {tid}: claude exited {rc}; ticket status: {final}", flush=True)


def cmd_next(a):
    ts = load()
    for tid, t in ts.items():
        if is_ready(t, ts) and not running(tid):
            a.id = tid
            return cmd_run(a)
    print("no ready tickets")


def cmd_parallel(a):
    ts = load()
    ready = [tid for tid, t in ts.items() if is_ready(t, ts) and not running(tid)]
    if a.list:
        for tid in ready:
            print(f"{tid}  {ts[tid].get('size', ''):2} {ts[tid].get('model', '-'):7} {ts[tid]['title']}")
        if not ready:
            print("no ready tickets")
        return
    if a.in_place:
        sys.exit("parallel runs need worktrees; --in-place isn't allowed here")
    if git("rev-parse", "--verify", "--quiet", "HEAD").returncode != 0:
        sys.exit("worktree runs need at least one commit")
    with scheduler_lock() as free:
        if not free:
            sys.exit(f"another scheduler is running (pid {other_scheduler_pid()}); "
                     f"it picks up newly committed tickets by itself")
    if a.bg:
        args = [sys.executable, __file__, "parallel", "-j", str(a.jobs), "--max", str(a.max), *passthrough(a)]
        RUNS.mkdir(parents=True, exist_ok=True)
        with open(RUNS / "parallel.out", "a") as out:
            p = subprocess.Popen(args, cwd=ROOT, stdout=out, stderr=out, start_new_session=True)
        print(f"scheduler started in background (pid {p.pid}), log tickets/runs/parallel.out")
        return

    with scheduler_lock() as mine:
        if not mine:
            print(f"{now()} another scheduler is running (pid {other_scheduler_pid()}); not starting a second", flush=True)
            return
        schedule(a)


def schedule(a):
    """Launch ready tickets until nothing is running or can start. Runs this scheduler didn't
    launch count toward -j and are waited for, since their completion can make more tickets
    ready; a needs-attention result from any run stops new launches."""
    procs, launched, stop = {}, 0, False
    print(f"{now()} scheduler: up to {a.jobs} at once, at most {a.max} tickets", flush=True)
    watched = set()
    while True:
        for tid, p in list(procs.items()):
            if p.poll() is not None:
                del procs[tid]
                st = load()[tid]
                print(f"{now()} {tid} finished: {st['status']} {short(st.get('note', ''), 200)}", flush=True)
                if st["status"] == "needs-attention":
                    stop = True  # often a usage limit or a merge problem; don't start more work
                    print(f"{now()} scheduler: not starting new tickets after a needs-attention result", flush=True)
        ts = load()
        elsewhere = in_progress_elsewhere(ts, procs)
        for tid in sorted(watched - set(elsewhere)):
            st = ts.get(tid, {})
            print(f"{now()} {tid} finished (not launched here): {st.get('status', '?')} "
                  f"{short(st.get('note', ''), 200)}", flush=True)
            if st.get("status") == "needs-attention" and not stop:
                stop = True
                print(f"{now()} scheduler: not starting new tickets after a needs-attention result", flush=True)
        for tid in sorted(set(elsewhere) - watched):
            print(f"{now()} waiting for {tid} (running, not launched here)", flush=True)
        watched = set(elsewhere)
        if not stop:
            for tid, t in ts.items():
                if len(procs) + len(elsewhere) >= a.jobs or launched >= a.max:
                    break
                if tid in procs or not is_ready(t, ts) or running(tid):
                    continue
                args = [sys.executable, __file__, "run", tid, *passthrough(a)]
                (RUNS / tid).mkdir(parents=True, exist_ok=True)
                out = open(RUNS / tid / "runner.out", "a")
                procs[tid] = subprocess.Popen(args, cwd=ROOT, stdout=out, stderr=out)
                launched += 1
                print(f"{now()} launched {tid}: {t['title']}", flush=True)
                time.sleep(2)  # let the runner write its state before the next readiness check
        if not procs and (stop or not elsewhere):
            break
        time.sleep(5)
    print(f"{now()} scheduler done: launched {launched}", flush=True)


def cmd_status(a):
    ts = load()
    counts = {s: 0 for s in STATUSES}
    print(f"{'':2}{'ID':6} {'STATUS':16} {'SIZE':4} {'MODEL':7} {'DEPENDS':28} TITLE")
    for tid, t in ts.items():
        st = t["status"]
        counts[st] = counts.get(st, 0) + 1
        flag = " (ready)" if is_ready(t, ts) else ""
        print(f"{ICON.get(st, '?'):2}{tid:6} {st + flag:16.16} {t.get('size', ''):4} {t.get('model', '-'):7} "
              f"{','.join(t['depends']) or '-':28.28} {t['title']}")
        if t.get("note"):
            print(f"{'':9}↳ {short(t['note'], 150)}")
    print("\n" + "  ".join(f"{s}: {n}" for s, n in counts.items() if n))


def cmd_ready(a):
    a.list = True
    cmd_parallel(a)


def cmd_ps(a):
    any_ = False
    for d in sorted(RUNS.glob("T-*")) if RUNS.exists() else []:
        st = read_state(d.name)
        if st and st["status"] == "in-progress":
            any_ = True
            logs = sorted(d.glob("*.jsonl"))
            print(f"{d.name}  pid {st['pid']}  since {st.get('started', '?')}  {st.get('worktree', 'in place')}  "
                  f"log {logs[-1].relative_to(ROOT) if logs else '-'}")
    if not any_:
        print("nothing running")


def short(s, n=160):
    s = " ".join(str(s).split())
    return s if len(s) <= n else s[: n - 1] + "…"


def render(line):
    try:
        ev = json.loads(line)
    except json.JSONDecodeError:
        return short(line)
    typ = ev.get("type")
    if typ == "assistant":
        parts = []
        for c in ev.get("message", {}).get("content", []):
            if c.get("type") == "text" and c.get("text", "").strip():
                parts.append("💬 " + short(c["text"], 300))
            elif c.get("type") == "tool_use":
                inp = c.get("input", {})
                desc = inp.get("description") or inp.get("command") or inp.get("file_path") or inp.get("pattern") or ""
                parts.append(f"🔧 {c.get('name')}: {short(desc)}")
        return "\n".join(parts) or None
    if typ == "user":
        for c in ev.get("message", {}).get("content", []):
            if isinstance(c, dict) and c.get("type") == "tool_result" and c.get("is_error"):
                content = c.get("content")
                if isinstance(content, list):
                    content = " ".join(x.get("text", "") for x in content if isinstance(x, dict))
                return "   ⚠ " + short(content)
        return None
    if typ == "result":
        return (f"🏁 {ev.get('subtype')}  turns={ev.get('num_turns')}  "
                f"time={ev.get('duration_ms', 0) / 60000:.1f}min  cost=${ev.get('total_cost_usd', 0):.2f}\n"
                + short(ev.get("result", ""), 1000))
    if typ == "system" and ev.get("subtype") == "init":
        return f"▶ session {ev.get('session_id')}  model {ev.get('model')}"
    return None


def cmd_tail(a):
    logs = sorted((RUNS / a.id).glob("*.jsonl"))
    if not logs:
        sys.exit(f"no runs for {a.id}")
    log = logs[-1]
    print(f"== {log.relative_to(ROOT)}")
    with open(log) as f:
        while True:
            line = f.readline()
            if line:
                r = render(line)
                if r: print(r, flush=True)
                continue
            if not a.follow or not running(a.id):
                break
            time.sleep(1)


def cmd_merge(a):
    """Retry only the merge step for a ticket whose agent finished (status done in its worktree)."""
    ts = load()
    t = ts.get(a.id) or sys.exit(f"unknown ticket {a.id}")
    if running(a.id):
        sys.exit(f"{a.id} is running (pid {running(a.id)})")
    wt, branch = WORKTREES / a.id, f"ticket/{a.id}"
    if not wt.exists():
        sys.exit(f"{a.id} has no worktree ({wt.relative_to(ROOT)})")
    final = parse(wt / t["path"].relative_to(ROOT))["status"]
    if final != "done":
        sys.exit(f"{a.id} is '{final}' in its worktree; only done tickets can be merged")
    write_state(a.id, "in-progress", pid=os.getpid(), started=now(), note="merging",
                worktree=str(wt.relative_to(ROOT)), branch=branch)
    try:
        ok, note = merge_back(t, wt, branch, a, a.model or t.get("model"))
    except Exception as e:
        write_state(a.id, "needs-attention", note=f"runner error: {e}")
        raise
    if ok:
        remove_worktree(a.id, branch)
        clear_state(a.id)
        print(f"{now()} {a.id}: merged")
    else:
        write_state(a.id, "needs-attention", note=note)
        print(f"{now()} {a.id}: {note}")


def cmd_set(a):
    if a.status not in STATUSES:
        sys.exit(f"status must be one of {STATUSES}")
    t = load().get(a.id) or sys.exit(f"unknown ticket {a.id}")
    if running(a.id):
        sys.exit(f"{a.id} is running; stop it first")
    clear_state(a.id)
    set_frontmatter_status(t["path"], a.status)
    # Commit it: an uncommitted status edit in the main tree blocks merging the ticket's branch later.
    rel = t["path"].relative_to(ROOT).as_posix()
    if git("diff", "--quiet", "HEAD", "--", rel).returncode:
        r = git("commit", "-q", "-m", f"{a.id}: set status to {a.status}", "--", rel)
        if r.returncode:
            print(f"warning: couldn't commit {rel}; commit it before the next merge:\n{r.stderr.strip()}")
    print(f"{a.id} → {a.status}")


def add_run_opts(p):
    p.add_argument("--bg", action="store_true", help="run detached in the background")
    p.add_argument("--mode", default="auto", help="claude --permission-mode (default: auto)")
    p.add_argument("--model", help="override the ticket's model: field (e.g. --model opus)")
    p.add_argument("--budget", type=float, help="claude --max-budget-usd per session")
    p.add_argument("--in-place", action="store_true", help="run in the main tree instead of a worktree")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("status").set_defaults(f=cmd_status)
    sp.add_parser("ready").set_defaults(f=cmd_ready, in_place=False)
    sp.add_parser("ps").set_defaults(f=cmd_ps)
    for name, fn in (("run", cmd_run), ("next", cmd_next)):
        p = sp.add_parser(name)
        if name == "run": p.add_argument("id")
        add_run_opts(p)
        p.add_argument("--force", action="store_true", help="ignore status/dependency checks")
        p.set_defaults(f=fn)
    p = sp.add_parser("parallel", help="run ready tickets concurrently in worktrees")
    add_run_opts(p)
    p.add_argument("-j", "--jobs", type=int, default=2, help="tickets at once (default 2)")
    p.add_argument("--max", type=int, default=2, help="total tickets to launch this session (default 2)")
    p.add_argument("--list", action="store_true", help="only list tickets whose dependencies are met")
    p.set_defaults(f=cmd_parallel)
    p = sp.add_parser("tail"); p.add_argument("id"); p.add_argument("-f", "--follow", action="store_true"); p.set_defaults(f=cmd_tail)
    p = sp.add_parser("set"); p.add_argument("id"); p.add_argument("status"); p.set_defaults(f=cmd_set)
    p = sp.add_parser("merge", help="retry only the merge of a ticket that is done in its worktree")
    p.add_argument("id"); add_run_opts(p); p.set_defaults(f=cmd_merge)
    a = ap.parse_args()
    a.f(a)


if __name__ == "__main__":
    main()
