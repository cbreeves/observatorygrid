# Tickets

Each `T-XXX-*.md` file is one unit of work that a headless Claude Code session can complete on its own, following the ticket protocol in `../CLAUDE.md`. New tickets start from `TEMPLATE.md`.

## Running
```bash
T=tools/tickets/tickets.py
$T status            # board (· todo  ▶ in-progress  ✔ done  ✖ blocked  ! needs-attention)
$T ready             # tickets whose dependencies are done
$T run T-001 --bg    # launch one ticket headless in the background (own git worktree)
$T next --bg         # launch the first ready ticket
$T parallel -j 2 --max 4 --bg   # keep 2 running at once, 4 tickets total
$T ps                # what's running
$T tail T-001 -f     # follow a run
$T set T-001 todo    # reset a ticket by hand (commits the status change)
$T merge T-001       # retry only the merge of a ticket that is done in its worktree
tools/tickets/board.py --watch 30 --open   # HTML kanban of the same board, refreshed every 30 s
```
Options for `run`/`next`/`parallel`: `--mode` (permission mode, default `auto`), `--model` (overrides the ticket's `model:`), `--budget <USD>`, `--force` (`run`/`next`), `--in-place`.

The runner finds the Claude Code CLI as `$CLAUDE_BIN`, `claude` on PATH, or the newest VS Code extension's bundled binary.

Raw logs: `tickets/runs/<id>/<timestamp>.jsonl`; CI logs of merges: `tickets/runs/<id>/<timestamp>-ci.log` (all gitignored).

## Ticket format
Frontmatter (one `key: value` per line):

| Key | Values |
| --- | --- |
| `id` | `T-XXX`, same as the file name prefix |
| `title` | short imperative title; used in commit messages |
| `milestone` | e.g. `M1 Accounts`; the board filters by it |
| `status` | `todo`, `in-progress`, `done`, `blocked`, `needs-attention` |
| `depends` | `[T-001, T-004]` or `[]` |
| `size` | `S`, `M`, `L` |
| `model` | `sonnet` (default) or `opus` |
| `human_input` | `none` or `required` (the human does it; the runner never launches it) |

Body sections: Goal, Background (optional), Scope, Out of scope, Acceptance criteria (checkboxes), Verify (shell commands), Follow-ups, Progress log.

## Rules
- Every run gets its own git worktree (`.worktrees/T-XXX`, branch `ticket/T-XXX`). A ticket the agent marks `done` is merged into your current branch only after `tools/ci.sh` passes on the combination of both. Conflicts are resolved by a Claude session (45 min limit) and re-tested.
- Worktrees start from `HEAD`: a ticket file must be committed before it can run.
- `needs-attention`: the session ended without a final status (crash, budget, usage limit) or CI/merge failed. Read the log, fix, then `run` or `merge` again. The parallel scheduler stops launching after one.
- `human_input: required` tickets are done by you: deployments, anything needing AWS credentials or the console, and decisions. Mark them with `tools/tickets/tickets.py set T-XXX done`.
- Keep your own uncommitted edits out of files tickets touch.
- Models: `sonnet` by default; `opus` for authentication, the authorizer, KMS/JWE, Cognito and IAM. Escalate a stuck ticket with `--model opus`.

## Milestones and dependencies
```
M0 Foundations    T-000 Prerequisites (human)
M1 Authorization  docs/design/authorization.md
                  T-000 ─┬─► T-001 Authz table & library (opus) ─┬─► T-003 Authorizer enforcement (opus)
                         │                                       └─► T-004 deploy.py authz-bootstrap
                         └─► T-002 Handler middleware
                  T-001+T-002+T-003 ─► T-005 Admin API: permissions/roles/routes/audit (opus)
                  T-005 ─► T-006 Admin API: users (opus)
                  T-005 ─► T-010 Account erasure (opus)
                  T-002+T-003 ─► T-007 /api/me + invisible re-token (adds site tests)
                  T-005+T-006+T-007 ─► T-008 Admin UI
                  T-003+T-004+T-008+T-010 ─► T-009 Deploy + bootstrap first admin (human)
M2 Usage          docs/design/usage-counting.md
                  T-002 ─► T-011 Usage counting API
                  T-011+T-007 ─► T-012 Site usage beacon
                  T-003+T-004+T-011 ─► T-013 Usage read API: counters + Lambda metrics (opus)
                  T-014 Approve Privacy Policy addition (human)
                  T-008+T-013 ─► T-015 Admin UI Usage tab
                  T-009+T-012+T-014+T-015 ─► T-016 Deploy usage (human)
M3 Researchers    docs/design/researcher-applications.md
                  T-002+T-003+T-004+T-010 ─► T-017 Applications table + applicant API (opus)
                  T-017+T-006 ─► T-018 Review API (opus) ─► T-019 Decision emails
                  T-000 ─► T-020 Researcher Privacy Notice page (draft) ─► T-023 Approve notice (human)
                  T-017+T-007+T-020 ─► T-021 /researcher page and form
                  T-018+T-008 ─► T-022 Admin UI Researchers tab
                  T-009+T-019+T-021+T-022+T-023 ─► T-024 Deploy researchers (human)
M4 Feature flags  docs/design/feature-flags.md
                  T-001+T-002+T-003+T-007 ─► T-025 Flag registry + server enforcement (opus)
                  T-025+T-008 ─► T-026 Site access rule + navigation registry ─► (T-022, T-028)
                  T-025+T-005 ─► T-027 Admin API: flags (opus) ─► T-028 Features tab (+T-026)
                  T-025+T-026+T-018+T-021 ─► T-029 Flag usage counting and researchers
                  Deploys wait for flags: T-009 (+T-028, T-029), T-016 (+T-029), T-024 (+T-029)
M5 Local infra    docs/design/local-infra.md
                  T-030 Docker access (human) ─► T-031 Emulator spike (opus) ─► T-032 Foundation: SAM, emulators, generator
                  T-032+T-029 ─► T-033 Seeding + token-verification settings (opus) ─► T-034 Site, mailbox, metrics, smoke
                  T-034 ─► T-035 Run it locally (human)
M6 UI density     docs/design/ui.md
                  T-036 Tokens, primitives, gallery, stylelint, CSS split (opus) ─┬─► T-037 Forms
                                                                                  ├─► T-038 Admin tabs
                                                                                  └─► T-039 Shell, researcher views, Usage, reading pages
                  T-037+T-038+T-039 ─► T-040 Review the compact UI (human)
M7 Follow-ups     (from earlier tickets' Follow-ups, triaged 2026-12-09)
                  T-041 Test authz-bootstrap
                  T-038 ─► T-042 Hide Cognito provider groups from role editing
                  T-038 ─► T-043 Admin API: role member counts, audit names in one call
                  T-038+T-039 ─► T-044 Smooth over flag-change delay
                  T-045 Erase deleted users from metadata and reviewer decisions (opus)
                  T-046 Usage coverage: researcher Lambda metrics, /researcher counted
                  T-038+T-042 ─► T-047 Refuse admin for social-only accounts
                  T-048 Harden MFA-read IAM (Null condition) ─► T-049 Deploy + check (human)
                  T-050 Admin changes audited or undone (opus)
                  T-037+T-038 ─► T-051 shared/ package: researcher rules + API-rendered email preview (opus)
                  T-050 ─► T-052 Close race windows: permission retirement, role deletion (opus)
                  T-053 Blocking security + license checks in CI (opus) ─► T-054 Vulnerability report (not blocking)
M8 Observers      docs/design/equipment.md
                  T-055 Role exclusions + default grants (opus) ─┐
                  T-056 shared/ equipment schemas + optics math ─┴─► T-057 Equipment API, table, encrypted sites (opus) ─► T-058 Equipment UI
                  T-059 Approve Privacy addition (human) ─► T-060 Apply it
                  T-055+T-058+T-060 ─► T-061 Deploy observers + equipment (human)
M9 Requests       docs/design/science-requests.md
                  T-056 ─► T-062 shared/requests: templates, requirement registry, visibility (opus)
                  T-062+T-055 ─► T-063 Requests API: storage, lifecycle, moderation, expiry (opus) ─► T-067 Admin Requests tab
                  T-063+T-057 ─► T-064 Search, commitments, researcher-details endpoint (opus)
                  T-064 ─► T-065 Researcher UI: My requests + wizard
                  T-064+T-058 ─► T-066 Observer UI: Find requests, checklist, commit
                  T-065+T-066+T-067+T-060+T-061 ─► T-068 Deploy requests (human)
M10 Responses     docs/design/request-responses.md
                  T-069 Approve Observation License + Terms/Privacy text (human) ─┐
                  T-060 ──────────────────────────────────────────────────────────┴─► T-077 Apply it (+ LICENSING.md)
                  T-062 ─► T-070 shared/responses: model, header + zip readers, checks, license module (opus)
                  T-063 ─► T-071 Observations bucket, KMS key, ResponsesTable, IAM (opus)
                  T-064+T-070+T-071 ─► T-072 Responses API: license, uploads, quotas, submit, access, erasers (opus)
                  T-072 ─┬─► T-073 Comments + email notifications
                         └─► T-074 Inspection on arrival + retention sweep (opus)
                  T-072+T-073+T-066 ─► T-075 Observer UI: license step, zip/frames uploaders, submit
                  T-072+T-073+T-065+T-067 ─► T-076 Researcher UI: responses, license record; admin removal (no downloads)
                  T-074+T-075+T-076+T-077+T-068 ─► T-078 Deploy responses (human)
M11 Analysis      docs/design/frame-analysis.md
                  T-053 ─► T-079 Analysis image: ASTAP, star DB, Siril, FFmpeg (GPL exception); solve + conversions proven (opus)
                  T-079+T-070 ─► T-080 analysis/ package: readers, per-type stats, ASTAP wrapper (opus)
                  T-071 ─► T-081 Private VPC + endpoints, ECR, ECS, state machine, deploy steps (opus)
                  T-080+T-081+T-072+T-073 ─► T-082 Pipeline: submit starts analysis, live rows, API (opus)
                  T-082+T-074 ─► T-083 Archive: one tar per response in Glacier IR (opus)
                  T-082+T-075+T-076 ─► T-084 Results table UI + credits
                  T-080 ─► T-098 Formats: siril-cli/ffmpeg conversion, ADV/SER, MEF, Bayer, masters (opus) ─► T-099 Quality flags + calibration completeness (opus)
                  T-099+T-082 ─► T-100 Request-fit report + header consistency (opus) ─► T-101 Quality/calibration/request-fit UI (+T-084)
                  T-083+T-084+T-078+T-101 ─► T-085 Deploy analysis (human)
M12 Help+keyboard docs/design/help.md
                  T-086 Help foundation: Tip, glossary, registry, panel, /help ─► T-087 Keyboard foundation + test helpers
                  T-087 ─┬─► T-088 Keyboard/axe: public, account, researcher form ─► T-090 Help: getting started, privacy, researcher ─┐
                         └─► T-089 Keyboard/axe: Admin ─► T-091 Help: administration ─────────────────────────────────────────────┴─► T-092 Review + walkthrough (human)
                  Per feature (+T-087): T-058 ─► T-093 Equipment · T-066 ─► T-094 Find/commit · T-065+T-067 ─► T-095 Create requests
                                        T-075+T-076 ─► T-096 Responses · T-084+T-101 ─► T-097 Analysis
M13 Photometry    docs/design/photometry.md
                  T-079+T-063 ─► T-102 Comparison-star sources spike (opus)
                  T-099 ─► T-103 In-memory calibration (opus)
                  T-103+T-102+T-100 ─► T-104 Photometry engine + state, exports (opus) ─► T-105 Light-curve UI (+T-101)
                  T-104+T-105+T-085 ─► T-106 Deploy photometry (human) · T-105+T-087 ─► T-107 Help: light curves
M14 Contact       docs/design/contact-inbox.md
                  T-109 Inbox API: submit, rate limits, admin routes, replies, issue link (opus) ─┬─► T-110 Contact form (+T-087)
                                                                                                └─► T-111 Admin Inbox + GitHub dialog (+T-089)
                  T-108 Approve Privacy row (human) ─► T-112 Apply it (+T-060)
                  T-110+T-111+T-112 ─► T-114 Deploy contact (human) · T-110+T-111+T-087 ─► T-113 Help: contact, Inbox
M15 Costs         docs/design/platform-costs.md
                  T-115 Costs fetch (Cost Explorer, IAM exception) + GET /api/costs (opus) ─► T-116 Costs page (+T-087) ─┬─► T-117 Help: costs (+T-087)
                                                                                                                       └─► T-118 Enable Cost Explorer + deploy (human)
```
The scheduler waits for every running ticket, including ones it did not launch, and only one scheduler runs at a time; a second `parallel` exits, since the running one picks up newly committed tickets by itself.

Add each new ticket here with its dependencies, grouped by milestone. Deploy coupling: T-003 must go live together with T-004's bootstrap run (T-009 does both).
