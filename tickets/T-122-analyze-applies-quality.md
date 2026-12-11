---
id: T-122
title: Analyze task applies quality flags before the summary
milestone: M17 Follow-ups and hardening
status: done
depends: []
size: S
model: sonnet
human_input: none
---
# T-122: Analyze task applies quality flags before the summary

## Goal
Rows from the analyze task carry their quality flags, and the response summary counts them, as they already do for photometry.

## Background
Bug found in the follow-up triage (2026-12-10): `analysis/frame_analysis/task.py` goes from `self.store.rows()` straight to `summary.summarize(rows)` without `quality.apply`; only `photometry_task.py` applies it. `summary.py`'s docstring says to run `quality.apply` first. So analyze-path rows have no `quality` or flags, and the T-101 UI shows none for non-photometry responses. Sources: T-099 #1, T-104 #5, T-099 #4. Read the full text of each source follow-up in that ticket's `## Follow-ups` section before starting.

## Scope
1. Apply `quality.apply` to the analyze task's rows, write the flagged rows back through the store (as the photometry task does), then summarize.
2. Make sure a re-run (rows already present) re-applies flags rather than duplicating them.
3. Tests: an analyze run over synthetic frames that include a trailed or cloudy frame produces rows with the expected flags and a summary that counts them; a re-run gives the same result.
4. `docs/design/frame-analysis.md` §3.3–3.4 point to `quality.py` and `trails.py` (T-099 #4).

## Out of scope
- Anything not listed above: put it under Follow-ups.

## Acceptance criteria
- [x] Analyze-path rows carry quality flags; the summary counts them.
- [x] Re-runs are idempotent.
- [x] Design doc pointers added; `tools/ci.sh` passes.

## Verify
```bash
tools/check.sh --area analysis
tools/ci.sh
```

## Follow-ups
-

## Progress log

- 2026-12-10: The analyze task now runs `quality.apply` over every row after the last unit (a resumed run's too), writes the rows back with a new `Store.replace_rows` (DynamoStore rewrites only changed `row` JSON, conditional on the item existing; FakeStore in tests), then summarizes. `quality.apply` strips and recomputes the quality flags, so a re-run is idempotent. Tests: `test_task.Quality` (four synthetic lights, one trailed: flags, quality, summary count, re-run identical) and a DynamoStore `replace_rows` test; the retry test now expects the rewritten row with `quality`. Design doc §3.3 and §3.4 point to `quality.py` / `trails.py`. Verify: `tools/check.sh --area analysis` ok; `tools/ci.sh` CI OK. No deviations. Note: the photometry task applies quality in memory only and does not write rows back; the ticket's "as the photometry task does" was not literally true, so no change there.
